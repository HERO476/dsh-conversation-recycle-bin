/**
 * The plugin's same-origin HTTP API.
 *
 * Transport: the Host Web server route registered by `lib/index.js`. The route
 * is DELIBERATELY not exposed as an agent tool: deleting conversations is a
 * user-only authority (see README "权限声明"). The Client never receives raw
 * filesystem handles — it only sends session ids and receives counts/status.
 *
 * Request contract (all responses JSON, `cache-control: no-store`):
 *   GET  /state                     capabilities, adapters, limits, rate budget
 *   GET  /sessions                  sessions visible to the batch picker
 *   POST /preview                   counts + policy + a single-use confirm token
 *   POST /delete                    execute (memory → messages → session per id)
 *   GET  /trash                     recycle-bin entries + incomplete entries
 *   POST /trash/restore             restore one entry
 *   POST /trash/purge               permanently delete one entry
 *   POST /trash/discard             remove an entry that never committed
 *   GET  /audit?limit=N             audit trail tail
 *   POST /feedback                  email one feedback message to the operator
 *
 * `/feedback` is the only route that does not delete anything: it is the
 * Settings page's "反馈" button. It stays available when `enabled: false`
 * disables deletion (an operator may want feedback while the destructive half
 * is off), but it is disabled on its own by `feedback.transport`/the absence of
 * a configured mail transport.
 *
 * Transport layers, in order: this route's own loopback/origin fence, then DSH's
 * `connection` fence when the service exists (`requestRejection` through
 * 0.2.2-rc.5, `admit` on 0.2.3-alpha.2+), then the `connection/request`
 * waterfall — which is what makes the desktop app-update lock (503 + drain)
 * cover deletions instead of killing them mid-transaction.
 * Mutations additionally take a cross-process lock on `<dataDir>/mutation.lock`
 * so two Hosts sharing one DSH_HOME cannot write the same manifest at once.
 *
 * Confirmation is a two-part server-side protocol, not a Client-side courtesy:
 * `/preview` issues a single-use token bound to (session ids, includeMemory,
 * mode); `/delete` must present that token. An additional typed phrase is
 * required only for a soft batch (double confirmation) and for purging a
 * recycle-bin entry (irreversible); permanent deletion itself is one click.
 * A replayed, edited or expired plan is refused.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** True when the path exists (any type). Used by the stranded-memory probe. */
async function exists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}
import { DeleteError, ERROR_STATUS, asDeleteError, toWireError } from '../core/errors.js'
import { redactDetails, shortPath } from '../core/redact.js'
import { createAuditLog } from '../core/audit.js'
import { DEFAULT_MAX_PER_RUN, DAY_MS, daysUntilExpiry, selectExpired } from '../core/retention.js'
import { createTrashStore, isTrashId } from '../core/trash.js'
import { createMemoryService } from '../core/memory/registry.js'
import { performSessionDelete, performPurge, performRestore, performDiscard, entryCapabilities } from '../core/cascade.js'
import { evaluateSessionPolicy, isPathInside } from '../core/policy.js'
import { createSlidingWindowLimiter } from '../core/rate-limit.js'
import { createFileLock } from '../core/file-lock.js'
import { createCatalogOps, createSessionLogOps } from './catalog.js'
import { createLifecycleOps } from './lifecycle.js'
import { createSessionGateway } from './gateway.js'
import { createMemoryAdapters } from './memory.js'
import { createAutoArchiveStore } from './auto-archive-store.js'
import {
  AUTO_ACTOR,
  AUTO_ORIGIN,
  AUTO_SOURCE,
  RETENTION_ACTOR,
  effectiveAutoArchive,
  findActiveEntryForSession,
  isAutoEntry,
  shouldPromptForDecision,
} from '../core/auto-archive.js'
import { encodeSessionSegment, projectKey, readSessionLogCwd } from './paths.js'
import { createFeedbackService } from './feedback.js'
import { PLUGIN_VERSION } from '../version.js'
import { SESSION_ID_PATTERN } from '../core/ids.js'

export const ROUTE_PREFIX = '/conversation-recycle-bin/api'
export const REQUIRED_HEADER = 'x-conversation-recycle-bin'
const MAX_BODY_BYTES = 256 * 1024
/**
 * How many sessions a plan preflight may inspect at once. `inspect()` is a
 * short read (persistence stat + one projection file), so this bounds open
 * descriptors and CPU while still collapsing a 50-item batch's serial latency.
 * The mutation loop itself stays strictly serial — only reads fan out.
 */
const PREFLIGHT_CONCURRENCY = 8
/**
 * Lock wait budget for the single-entry trash mutations.
 *
 * `serialize()` chains every mutation in-process and then takes the
 * cross-process file lock, so restore / purge / discard can sit behind a whole
 * batch delete. They used to fall back to the generic 30s lock timeout, which
 * is shorter than one batch's legitimate worst case: the Host answered
 * E_LOCK_BUSY for a request that only needed to wait. The budget that actually
 * decides the outcome is the Host's own: `queueBudgetFor(TRASH_LOCK_BUDGET_MS)`
 * = 180s + 60s grace = 240s, published as `limits.queueTimeoutMs`. The Client
 * MUST wait for that published number — its former hard-coded 195s was shorter
 * than the Host's 240s budget, so the browser aborted first and reported a
 * timeout for an operation the Host went on to complete.
 */
export const TRASH_LOCK_BUDGET_MS = 180_000

/**
 * The automatic archive path gets its OWN budget instead of the interactive one.
 *
 * `maxDeletesPerMinute` protects the human: a batch archive — manual, another
 * plugin, an unattended automation — must not be able to spend it and answer the
 * user with E_RATE_LIMITED for a deletion they never requested. But it must not
 * be unbounded either: an archive storm used to be free once the shared limiter
 * stopped applying, and each entry is a manifest with the conversation title in
 * it. This window is deliberately generous (a human cannot archive this fast)
 * and independent, so it can only throttle a runaway, never the user.
 */
const AUTO_FILING_LIMIT = 120
const AUTO_FILING_WINDOW_MS = 60 * 60 * 1000

/**
 * Window for `POST /trash/confirm`.
 *
 * That route was pure memory until 0.3.32 made it probe the disk (one manifest
 * read plus, for a stranded directory, one `readdir`), so it became a cheap way
 * to make the Host do file I/O. It does not spend the human delete budget — a
 * single "empty the bin" is one confirm plus one purge, and charging both would
 * halve the allowance for a normal gesture — but it must not be unbounded.
 * 120/min is far above any human clicking rate and still stops a loop.
 */
const CONFIRM_LIMIT = 120
const CONFIRM_WINDOW_MS = 60 * 1000

/**
 * Slack added on top of an operation's lock budget before a queued request is
 * rejected. The Host publishes the resulting number (`queueTimeoutMs`) so the
 * Client waits for the Host's answer instead of inventing a shorter deadline of
 * its own — a client that gave up 60 s early used to report a timeout for an
 * operation the Host then completed.
 */
export const QUEUE_GRACE_MS = 60_000

/** The wait a caller should allow for `lockBudgetMs` plus queueing behind it. */
export function queueBudgetFor(lockBudgetMs) {
  const budget = Number(lockBudgetMs)
  return (Number.isFinite(budget) && budget > 0 ? budget : 30_000) + QUEUE_GRACE_MS
}

/**
 * Shape of the lock wait a delete plan is allowed, per unit of work.
 *
 * The number has two consumers that MUST agree: `preview` publishes it as
 * `limits.planTimeoutMs` (so the Client waits long enough) and `/delete` uses
 * the very same computation as its cross-process lock timeout. They used to be
 * two copies of the same expression, which is exactly the kind of pair that
 * drifts when one side is tuned.
 *
 * `createDeleteApi` accepts an override so a test can shrink the budget without
 * waiting the production 31 s to observe `E_LOCK_BUSY`. Production defaults are
 * unchanged: 15 s base + 16 s per session + one drain window per live session.
 */
export const PLAN_LOCK_BUDGET = Object.freeze({ baseMs: 15_000, perItemMs: 16_000, capMs: 900_000 })

/**
 * Lock budget for a plan of `itemCount` sessions, `liveCount` of them live.
 * @param {number} itemCount sessions in the plan
 * @param {number} liveCount how many of them must be drained first
 * @param {number} liveDrainMs configured `liveDrainMs`
 * @param {{ baseMs: number, perItemMs: number, capMs: number }} [budget]
 */
export function planLockBudgetMs(itemCount, liveCount, liveDrainMs, budget = PLAN_LOCK_BUDGET) {
  const items = Number.isFinite(itemCount) && itemCount > 0 ? itemCount : 0
  const live = Number.isFinite(liveCount) && liveCount > 0 ? liveCount : 0
  const drain = Number.isFinite(liveDrainMs) && liveDrainMs > 0 ? liveDrainMs : 0
  const cap = Number.isFinite(budget?.capMs) && budget.capMs > 0 ? budget.capMs : PLAN_LOCK_BUDGET.capMs
  return Math.min(cap, budget.baseMs + items * budget.perItemMs + live * drain)
}

function isLoopbackHostname(hostname) {
  const value = String(hostname ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  return value === 'localhost' || value === '::1' || value === '0:0:0:0:0:0:0:1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value)
}

function hostnameOf(hostHeader) {
  const value = String(hostHeader ?? '').trim().toLowerCase()
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return end === -1 ? value : value.slice(1, end)
  }
  const colon = value.lastIndexOf(':')
  return colon > 0 && /^\d+$/.test(value.slice(colon + 1)) ? value.slice(0, colon) : value
}

function sameHostname(left, right) {
  const normalize = (value) => {
    const trimmed = String(value ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '')
    if (/^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(trimmed)) return trimmed.slice('::ffff:'.length)
    if (trimmed === '0:0:0:0:0:0:0:1') return '::1'
    return trimmed
  }
  return normalize(left) === normalize(right)
}

/** Port of a `Host`-style authority, or `''` when none is present. */
function portOf(hostHeader) {
  const value = String(hostHeader ?? '').trim()
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    if (end === -1) return ''
    const rest = value.slice(end + 1)
    return rest.startsWith(':') && /^\d+$/.test(rest.slice(1)) ? rest.slice(1) : ''
  }
  const colon = value.lastIndexOf(':')
  return colon > 0 && /^\d+$/.test(value.slice(colon + 1)) ? value.slice(colon + 1) : ''
}

/**
 * Whether a request authority matches the operator's `allowedHosts` list.
 *
 * A bare entry (`app.example`) admits any port on that host; an entry with a
 * port admits only that port. Comparison is hostname-normalized (IPv6 brackets
 * and `::ffff:` mapped addresses included) so `[::1]:8443` and `[::1]:8443`
 * agree regardless of case.
 */
function authorityAllowed(hostHeader, allowedHosts) {
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0) return false
  const hostname = hostnameOf(hostHeader)
  if (hostname === '') return false
  const port = portOf(hostHeader)
  for (const entry of allowedHosts) {
    if (typeof entry !== 'string') continue
    if (!sameHostname(hostnameOf(entry), hostname)) continue
    const entryPort = portOf(entry)
    if (entryPort === '' || entryPort === port) return true
  }
  return false
}

/** The port a URL implies when it omits one. */
function defaultPortFor(protocol) {
  if (protocol === 'https:' || protocol === 'wss:') return '443'
  return '80'
}

/**
 * Origin/Host verdict for one request.
 *
 * Hostname alone is not an origin: `http://localhost:9999` served by ANY other
 * loopback process used to pass a Host-name comparison, so a second local web
 * app could drive deletions. The full authority — hostname AND effective port —
 * must match, with a missing port normalized against the Origin's own scheme
 * (the `Host` header carries no scheme, so `https://host` and `Host: host`
 * both mean 443).
 * @returns {{ ok: true } | { ok: false, error: DeleteError }}
 */
export function requestOriginVerdict(headers, { requireSameOrigin, allowNonLoopback, allowedHosts = [], trustAppShell = true }) {
  const read = (name) => {
    if (headers === null || typeof headers !== 'object') return ''
    const value = headers[name]
    return typeof value === 'string' ? value : ''
  }
  const requestHostname = hostnameOf(read('host'))

  if (!allowNonLoopback && !isLoopbackHostname(requestHostname) && !authorityAllowed(read('host'), allowedHosts)) {
    return {
      ok: false,
      error: new DeleteError('E_FORBIDDEN_HOST', 'This route only accepts loopback requests unless the authority is listed in allowedHosts (or allowNonLoopback is enabled).', {
        host: read('host') || null,
        allowedHosts: Array.isArray(allowedHosts) ? allowedHosts : [],
      }),
    }
  }
  if (read('sec-fetch-site').trim().toLowerCase() === 'cross-site') {
    return { ok: false, error: new DeleteError('E_FORBIDDEN_ORIGIN', 'Cross-site requests are refused.', { reason: 'Sec-Fetch-Site: cross-site' }) }
  }
  if (requireSameOrigin) {
    const origin = read('origin').trim()
    if (origin !== '') {
      let parsed = null
      try {
        parsed = new URL(origin)
      } catch {
        parsed = null
      }
      // The Electron shell serves the app from `dsh-app://app` and the Host's
      // own fences compare against exactly this origin (verified in the shipped
      // app: `out/lib/main.js` refuses `origin !== "dsh-app://app"`). On the real
      // desktop route the shell's forwarder deletes the `Origin` header before
      // the request reaches the Host, so this branch is defense-in-depth and
      // usually dead code.
      //
      // It is a STRING any local process can send, so it is only honoured while
      // the connection layer is also in play (`requireConnection !== false`).
      // With `requireConnection: false` there is no second fence at all, and
      // `curl -H 'Origin: dsh-app://app'` would otherwise walk straight through
      // the same-origin check. A weak composition must not be weakened further.
      const trustedAppShell = trustAppShell === true
        && parsed !== null && parsed.protocol === 'dsh-app:' && parsed.hostname === 'app'
      if (trustedAppShell !== true) {
        const requestPort = portOf(read('host'))
        let hostnameMatches = false
        let portMatches = false
        if (parsed !== null) {
          hostnameMatches = parsed.hostname !== '' && sameHostname(parsed.hostname, requestHostname)
          // A missing request port falls back to the Origin's scheme default
          // (80/443) instead of matching every Origin port.
          const effectiveRequestPort = requestPort === '' ? defaultPortFor(parsed.protocol) : requestPort
          const originPort = parsed.port === '' ? defaultPortFor(parsed.protocol) : parsed.port
          portMatches = originPort !== '' && originPort === effectiveRequestPort
        }
        if (!hostnameMatches || !portMatches) {
          return { ok: false, error: new DeleteError('E_FORBIDDEN_ORIGIN', 'The request origin does not match this Host.', { origin }) }
        }
      }
    }
  }
  return { ok: true }
}

function expectedPhrase({ count, mode, config }) {
  // Permanent deletion must stay one click: the user asked for no typed
  // confirmation. The server-side token is still required and still binds the
  // exact plan, so a stale or edited plan is refused without ever making the
  // user repeat a phrase.
  if (mode === 'hard') return ''
  if (count > 1 && config.ui.batchDoubleConfirm) return String(count)
  return ''
}

function normalizeSessionIds(body) {
  const list = Array.isArray(body?.sessionIds)
    ? body.sessionIds
    : typeof body?.sessionId === 'string'
      ? [body.sessionId]
      : []
  const ids = []
  for (const raw of list) {
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (!SESSION_ID_PATTERN.test(id)) {
      throw new DeleteError('E_BAD_REQUEST', 'A session id is malformed.', { sessionId: String(raw).slice(0, 80) })
    }
    if (!ids.includes(id)) ids.push(id)
  }
  if (ids.length === 0) throw new DeleteError('E_BAD_REQUEST', 'At least one session id is required.', {})
  return ids
}

function normalizeMode(body, config) {
  const mode = body?.mode === undefined ? config.defaultMode : body.mode
  if (mode !== 'soft' && mode !== 'hard') {
    throw new DeleteError('E_BAD_REQUEST', 'mode must be "soft" or "hard".', { mode: String(mode).slice(0, 20) })
  }
  return mode
}

function normalizeBoolean(body, key) {
  return body?.[key] === true
}

/** Read and parse a JSON body with a hard byte ceiling. */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let bytes = 0
    let overflow = false
    let settled = false
    const chunks = []
    // The promise MUST settle on every path: an unsettled `/delete` inside
    // `serialize()` parks every later mutation behind it until the Host is
    // restarted. `aborted`/`close` fires when the Client disconnects mid-body
    // (its own timeout, or the tab/app closing) and `end` may never come.
    const finish = (error, value) => {
      if (settled) return
      settled = true
      if (error !== undefined) reject(error)
      else resolve(value)
    }
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      if (settled) return
      if (overflow) return
      bytes += Buffer.byteLength(chunk, 'utf8')
      if (bytes > MAX_BODY_BYTES) {
        overflow = true
        chunks.length = 0
        // Respond at once instead of draining the whole oversized body; the
        // settled flag keeps the later `end` handler from double-settling.
        finish(new DeleteError('E_BAD_REQUEST', 'Request body exceeds the size limit.', { limit: MAX_BODY_BYTES }, { httpStatus: 413 }))
        return
      }
      chunks.push(chunk)
    })
    req.on('error', (error) => {
      finish(new DeleteError('E_BAD_REQUEST', 'The request stream failed.', {}, { cause: error }))
    })
    req.on('aborted', () => {
      finish(new DeleteError('E_BAD_REQUEST', 'The request was aborted before its body arrived.', {}))
    })
    req.on('close', () => {
      // `close` after a complete `end` is the normal path; without it the
      // stream was cut short.
      if (!settled) {
        finish(new DeleteError('E_BAD_REQUEST', 'The request was closed before its body arrived.', {}))
      }
    })
    req.on('end', () => {
      if (overflow) {
        finish(new DeleteError('E_BAD_REQUEST', 'Request body exceeds the size limit.', { limit: MAX_BODY_BYTES }, { httpStatus: 413 }))
        return
      }
      const raw = chunks.join('').trim()
      if (raw === '') {
        finish(undefined, {})
        return
      }
      try {
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finish(new DeleteError('E_BAD_REQUEST', 'Request body must be a JSON object.', {}))
          return
        }
        finish(undefined, parsed)
      } catch (error) {
        finish(new DeleteError('E_BAD_REQUEST', 'Request body is not valid JSON.', {}, { cause: error }))
      }
    })
  })
}

function sendJson(res, status, payload) {
  if (res.writableEnded === true) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body, 'utf8'),
  })
  res.end(body)
}

/**
 * @param {object} input
 * @param {import('@deepseek-ai/cordis').Context} input.ctx
 * @param {ReturnType<import('../core/config.js').normalizeConfig>['value']} input.config
 * @param {object} input.paths resolution from `host/paths.js`
 * @param {() => number} [input.now]
 * @param {Pick<Console, 'error'|'warn'|'info'>} [input.logger]
 * @param {{ acquire: () => Promise<() => Promise<void>>, lockPath?: string }} [input.mutationLock]
 *   Cross-process lock serializing mutations. Injectable so a test can drive the
 *   E_LOCK_BUSY path with a short wait budget; production uses 30s because a
 *   deletion transaction legitimately takes a while and waiting beats failing.
 * @param {boolean} [input.archiveHookAvailable]
 *   Whether `lib/index.js` managed to subscribe to the Host's archive lifecycle
 *   events. Reported by `/state` and checked before an automatic entry is
 *   created, so a Host that lacks the events does not silently promise a 30-day
 *   cleanup it can never schedule.
 */
export function createDeleteApi({ ctx, config, paths, now = Date.now, logger = console, mutationLock = null, planBudget = PLAN_LOCK_BUDGET, archiveHookAvailable = false, configWarnings = [] }) {
  const gateway = createSessionGateway({ ctx, paths, now, logger })
  const memoryService = createMemoryService({
    adapters: createMemoryAdapters({ config, dshHome: paths.dshHome, now }),
    config,
    now,
    bundleRoot: paths.trashDir,
  })
  const trash = createTrashStore({ rootDir: paths.trashDir, now })
  const audit = createAuditLog({
    filePath: paths.auditFile,
    maxBytes: config.auditMaxBytes,
    retentionLines: config.auditRetentionLines,
    now,
  })
  const limiter = createSlidingWindowLimiter({ limit: config.maxDeletesPerMinute, windowMs: 60_000, now })
  // Feedback is its own subsystem: it never touches the trash, the audit trail
  // or the mutation lock, so a mail failure cannot leave a deletion half done.
  const feedbackService = createFeedbackService({ config, now, logger })

  /**
   * Durable "archive → recycle bin" opt-in (`unasked | on | off`).
   *
   * This is state, not config: the row config is bound once at activation and
   * there is no config-write route, so a Settings-page decision had nowhere to
   * live. See `host/auto-archive-store.js` and `core/auto-archive.js`.
   */
  const autoArchiveStore = createAutoArchiveStore({ filePath: paths.autoArchiveFile, now, logger })

  /**
   * Sessions the plugin is CURRENTLY mutating through the Host's catalog.
   *
   * The archive/unarchive events fire for the plugin's own calls too (a purge
   * unarchives before it detaches, a restore re-archives on rollback), so the
   * listeners have to tell "the user did this" from "we are doing this". Without
   * that fence, a purge would cancel or re-create its own recycle-bin entry
   * while its transaction is in flight.
   */
  const selfMutating = new Set()
  /** Scheduled-but-not-yet-run automatic entries, so an unarchive can cancel. */
  const autoArchiveAttempts = new Map()

  async function runSelfMutation(sessionId, operation) {
    const key = typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
    if (key !== null) selfMutating.add(key)
    try {
      return await operation()
    } finally {
      if (key !== null) selfMutating.delete(key)
    }
  }

  // Two Hosts can share one DSH_HOME (the desktop app and `dsh web`), and both
  // write the same trash manifests, bundles and audit trail. The in-process
  // `serialize` chain below cannot see the other one, so every mutation also
  // takes a cross-process advisory lock on `<dataDir>/mutation.lock`. A busy
  // lock surfaces as E_LOCK_BUSY (409) instead of a lost manifest update.
  const mutationLockInstance = mutationLock ?? createFileLock({
    lockPath: join(paths.dataDir, 'mutation.lock'),
    timeoutMs: 30_000,
    staleMs: 120_000,
    // A lock file we cannot delete used to vanish into a silent `.catch`: the
    // next acquire then found it stale, failed to break it, and spun forever.
    warn: (message) => logger.warn?.(`[conversation-recycle-bin] ${message}`),
  })
  // Which UI asked: the desktop Electron shell and `dsh web` share this code,
  // and the audit trail used to record both as `web-ui`.
  /**
   * Who is asking, as recorded in the audit trail.
   *
   * The PROCESS alone cannot answer that: the desktop shell and a browser tab can
   * hit the SAME Host process (the shell forwards `dsh-app://app` to the loopback
   * server, and `verify-host-contract --launch` proves a browser reaches it too).
   * `process.versions.electron` therefore labelled both as `desktop-ui`, which is
   * how "who deleted this?" became unanswerable on a self-hosted deployment.
   *
   * The Client used to tell the Host which carrier it runs in. That header is a
   * CLAIM, not proof: any authenticated caller can send `surface: desktop` from a
   * browser tab and rewrite the attribution of every record it causes — which is
   * precisely the question the audit trail exists to answer ("who deleted this?").
   * The process answer is the only thing the Host can verify, so it wins.
   *
   * The header is still read, but only as an unverified annotation; nothing
   * decides behaviour from it.
   */
  const PROCESS_AUDIT_SOURCE = process.versions?.electron !== undefined ? 'desktop-ui' : 'web-ui'
  const SURFACE_HEADER = 'x-conversation-recycle-bin-surface'

  /** What the caller claims, for the record only. `null` when absent/unknown. */
  function claimedSurfaceFor(req) {
    const surface = req?.headers?.[SURFACE_HEADER]
    if (surface === 'desktop') return 'desktop-ui'
    if (surface === 'web') return 'web-ui'
    return null
  }

  function auditSourceFor(_req) {
    return PROCESS_AUDIT_SOURCE
  }
  const ops = {
    memory: memoryService,
    sessionLog: createSessionLogOps({ gateway, paths, config, now, logger }),
    catalog: createCatalogOps({ ctx, now }),
    session: gateway,
    lifecycle: createLifecycleOps({ ctx, gateway, config, now }),
    pathExists: async (target) => {
      try {
        await stat(target)
        return true
      } catch {
        return false
      }
    },
    /**
     * Whether a directory holds anything at all. This used to swallow every
     * error and answer `false`, which made "I cannot read it" indistinguishable
     * from "it is empty": a Windows EPERM/EBUSY on the memory folder then read
     * as "no memory here", and discarding that entry deleted the one remaining
     * copy of the bundle. Callers now decide what an unreadable directory
     * means; they all treat it as "may hold files".
     */
    hasFiles: async (target) => {
      try {
        const entries = await readdir(target, { recursive: true })
        return entries.length > 0
      } catch (error) {
        // "Not there" really does mean "nothing to delete"; anything else means
        // we could not look, and that must not be reported as empty.
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false
        throw error
      }
    },
    /**
     * Reconstruct the original session-log location of an entry whose move
     * completed but whose manifest did not record it (a crash between
     * `moveDirectory` and `trash.update`). The log header still carries the
     * session's cwd, which is the only durable input needed to rebuild the
     * Host's project-directory path; a missing/unreadable header returns null
     * and the caller keeps refusing instead of guessing.
     */
    recoverSessionLog: async (entry) => {
      if (typeof entry?.sessionId !== 'string' || !SESSION_ID_PATTERN.test(entry.sessionId)) return null
      if (typeof entry?.trashId !== 'string' || !isTrashId(entry.trashId)) return null
      const sessionDir = join(trash.entryDir(entry.trashId), 'session')
      let names
      try {
        names = await readdir(sessionDir)
      } catch (error) {
        // "No session directory" is a definitive answer; a lock or a permission
        // error is not. Only the first one may be reported as unrecoverable.
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
        throw error
      }
      if (!Array.isArray(names) || names.length === 0) return null
      const cwd = await readSessionLogCwd(sessionDir)
      if (cwd === null) return null
      const from = join(paths.sessionsRoot, projectKey(cwd), encodeSessionSegment(entry.sessionId))
      if (!isPathInside(paths.sessionsRoot, from) || !isPathInside(paths.trashDir, sessionDir)) return null
      return { sessionId: entry.sessionId, from, to: sessionDir }
    },
    /**
     * Files under `<entry>/memory/<adapter>/` with no readable `bundle.json`.
     *
     * Such an adapter can never be restored: `readExported` only speaks bundle
     * files, and discard refuses to delete files it cannot account for. This is
     * what lets the panel offer the one remaining exit instead of a dead row.
     */
    hasStrandedMemory: async (entryDir) => {
      const root = join(entryDir, 'memory')
      let dirents
      try {
        dirents = await readdir(root, { withFileTypes: true })
      } catch {
        return false
      }
      for (const dirent of dirents) {
        if (!dirent.isDirectory()) continue
        const bundle = join(root, dirent.name, 'bundle.json')
        if (await exists(bundle)) continue
        let files = []
        try {
          files = await readdir(join(root, dirent.name, 'files'), { recursive: true })
        } catch {
          files = []
        }
        if (files.length > 0 || await exists(join(root, dirent.name, 'ORPHANED.json'))) return true
      }
      return false
    },
    // Manifest paths are data, not truth: a hand-edited manifest must not turn
    // "restore" into a proxy for stat/move on arbitrary directories.
    isInsideSessionsRoot: (target) => typeof target === 'string' && target !== '' && isPathInside(paths.sessionsRoot, target),
    isInsideTrashDir: (target) => typeof target === 'string' && target !== '' && isPathInside(paths.trashDir, target),
  }

  /** @type {Map<string, { planKey: string, sessionIds: string[], includeMemory: boolean, mode: 'soft'|'hard', phrase: string, issuedAt: number, expiresAt: number, used: boolean }>} */
  const confirmations = new Map()
  let mutationChain = Promise.resolve()
  let requestCounter = 0
  // `/trash` reads and parses every manifest on disk; a short TTL cache keeps
  // the settings page responsive while every mutation invalidates it, so the
  // user never sees a stale list after their own action.
  const TRASH_CACHE_TTL_MS = 1_500
  // Retention is a background chore, not a request: at most one sweep every
  // five minutes (a `/trash` poll must not rescan the whole bin each time), and
  // at most this many entries per sweep so one huge bin cannot hold the
  // mutation lock for minutes.
  const RETENTION_SWEEP_THROTTLE_MS = 300_000
  const RETENTION_MAX_PER_RUN = DEFAULT_MAX_PER_RUN
  // An entry that cannot be purged (busy lock, a half-written bundle) used to be
  // retried every five minutes forever, writing a warn and an audit record each
  // time. Failures now back off exponentially, capped at six hours.
  const RETENTION_RETRY_BASE_MS = 300_000
  const RETENTION_RETRY_MAX_MS = 21_600_000
  /**
   * A forward wall-clock jump this large is treated as a broken clock, not as
   * elapsed time: an NTP correction, a restored VM snapshot or someone setting
   * the system clock can move `Date.now()` years ahead in one step, and every
   * entry then looks expired at once — up to 20 conversations physically
   * destroyed per sweep, for a reason no user asked for.
   *
   * The reference is deliberately IN MEMORY (`lastRetentionSweepAt`), not on
   * disk. After a restart a forward jump is legitimate: the machine really was
   * not running, so the entries really are older. The dangerous case is a jump
   * inside one running process, which is exactly what a previous sweep in this
   * process can detect.
   */
  const RETENTION_CLOCK_JUMP_MS = 86_400_000
  let lastRetentionSweepAt = 0
  /** @type {{ at: number, purged: number, failed: number }|null} */
  let lastRetentionResult = null
  /** Sliding window for automatic filing: bounded, but never the user's budget. */
  const autoFilingWindow = { startedAt: 0, count: 0 }
  /** Sliding window for `/trash/confirm`, which now touches the disk. */
  const confirmWindow = { startedAt: 0, count: 0 }
  let retentionSweepInFlight = null
  /** @type {Map<string, { failures: number, nextAt: number }>} */
  const retentionRetries = new Map()
  let trashCache = null
  let trashCachedAt = 0
  function invalidateTrashCache() {
    trashCache = null
    trashCachedAt = 0
  }

  /**
   * Serialize one mutation: in-process first (so two HTTP requests never
   * interleave their transactions), then across processes (so a second Host
   * sharing this DSH_HOME cannot write the same manifest concurrently).
   *
   * The in-process queue is bounded too. It used to be an unbounded promise
   * chain: a request whose client had already given up still ran minutes
   * later, and one stuck holder hung every later mutation forever. Now:
   *   - `shouldAbort` is checked before the operation runs (twice: when the
   *     chain reaches us and again after the cross-process lock), so a client
   *     that disconnected changes nothing;
   *   - the wait has a budget derived from the operation's own lock budget
   *     plus a grace period, so it can never fire before a legitimate holder
   *     finishes, and never waits forever either.
   */
  function serialize(operation, { lockTimeoutMs, shouldAbort } = {}) {
    const queueBudgetMs = queueBudgetFor(lockTimeoutMs === undefined ? 30_000 : lockTimeoutMs)
    let abandoned = false
    // Once the operation itself starts, the queue timer stops: from that moment
    // the outcome belongs to the operation, and answering "not applied" would be
    // a lie (the purge/restore may well have happened). The budget therefore
    // covers the wait, which is the only part this function can honestly abort.
    let started = false
    let timer = null
    const aborted = () => typeof shouldAbort === 'function' && shouldAbort() === true
    const next = mutationChain.then(async () => {
      if (abandoned) {
        throw new DeleteError('E_QUEUE_TIMEOUT', 'The recycle bin was busy; this request was not applied. Retry.', {})
      }
      if (aborted()) {
        throw new DeleteError('E_ABANDONED', 'The client disconnected before this request ran; nothing was changed.', {})
      }
      // The lock lives in the data dir, which a fresh install has not created
      // yet (the trash store and audit log mkdir their own targets lazily).
      await mkdir(paths.dataDir, { recursive: true }).catch(() => {})
      let release
      try {
        release = await mutationLockInstance.acquire(lockTimeoutMs === undefined ? {} : { timeoutMs: lockTimeoutMs })
      } catch (error) {
        if (error?.code === 'E_LOCK_BUSY') {
          throw new DeleteError('E_LOCK_BUSY', 'Another DSH instance is using this recycle bin; retry in a moment.', {})
        }
        throw error
      }
      try {
        // Queued behind the lock: the caller may have gone in the meantime.
        if (aborted()) {
          throw new DeleteError('E_ABANDONED', 'The client disconnected before this request ran; nothing was changed.', {})
        }
        started = true
        if (timer !== null) clearTimeout(timer)
        return await operation()
      } finally {
        await release()
      }
    })
    mutationChain = next.then(() => undefined, () => undefined)
    return new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        if (started) return
        abandoned = true
        reject(
          new DeleteError(
            'E_QUEUE_TIMEOUT',
            'The recycle bin stayed busy for too long; this request was not applied. Retry.',
            { waitedMs: queueBudgetMs },
          ),
        )
      }, queueBudgetMs)
      if (typeof timer.unref === 'function') timer.unref()
      next.then(
        (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        (error) => {
          clearTimeout(timer)
          reject(error)
        },
      )
    })
  }

  function requestId() {
    requestCounter += 1
    return `dc-${now().toString(36)}-${requestCounter.toString(36)}-${randomBytes(2).toString('hex')}`
  }

  /**
   * True once the HTTP client has gone away. Mutations consult this before they
   * touch disk: a request the user cancelled (or a tab that closed) must not
   * delete a conversation afterwards.
   */
  function clientGone(req, res) {
    // Only signals that survive a normal, fully-read request count here.
    // `req.destroyed` is NOT one of them: Node's IncomingMessage auto-destroys
    // its readable side once the body is consumed, so it is `true` on every
    // healthy POST after the body has been read (measured on Node 24:
    // `{req.destroyed:true, req.aborted:false, req.complete:true,
    // res.destroyed:false, res.socket.destroyed:false}`). Using it rejected
    // every deletion with E_ABANDONED in 0.3.8.
    if (res?.destroyed === true) return true
    if (res?.writableEnded === true) return true
    const socket = res?.socket ?? req?.socket
    if (socket !== null && socket !== undefined && socket.destroyed === true) return true
    return false
  }

  /**
   * Effective batch ceiling for this moment: the configured batch size capped
   * by the remaining per-minute budget. Without this, a batch of 21–50 always
   * died with E_RATE_LIMITED even though `maxBatchSessions` said it was legal.
   */
  function effectiveBatchLimit() {
    const remaining = limiter.status().remaining
    return Math.max(1, Math.min(config.maxBatchSessions, remaining))
  }

  function cleanupConfirmations() {
    const current = now()
    for (const [token, record] of confirmations) {
      if (record.expiresAt <= current) confirmations.delete(token)
    }
    if (confirmations.size <= 512) return
    // Evict the oldest plans, not the whole map: a long preview session used to
    // invalidate every open dialog at once.
    const oldest = [...confirmations.entries()].sort((left, right) => left[1].issuedAt - right[1].issuedAt)
    for (const [token] of oldest.slice(0, confirmations.size - 512)) confirmations.delete(token)
  }

  function issueConfirmation({ sessionIds, includeMemory, mode }) {
    cleanupConfirmations()
    const token = randomBytes(24).toString('hex')
    const phrase = expectedPhrase({ count: sessionIds.length, mode, config })
    const record = {
      planKey: planKeyOf({ sessionIds, includeMemory, mode }),
      sessionIds: [...sessionIds],
      includeMemory,
      mode,
      phrase,
      issuedAt: now(),
      expiresAt: now() + config.confirmTokenTtlMs,
      used: false,
    }
    confirmations.set(token, record)
    return { token, expiresAt: record.expiresAt, phrase }
  }

  function validateConfirmation(token, plan) {
    if (typeof token !== 'string' || token === '') {
      throw new DeleteError('E_CONFIRM_REQUIRED', 'Preview the deletion before confirming it.', {})
    }
    const record = confirmations.get(token)
    if (record === undefined) {
      throw new DeleteError('E_CONFIRM_INVALID', 'The confirmation token is unknown or was already used.', {})
    }
    if (record.expiresAt <= now()) {
      confirmations.delete(token)
      throw new DeleteError('E_CONFIRM_EXPIRED', 'The confirmation expired; preview the deletion again.', { expiredAt: record.expiresAt })
    }
    if (record.used) {
      throw new DeleteError('E_CONFIRM_INVALID', 'The confirmation token was already used.', {})
    }
    if (record.planKey !== planKeyOf(plan)) {
      throw new DeleteError('E_CONFIRM_INVALID', 'The confirmation does not match this deletion plan.', {})
    }
    return { token, record }
  }

  function markConfirmationUsed(validated) {
    validated.record.used = true
    confirmations.delete(validated.token)
  }

  /**
   * Single-use tokens for permanent trash actions.
   *
   * `/trash/purge` and `/trash/discard` used to accept nothing but the constant
   * word DELETE, so emptying the bin cost N cheap requests that never touched
   * the delete budget, and a defeated gate (`requireConnection: false`) had no
   * second lock behind it. A token is bound to one (trashId, action) pair and
   * expires like the delete token; it is spent only after the action ran, so a
   * busy lock does not force the user to re-confirm.
   */
  const trashConfirmations = new Map()
  /**
   * Hard ceiling on outstanding permanent-deletion tokens.
   *
   * `POST /trash/confirm` is authenticated-but-cheap, so without a bound a client
   * that never spends its tokens made this Map grow for the lifetime of the Host
   * (measured ~200 B/request, no log, no UI symptom — it just slowly eats the
   * panel's memory). `cleanupConfirmations` only ever cleaned the DELETE-plan
   * map, which is a different one.
   *
   * Crossing the ceiling is REFUSED, not absorbed by eviction. Evicting the
   * soonest-expiring tokens kept memory bounded but silently invalidated the
   * token a real user was holding, so their next purge answered
   * `E_CONFIRM_INVALID` — "unknown or already used" for a confirmation that was
   * neither. 512 live confirmations is far above any human workflow; the request
   * that would cross it is the abuse.
   */
  const TRASH_CONFIRMATION_MAX = 512

  function cleanupTrashConfirmations() {
    const current = now()
    for (const [token, record] of trashConfirmations) {
      if (record.expiresAt <= current) trashConfirmations.delete(token)
    }
  }

  /**
   * Charge one slot of the confirmation window.
   * @returns {{ ok: true } | { ok: false, retryAfterMs: number, limit: number }}
   */
  function takeConfirmSlot() {
    const stamp = now()
    if (confirmWindow.startedAt === 0 || stamp - confirmWindow.startedAt >= CONFIRM_WINDOW_MS) {
      confirmWindow.startedAt = stamp
      confirmWindow.count = 0
    }
    if (confirmWindow.count >= CONFIRM_LIMIT) {
      return { ok: false, retryAfterMs: Math.max(0, confirmWindow.startedAt + CONFIRM_WINDOW_MS - stamp), limit: CONFIRM_LIMIT }
    }
    confirmWindow.count += 1
    return { ok: true }
  }

  function issueTrashConfirmation(trashId, action) {
    if (typeof trashId !== 'string' || trashId === '') {
      throw new DeleteError('E_BAD_REQUEST', 'A trash confirmation needs a trashId.', {})
    }
    if (action !== 'purge' && action !== 'discard') {
      throw new DeleteError('E_BAD_REQUEST', 'A trash confirmation action must be purge or discard.', {})
    }
    cleanupTrashConfirmations()
    // Re-use the live token for this (trashId, action) pair. A second click on
    // "empty the bin", or a Client that retries, must not consume one slot of
    // the ceiling per click — and the token the user is already holding has to
    // stay the valid one.
    for (const [token, record] of trashConfirmations) {
      if (record.trashId === trashId && record.action === action && record.expiresAt > now()) {
        // Sliding expiry on reuse. Returning the remaining TTL meant a retry at
        // the tail of the window handed the user a token that expired milliseconds
        // later, so the confirmation they had just re-requested answered
        // `E_CONFIRM_EXPIRED`. Re-using the token must also renew it.
        record.expiresAt = now() + config.confirmTokenTtlMs
        return { token, expiresAt: record.expiresAt, phrase: 'DELETE' }
      }
    }
    // Refuse instead of evicting. The previous ceiling dropped the tokens that
    // expired soonest, so a client that never spent its tokens silently
    // invalidated the user's real one and their next purge failed with
    // `E_CONFIRM_INVALID` — the ceiling protected memory but broke the feature.
    // It sits far above any human workflow (512 live confirmations), so the
    // request that would cross it is the abuse, not the confirmation.
    if (trashConfirmations.size >= TRASH_CONFIRMATION_MAX) {
      throw new DeleteError('E_RATE_LIMITED', 'Too many outstanding permanent-deletion confirmations; finish or wait for them to expire.', {
        retryAfterMs: config.confirmTokenTtlMs,
        limit: TRASH_CONFIRMATION_MAX,
      })
    }
    const token = randomBytes(24).toString('hex')
    const record = { trashId, action, expiresAt: now() + config.confirmTokenTtlMs }
    trashConfirmations.set(token, record)
    // Trim AFTER inserting so a token that expired while this call was being
    // prepared cannot survive the ceiling.
    cleanupTrashConfirmations()
    return { token, expiresAt: record.expiresAt, phrase: 'DELETE' }
  }

  function validateTrashConfirmation(token, trashId, action) {
    if (typeof token !== 'string' || token === '') {
      throw new DeleteError('E_CONFIRM_REQUIRED', 'Request a trash confirmation (POST /trash/confirm) before purging.', {})
    }
    const record = trashConfirmations.get(token)
    if (record === undefined) {
      throw new DeleteError('E_CONFIRM_INVALID', 'The trash confirmation is unknown or was already used.', {})
    }
    if (record.expiresAt <= now()) {
      trashConfirmations.delete(token)
      throw new DeleteError('E_CONFIRM_EXPIRED', 'The trash confirmation expired; request a new one.', { expiredAt: record.expiresAt })
    }
    if (record.trashId !== trashId || record.action !== action) {
      throw new DeleteError('E_CONFIRM_INVALID', 'The trash confirmation does not match this entry and action.', {})
    }
    return { token, record }
  }

  function markTrashConfirmationUsed(validated) {
    trashConfirmations.delete(validated.token)
  }

  function planKeyOf({ sessionIds, includeMemory, mode }) {
    return JSON.stringify({ ids: [...sessionIds].sort(), includeMemory: includeMemory === true, mode })
  }

  async function preview({ sessionIds, includeMemory, mode }) {
    const rate = limiter.status()
    if (rate.remaining === 0) {
      const retryAfterMs = rate.resetAt === null ? 60_000 : Math.max(1, rate.resetAt - now())
      throw new DeleteError('E_RATE_LIMITED', `Too many deletions; retry in ${Math.ceil(retryAfterMs / 1000)}s.`, {
        retryAfterMs,
        limit: rate.limit,
      })
    }
    const batchLimit = Math.max(1, Math.min(config.maxBatchSessions, rate.remaining))
    if (sessionIds.length > batchLimit) {
      throw new DeleteError('E_BATCH_TOO_LARGE', `At most ${batchLimit} conversations can be deleted in one batch right now.`, {
        count: sessionIds.length,
        limit: batchLimit,
        maxBatchSessions: config.maxBatchSessions,
        rateRemaining: limiter.status().remaining,
      })
    }
    const sessions = []
    const blocked = []
    // `inspect()` only reads (persistence stat + projection + cached list), so
    // the per-session preflight fans out. A 50-item batch used to pay 50 serial
    // round trips before the dialog could render the plan.
    const inspected = await mapLimit(sessionIds, PREFLIGHT_CONCURRENCY, (id) => gateway.inspect(id))
    for (let index = 0; index < sessionIds.length; index += 1) {
      const id = sessionIds[index]
      const session = inspected[index]
      if (session === null) {
        blocked.push({ sessionId: id, policy: { ok: false, code: 'E_NOT_FOUND', message: 'The conversation was not found.' } })
        continue
      }
      const policy = evaluateSessionPolicy({ session, workspace: session.workspace, live: session.live, mode, config })
      const item = {
        id: session.id,
        title: session.title,
        // The picker renders this as a subtitle, so it stays — but only as the
        // last path segment. `cwd` is already a PATH_KEYS entry in the redactor;
        // this route just never passed through it, which is how an absolute
        // workspace path reached the browser on every preview.
        cwd: typeof session.cwd === 'string' ? shortPath(session.cwd) : null,
        events: session.events,
        sizeBytes: session.sizeBytes,
        live: session.live,
        archived: session.archived,
        // Host paths never cross the wire. `gateway.inspect()` returns
        // `{ id, title, path, index }`, but this is a SUCCESS response, so it
        // never passes through `redactDetails` — the absolute `path` would
        // leak the operator's directory layout, and the Client only reads the
        // id/title for grouping anyway.
        workspace: session.workspace == null
          ? session.workspace
          : { id: session.workspace.id, title: session.workspace.title },
        policy: policy.ok ? { ok: true, warnings: policy.warnings } : { ok: false, code: policy.error.code, message: policy.error.message },
      }
      sessions.push(item)
      if (!policy.ok) blocked.push({ sessionId: id, policy: item.policy })
    }

    // When every session is blocked there is no plan to execute, so the memory
    // count (index reads + parsing) is skipped rather than computed for nothing.
    const emptyMemory = { total: 0, bySession: Object.fromEntries(sessionIds.map((id) => [id, 0])), protected: 0, adapters: [] }
    const memory = !config.memory.enabled
      ? { ...emptyMemory, disabled: true }
      : blocked.length === 0
        ? await memoryService.countForSessions(sessionIds)
        : { ...emptyMemory, skipped: true }
    const adapterStates = await memoryService.status()
    const confirmation = blocked.length === 0 ? issueConfirmation({ sessionIds, includeMemory, mode }) : null

    // Worst-case wall time for the matching `/delete`: one lock acquisition,
    // plus per live session a bounded drain, plus per session the memory
    // export/restore under the plugin-private lock. The Client MUST use this
    // instead of its own estimate, otherwise it aborts while the Host is still
    // deleting and retries into an in-flight transaction.
    const liveCount = sessions.filter((item) => item.live === true).length
    const planTimeoutMs = planLockBudgetMs(sessionIds.length, liveCount, config.liveDrainMs, planBudget)

    return {
      sessions,
      blocked,
      memory: redactDetails({
        enabled: config.memory.enabled,
        deleteMode: config.memory.deleteMode,
        total: memory.total,
        protected: memory.protected,
        bySession: memory.bySession,
        adapters: memory.adapters,
        // Only the fields the dialog renders. `registry.status()` also carries
        // `storePath`, an absolute filesystem handle that must not reach the
        // browser — `/state` already strips it for the same reason. `reason`
        // is a raw ENOENT/EPERM message when a store is unavailable, so this
        // SUCCESS response goes through the redactor too: the Client renders
        // `reason` verbatim, and the absolute `_index.json` path used to reach
        // the browser on every preview of a missing memory store.
        stores: adapterStates.map(({ id, label, available, reason }) => ({ id, label, available, reason })),
      }),
      plan: { sessionIds, includeMemory, mode, count: sessionIds.length },
      confirmation,
      limits: {
        maxBatchSessions: config.maxBatchSessions,
        effectiveBatch: batchLimit,
        maxDeletesPerMinute: config.maxDeletesPerMinute,
        rate: limiter.status(),
        trashRetentionDays: config.trashRetentionDays,
        confirmTokenTtlMs: config.confirmTokenTtlMs,
        planTimeoutMs,
        // How long the Client should wait for the answer: the plan's own lock
        // budget plus the queueing grace. The Client used to derive a shorter
        // number and give up 60 s before the Host finished.
        queueTimeoutMs: queueBudgetFor(planTimeoutMs),
      },
    }
  }

  async function deletePlan(body, { source: requestSource = PROCESS_AUDIT_SOURCE } = {}) {
    const sessionIds = normalizeSessionIds(body)
    const mode = normalizeMode(body, config)
    const includeMemory = normalizeBoolean(body, 'includeMemory')
    const batchLimit = effectiveBatchLimit()
    if (sessionIds.length > batchLimit) {
      throw new DeleteError('E_BATCH_TOO_LARGE', `At most ${batchLimit} conversations can be deleted in one batch right now.`, {
        count: sessionIds.length,
        limit: batchLimit,
        maxBatchSessions: config.maxBatchSessions,
        rateRemaining: limiter.status().remaining,
      })
    }
    if (!config.enabled) throw new DeleteError('E_DISABLED', 'Conversation deletion is disabled by configuration.', {})

    // Confirmation is validated BEFORE any side effect. The token is consumed
    // only once the phrase and the rate budget have passed, so a typo or a
    // temporary rate limit does not force the user to re-preview.
    const validated = validateConfirmation(body?.confirmToken, { sessionIds, includeMemory, mode })
    const phrase = typeof body?.confirmPhrase === 'string' ? body.confirmPhrase.trim() : ''
    // Compared case-insensitively: Android soft keyboards capitalise the first
    // letter of a sentence, so "Delete" arrived where the Host expected
    // "DELETE" and the only feedback was a refusal with no explanation. The
    // phrase is a deliberate friction, not a spelling test.
    const phraseMatches = validated.record.phrase === '' || phrase.toUpperCase() === validated.record.phrase.toUpperCase()
    if (!phraseMatches) {
      throw new DeleteError('E_CONFIRM_PHRASE', `Type “${validated.record.phrase}” to confirm this deletion.`, {
        expected: validated.record.phrase,
        received: phrase.slice(0, 40),
      })
    }

    // The gateway caches list rows and the workspace's archived/pinned sets for
    // 1.5s. A pin or an archive made inside that window would be judged from the
    // stale snapshot and the captured undo state would be wrong (a rolled-back
    // delete used to un-pin a conversation that had just been pinned), so the
    // mutation preflight starts from a freshly read state.
    gateway.invalidate()

    // Preflight EVERY session before mutating ANY of them: a batch either
    // starts with a fully authorized plan or is refused with the complete list
    // of reasons, never half-executed because the last id was forbidden.
    const sessions = []
    const refusals = []
    // Read-only preflight, same bounded fan-out as `preview`: nothing mutates
    // here, so the order of the reads is irrelevant — only the order of the
    // resulting `sessions`/`refusals` lists is, and that is rebuilt below.
    const preflighted = await mapLimit(sessionIds, PREFLIGHT_CONCURRENCY, (id) => gateway.inspect(id))
    for (let index = 0; index < sessionIds.length; index += 1) {
      const id = sessionIds[index]
      const session = preflighted[index]
      if (session === null) {
        refusals.push({ sessionId: id, code: 'E_NOT_FOUND', message: 'The conversation was not found.' })
        continue
      }
      const policy = evaluateSessionPolicy({ session, workspace: session.workspace, live: session.live, mode, config })
      if (!policy.ok) refusals.push({ sessionId: id, code: policy.error.code, message: policy.error.message })
      else sessions.push(session)
    }
    if (refusals.length > 0) {
      await audit
        .append({
          id: `${requestId()}:delete:denied`,
          action: 'delete',
          result: 'denied',
          sessionIds,
          mode,
          includeMemory,
          actor: 'local-user',
          refusals,
          source: requestSource,
        })
        .catch(() => {})
      // Report the ACTUAL first refusal. The wire code is what the Client
      // localizes, so hard-coding E_POLICY_ORPHAN made every refusal (live,
      // protected, outside roots, not found) read as "not owned by a
      // workspace". The HTTP status still comes from that same real code.
      const first = refusals[0]
      throw new DeleteError(first.code ?? 'E_POLICY_ORPHAN', first.message, { refusals }, {
        httpStatus: ERROR_STATUS[first.code] ?? 403,
      })
    }

    // Budget is consumed per actually-attempted deletion: a failed item must
    // not silently spend the minute quota it never used. The very first item
    // still refuses outright with 429 (the existing contract); once a plan
    // has started, later exhausted items are recorded as failures.
    //
    // A refusal inside the loop uses `continue`, never `break`: `break` used
    // to drop every session after the exhausted one from both `results` and
    // `failures`, so a batch of 50 with a 20/min budget left items 22-50
    // looking like the plan never mentioned them. Under the per-plan
    // serialize this is still visible via `maxBatchSessions` > budget.
    const request = requestId()
    const results = []
    const failures = []
    for (const session of sessions) {
      const reservation = limiter.take(1)
      if (!reservation.ok) {
        const rateError = new DeleteError('E_RATE_LIMITED', `Too many deletions; retry in ${Math.ceil(reservation.retryAfterMs / 1000)}s.`, {
          retryAfterMs: reservation.retryAfterMs,
          limit: reservation.limit,
        })
        if (results.length === 0 && failures.length === 0) throw rateError
        failures.push({ sessionId: session.id, error: rateError.toJSON() })
        continue
      }
      try {
        const outcome = await runSelfMutation(session.id, () => performSessionDelete({
          session,
          mode,
          includeMemory,
          ops,
          trash,
          audit,
          config,
          now,
          actor: 'local-user',
          source: requestSource,
          requestId: request,
        }))
        results.push({
          sessionId: session.id,
          title: session.title,
          trashId: outcome.entry.trashId,
          mode,
          memory: outcome.memory.total,
          durationMs: outcome.durationMs,
        })
      } catch (error) {
        // The deletion never happened: refund the slot so a failed item does
        // not consume the per-minute quota of a successful one.
        reservation.release()
        const normalized = asDeleteError(error)
        failures.push({ sessionId: session.id, error: normalized.toJSON() })
        logger.error?.(`[conversation-recycle-bin] delete failed for ${session.id}: ${normalized.message}`)
      }
    }
    gateway.invalidate()
    invalidateTrashCache()

    // The token is burned only once the whole plan went through. It used to be
    // marked used before the first item, so a batch that failed halfway left the
    // user holding a dead token: the remaining sessions could not be retried
    // without previewing again and retyping the confirmation phrase. The token
    // is bound to (ids, mode, includeMemory), so a retry can only replay this
    // same plan — already-deleted sessions answer E_NOT_FOUND, never a second
    // deletion.
    if (failures.length === 0) markConfirmationUsed(validated)
    if (results.length === 0 && failures.length > 0) {
      const first = failures[0].error
      throw new DeleteError(first.code, first.message, { ...(first.details ?? {}), failures })
    }
    return { requestId: request, results, failures, mode, includeMemory }
  }

  async function restoreEntry(trashId, { source: requestSource = PROCESS_AUDIT_SOURCE } = {}) {
    if (typeof trashId !== 'string' || trashId === '') throw new DeleteError('E_BAD_REQUEST', 'A recycle-bin id is required.', {})
    const entry = await trash.read(trashId)
    if (entry === null) throw new DeleteError('E_TRASH_NOT_FOUND', 'The recycle-bin entry was not found.', { trashId })
    const result = await runSelfMutation(entry.sessionId, () => performRestore({ entry, ops, trash, audit, now, actor: 'local-user', source: requestSource, requestId: requestId() }))
    gateway.invalidate()
    invalidateTrashCache()
    return result
  }

  async function purgeEntry(trashId, confirmPhrase, { source: requestSource = PROCESS_AUDIT_SOURCE } = {}) {
    if (typeof trashId !== 'string' || trashId === '') throw new DeleteError('E_BAD_REQUEST', 'A recycle-bin id is required.', {})
    if (typeof confirmPhrase !== 'string' || confirmPhrase.trim().toUpperCase() !== 'DELETE') {
      throw new DeleteError('E_CONFIRM_PHRASE', 'Type “DELETE” to permanently delete this entry.', { expected: 'DELETE' })
    }
    const entry = await trash.read(trashId)
    if (entry === null) throw new DeleteError('E_TRASH_NOT_FOUND', 'The recycle-bin entry was not found.', { trashId })
    // Purging a soft entry performs the missing hard stages on a still-live
    // session. The cascade's quiesce step stops that session first; if it
    // cannot be stopped within liveDrainMs, the purge fails and rolls back.
    const result = await runSelfMutation(entry.sessionId, () => performPurge({ entry, ops, trash, audit, now, actor: 'local-user', source: requestSource, requestId: requestId() }))
    gateway.invalidate()
    invalidateTrashCache()
    return result
  }

  /**
   * Remove an entry that never committed (failed / pending / interrupted).
   * These used to be invisible in the UI and rejected by both restore and
   * purge, so they stayed on disk forever.
   */
  async function discardEntry(trashId, confirmPhrase, force = false, { source: requestSource = PROCESS_AUDIT_SOURCE } = {}) {
    if (typeof trashId !== 'string' || trashId === '') throw new DeleteError('E_BAD_REQUEST', 'A recycle-bin id is required.', {})
    // Validate before anything joins it into a path. `trash.read` answers null
    // for a malformed id, which used to fall through to the "directory may
    // still be on disk" branch below and turn this into an arbitrary-path
    // existence probe.
    if (!isTrashId(trashId)) throw new DeleteError('E_BAD_REQUEST', 'The recycle-bin id is malformed.', {})
    if (typeof confirmPhrase !== 'string' || confirmPhrase.trim().toUpperCase() !== 'DELETE') {
      throw new DeleteError('E_CONFIRM_PHRASE', 'Type “DELETE” to discard this incomplete entry.', { expected: 'DELETE' })
    }
    let entry = await trash.read(trashId)
    if (entry === null) {
      // Missing/corrupt manifest: the directory itself may still be on disk.
      // Verify it exists, then discard against the actual payload; the disk
      // checks inside performDiscard still refuse a folder holding a log or
      // memory files, so a stranded directory can be cleaned without ever
      // trusting the unreadable manifest.
      const dir = join(paths.trashDir, trashId)
      if (!(await ops.pathExists(dir))) {
        throw new DeleteError('E_TRASH_NOT_FOUND', 'The recycle-bin entry was not found.', { trashId })
      }
      entry = {
        trashId,
        sessionId: null,
        title: null,
        mode: null,
        includeMemory: false,
        deletedAt: 0,
        updatedAt: 0,
        status: 'unreadable',
        memory: { adapters: [], total: 0 },
        sessionLog: null,
        catalog: null,
      }
    }
    const result = await performDiscard({ entry, ops, trash, audit, now, actor: 'local-user', source: requestSource, requestId: requestId(), force: force === true })
    invalidateTrashCache()
    return result
  }

  /**
   * The "archive → recycle bin" switch as the panel and the prompt need it.
   *
   * `effective` is the only field that decides behaviour; `reason` explains a
   * `off` (operator veto, plugin disabled, or — the common one — the user has
   * not answered the prompt yet).
   */
  async function autoArchiveStatus() {
    const { state, warnings } = await autoArchiveStore.read()
    const gate = effectiveAutoArchive({
      pluginEnabled: config.enabled,
      configEnabled: config.autoArchive.enabled,
      autoState: state,
    })
    return {
      // The Settings page renders the toggle from these, never from its own copy.
      configured: config.autoArchive.enabled,
      askOnUpgrade: config.autoArchive.askOnUpgrade,
      state: state.state,
      effective: gate.mode,
      reason: gate.reason,
      decidedAt: state.decidedAt,
      decidedBy: state.decidedBy,
      ackedVersion: state.ackedVersion,
      baseArchivedAt: state.baseArchivedAt,
      // "Ask once after the upgrade" is answered by the Host, so a cleared
      // browser cache cannot make the prompt reappear (and cannot hide it).
      promptPending: shouldPromptForDecision({
        pluginEnabled: config.enabled,
        configEnabled: config.autoArchive.enabled,
        askOnUpgrade: config.autoArchive.askOnUpgrade,
        autoState: state,
      }),
      // A Host without the archive events can never schedule an entry; saying so
      // is what stops the UI from promising a cleanup that cannot happen.
      hookAvailable: archiveHookAvailable === true,
      retentionDays: config.trashRetentionDays,
      // `hold` = archive-filed entries stay until the user purges them;
      // `purge` = they are swept like a deletion. The Client renders the
      // countdown only for `purge`.
      retentionMode: config.autoArchive.retentionMode,
      warnings,
    }
  }

  /**
   * Record the user's answer to the one-time prompt (or flip the switch later).
   *
   * Deliberately NOT a deletion: it only writes the state file, so it stays
   * reachable when `enabled: false` disables the destructive half of the plugin
   * (otherwise a user could never answer the prompt).
   */
  async function ackAutoArchive(decision, { decidedBy = PROCESS_AUDIT_SOURCE, claimedSource = null } = {}) {
    if (decision !== 'on' && decision !== 'off') {
      throw new DeleteError('E_BAD_REQUEST', 'The decision must be "on" or "off".', {})
    }
    if (config.autoArchive.enabled !== true) {
      throw new DeleteError('E_DISABLED', 'Automatic archiving is disabled by the operator configuration.', {})
    }
    // The write is a read-modify-write on one small file, so it belongs under the
    // same mutation lock as every other durable change: two Hosts answering at
    // once must not interleave into a half-written state.
    return serialize(async () => {
      const next = await autoArchiveStore.decide({ decision, version: PLUGIN_VERSION, decidedBy })
      await audit
        .append({
          id: `auto-archive:${decision}:${next.decidedAt}`,
          action: 'auto-archive-decision',
          result: 'success',
          sessionId: null,
          title: null,
          decision,
          retentionDays: config.trashRetentionDays,
          actor: 'local-user',
          requestId: null,
          source: decidedBy,
          // What the caller said it was, recorded but never trusted. Keeping both
          // makes a forged attribution self-evident instead of invisible.
          ...(claimedSource === null ? {} : { claimedSource }),
        })
        .catch((error) => logger.warn?.(`[conversation-recycle-bin] could not audit the auto-archive decision: ${error?.message ?? error}`))
      return autoArchiveStatus()
    }, { lockTimeoutMs: 15_000 })
  }

  /**
   * The Host told us a conversation was archived. MUST RETURN SYNCHRONOUSLY.
   *
   * This runs inside the registry's own operation (the Host awaits its
   * listeners before the archive call can finish), so anything awaited here —
   * including the deletion itself, whose soft path touches the catalog — would
   * make the registry wait for itself. The work is therefore scheduled on the
   * next macrotask with `setImmediate`.
   */
  function autoTrashOnArchive(sessionId) {
    if (archiveHookAvailable !== true) return
    if (typeof sessionId !== 'string' || sessionId === '' || !SESSION_ID_PATTERN.test(sessionId)) return
    // The plugin's own archive calls (a soft delete, a restore rollback, the
    // quiesce barrier) reach this listener too — the Host makes no distinction.
    // The fence is checked synchronously here because the event fires inside
    // that operation, so the set is still populated.
    if (selfMutating.has(sessionId)) return
    // A newer archive supersedes a still-pending attempt for the same session.
    const previous = autoArchiveAttempts.get(sessionId)
    if (previous !== undefined) previous.cancelled = true
    const attempt = { cancelled: false, scheduledAt: now() }
    autoArchiveAttempts.set(sessionId, attempt)
    setImmediate(() => {
      void (async () => {
        if (attempt.cancelled || autoArchiveAttempts.get(sessionId) !== attempt) return
        try {
          const result = await runAutoArchive(sessionId, attempt)
          if (result?.skipped !== undefined && result.skipped !== 'cancelled') {
            logger.info?.(`[conversation-recycle-bin] auto-archive skipped ${sessionId}: ${result.skipped}`)
          }
        } catch (error) {
          const normalized = asDeleteError(error)
          logger.warn?.(`[conversation-recycle-bin] auto-archive failed for ${sessionId}: ${normalized.code} ${normalized.message}`)
        } finally {
          if (autoArchiveAttempts.get(sessionId) === attempt) autoArchiveAttempts.delete(sessionId)
        }
      })()
    })
  }

  /**
   * The Host is about to UNARCHIVE a conversation. Synchronous, never throws.
   *
   * Current Hosts retain the archived state when a `session-unarchiving`
   * listener rejects, so throwing here would make the conversation impossible
   * to bring back. The plugin's own unarchives (purge, restore, rollback) are
   * fenced out: those must not cancel an entry they themselves created.
   */
  function cancelAutoArchive(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    if (selfMutating.has(sessionId)) return
    const attempt = autoArchiveAttempts.get(sessionId)
    if (attempt === undefined) return
    attempt.cancelled = true
    autoArchiveAttempts.delete(sessionId)
  }

  /**
   * Create the recycle-bin entry for one archived conversation.
   *
   * Every guard is re-evaluated INSIDE the mutation lock, because the answer can
   * change while the request waits for it: the user may answer the prompt, flip
   * the switch, or unarchive the conversation.
   */
  /**
   * Record why an automatic filing did NOT happen.
   *
   * Every skip used to be a `logger.info` line, which meant "I archived this
   * conversation and it never appeared in the bin" was unexplainable after the
   * fact — the host does not replay the event, so there was nothing else to go
   * on. `title` stays null: this path never records conversation content.
   */
  async function recordAutoSkip(sessionId, code) {
    await audit
      .append({
        id: `auto-archive:skip:${sessionId}:${code}:${now()}`,
        action: 'auto-archive-skip',
        result: 'skipped',
        sessionId,
        title: null,
        code,
        actor: AUTO_ACTOR,
        requestId: null,
        source: AUTO_SOURCE,
      })
      .catch(() => {})
  }

  async function runAutoArchive(sessionId, attempt) {
    const gate = async () => effectiveAutoArchive({
      pluginEnabled: config.enabled,
      configEnabled: config.autoArchive.enabled,
      autoState: (await autoArchiveStore.read()).state,
    })
    const first = await gate()
    if (first.mode !== 'on') return { skipped: first.reason }
    if (attempt.cancelled) return { skipped: 'cancelled' }
    return serialize(async () => {
      const inside = await gate()
      if (inside.mode !== 'on') return { skipped: inside.reason }
      if (attempt.cancelled) return { skipped: 'cancelled' }
      // Drop the workspace-state cache BEFORE judging. `gateway.inspect()` reads
      // `archived` through a 1.5 s TTL cache, and this path is entered from the
      // archive event itself — so the cache very often still describes the world
      // from BEFORE this archive. Archiving B within 1.5 s of A then read B as
      // "not archived" and skipped it with nothing but an info log: the second of
      // two quick archives never reached the bin, which is the most ordinary
      // gesture there is. `sweepExpiredTrash` already invalidates before its own
      // inspect; this half simply did not.
      //
      // Only the workspace state is dropped, not the whole list. `invalidate()`
      // clears the list cache too, and `inspect()` then has to rebuild it —
      // `registry.list()` plus one projection read per session — inside the
      // cross-process mutation lock this whole block holds. A batch archive of M
      // conversations paid M full rebuilds and blocked the user's own delete
      // behind them. The archive flag is answered by the registry, which is what
      // `invalidateState()` drops.
      gateway.invalidateState()
      let session
      try {
        session = await gateway.inspect(sessionId)
      } catch {
        await recordAutoSkip(sessionId, 'unreadable')
        return { skipped: 'unreadable' }
      }
      if (session === null || session === undefined) {
        await recordAutoSkip(sessionId, 'not-found')
        return { skipped: 'not-found' }
      }
      if (session.archived !== true) {
        // Also the ordinary "the user un-archived it before we got here" race,
        // but recording it is the only way to answer "why is this one missing".
        await recordAutoSkip(sessionId, 'not-archived')
        return { skipped: 'not-archived' }
      }
      // The same ownership policy the HTTP routes enforce. The automatic path
      // bypasses those routes, so it must not become a way around
      // `protectedSessionIds`, the workspace-root allowlist, subagent/orphan
      // rules or the live-session rules.
      const verdict = evaluateSessionPolicy({ session, workspace: session.workspace, live: session.live, mode: 'soft', config })
      if (!verdict.ok) {
        await audit
          .append({
            id: `auto-archive:skip:${sessionId}:${now()}`,
            action: 'auto-archive-skip',
            result: 'refused',
            sessionId,
            title: null,
            code: verdict.error.code,
            actor: AUTO_ACTOR,
            requestId: null,
            source: AUTO_SOURCE,
          })
          .catch(() => {})
        return { skipped: verdict.error.code }
      }
      // Idempotency. At-least-once delivery is normal for a lifecycle event, and
      // a second entry for one session would let the sweep purge the same
      // conversation twice under two different deadlines.
      const { entries } = await trash.scanAll()
      const existing = findActiveEntryForSession(entries, sessionId)
      if (existing !== null) return { skipped: 'duplicate', trashId: existing.trashId }
      // Automatic filing is NOT a user deletion: charging it against the shared
      // limiter let a batch archive exhaust the human's interactive allowance and
      // answer them with 429 for something they did not do. It keeps its own
      // window — independent, but bounded (see AUTO_FILING_LIMIT).
      const stamp = now()
      if (autoFilingWindow.startedAt === 0 || stamp - autoFilingWindow.startedAt >= AUTO_FILING_WINDOW_MS) {
        autoFilingWindow.startedAt = stamp
        autoFilingWindow.count = 0
      }
      if (autoFilingWindow.count >= AUTO_FILING_LIMIT) {
        // Silently dropping this is how a bulk archive quietly stops working: the
        // event is never replayed, so the conversation would stay out of the bin
        // forever with no trace anywhere.
        await recordAutoSkip(sessionId, 'rate-limited')
        return { skipped: 'rate-limited' }
      }
      autoFilingWindow.count += 1
      let outcome
      try {
        outcome = await performSessionDelete({
          session,
          // Forced again inside the cascade for this origin; passed for clarity.
          mode: 'soft',
          includeMemory: false,
          ops,
          trash,
          audit,
          config,
          now,
          actor: AUTO_ACTOR,
          source: AUTO_SOURCE,
          requestId: requestId(),
          origin: AUTO_ORIGIN,
        })
      } catch (error) {
        // The filing never happened: give the slot back, so a transient failure
        // does not count against the automatic window.
        if (autoFilingWindow.count > 0) autoFilingWindow.count -= 1
        throw error
      }
      gateway.invalidate()
      invalidateTrashCache()
      return { trashId: outcome.entry.trashId }
    }, { lockTimeoutMs: planLockBudgetMs(1, 0, config.liveDrainMs, planBudget) })
  }

  async function state() {
    // Only wire fields the Client renders; adapter `storePath` is an absolute
    // filesystem handle and must not leave the Host.
    //
    // `reason` is the adapter's own diagnostic text and it is the one field
    // here that can carry a path: an unreadable index surfaces as
    // `ENOENT … C:\Users\<name>\.dsh\…`, or as EPERM/EBUSY with the file in
    // the message. `/state` is a SUCCESS response, so it never passed through
    // `redactDetails` — the plugin's own contract ("Host paths are redacted
    // before crossing HTTP") was violated exactly on the route that is readable
    // without a connection fence. Redact the whole payload at the boundary.
    const adapters = (await memoryService.status()).map(({ id, label, available, reason }) => ({ id, label, available, reason }))
    const diagnostics = gateway.diagnostics()
    return redactDetails({
      enabled: config.enabled,
      version: PLUGIN_VERSION,
      // The Client cannot tell a broken deployment from a broken permission
      // otherwise: with `requireConnection` on and no service mounted, every
      // route answers 401 and the panel just looked empty.
      connectionFence: connectionFencePresent(),
      defaultMode: config.defaultMode,
      memory: {
        enabled: config.memory.enabled,
        deleteMode: config.memory.deleteMode,
        adapters,
      },
      limits: {
        maxBatchSessions: config.maxBatchSessions,
        effectiveBatch: effectiveBatchLimit(),
        maxDeletesPerMinute: config.maxDeletesPerMinute,
        rate: limiter.status(),
        trashRetentionDays: config.trashRetentionDays,
        confirmTokenTtlMs: config.confirmTokenTtlMs,
        // Trash mutations take the fixed trash budget; the Client waits for it
        // instead of using its generic request timeout.
        queueTimeoutMs: queueBudgetFor(TRASH_LOCK_BUDGET_MS),
      },
      retention: {
        // Entries the sweep deliberately did NOT retire: automatic archive
        // entries are held for the user, never purged on a timer. Without this
        // count nothing in the product could explain "why is this still here
        // after 30 days?".
        deferred: lastRetentionResult?.deferred ?? 0,
        lastSweep: lastRetentionResult,
      },
      // Why a title may be missing, without exposing a path: the counts and the
      // legacy-table verdict let the Client say "the Host's projection format
      // changed" instead of silently showing blank rows.
      diagnostics,
      ui: config.ui,
      feedback: feedbackService.status(),
      // The Settings page owns the toggle and the one-time upgrade prompt; both
      // are authoritative here so a cleared browser cache changes nothing.
      autoArchive: await autoArchiveStatus(),
      // Configuration the Host silently adjusted. `normalizeConfig` downgrades
      // `retentionMode: 'purge'` to `hold` when `requireOwnerPeer` is on, and that
      // warning used to go to the Host console only: the Settings page showed
      // `hold` while the config file said `purge`, with nothing to explain the
      // difference. Publishing the list is what makes the downgrade answerable.
      configWarnings: [...configWarnings],
    })
  }

  async function sessionsForUi() {
    // `gateway.list()` fills titles and `createdAt` from the per-session
    // projections for every row, so there is no second enrichment pass here.
    const sessions = await gateway.list()
    // Every row carries its own policy verdict: "select all" used to include
    // subagent/orphan/out-of-root conversations that `/preview` then refuses
    // as a whole batch, leaving the user with a disabled button and no hint
    // which row to uncheck. Judge with the configured default mode (the mode
    // the dialog opens in): with `stopLiveSessions: false`, hard is stricter
    // than soft for live sessions, so a fixed soft verdict would mark those
    // rows deletable only for the server to refuse later.
    return sessions.map((session) => {
      const verdict = evaluateSessionPolicy({ session, workspace: session.workspace, live: session.live, mode: config.defaultMode, config })
      return {
        id: session.id,
        title: session.title,
        // Shortened, not dropped: the row renders it as a subtitle. See the
        // `<id> = cwd` note in `core/redact.js` PATH_KEYS.
        cwd: typeof session.cwd === 'string' ? shortPath(session.cwd) : null,
        updatedAt: session.updatedAt,
        running: session.running,
        live: session.live,
        blank: session.blank,
        archived: session.archived,
        pinned: session.pinned,
        origin: session.origin,
        workspace: session.workspaceId === null ? null : { id: session.workspaceId },
        deletable: verdict.ok,
        policy: verdict.ok
          ? { ok: true, warnings: verdict.warnings }
          : { ok: false, code: verdict.error.code, message: verdict.error.message },
      }
    })
  }

  /** Ordered map with at most `limit` filesystem probes in flight. */
  async function mapLimit(items, limit, fn) {
    const out = new Array(items.length)
    let next = 0
    const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
      while (true) {
        const index = next
        next += 1
        if (index >= items.length) return
        out[index] = await fn(items[index], index)
      }
    })
    await Promise.all(workers)
    return out
  }

  /** Disk payload of one entry, for the capability flags the Client renders. */
  async function entryDisk(trashId, entry = null) {
    if (!isTrashId(trashId)) return { hasLogFiles: false, hasMemoryFiles: false, payloadRecoverable: null }
    let dir
    try {
      dir = trash.entryDir(trashId)
    } catch {
      return { hasLogFiles: false, hasMemoryFiles: false, payloadRecoverable: null }
    }
    const hasLogFiles = await ops.pathExists(join(dir, 'session'))
    let hasMemoryFiles
    try {
      hasMemoryFiles = await ops.hasFiles(join(dir, 'memory'))
    } catch (error) {
      // Unreadable is not empty: report the folder as holding files so no
      // capability flag offers an action that would delete them unseen.
      logger.warn?.(`[conversation-recycle-bin] could not read the memory folder of ${trashId}: ${error?.message ?? error}`)
      hasMemoryFiles = true
    }
    // A log that is on disk but whose header cannot be read is a dead end: not
    // restorable (there is no path to put it back to) and not purgeable (the
    // status never commits). Only "discard" can reclaim that space, so the flag
    // must say so instead of advertising a restore that always fails.
    let payloadRecoverable = null
    if (hasLogFiles === true && entry !== null && (entry.sessionLog === null || entry.sessionLog === undefined)) {
      try {
        const rebuilt = await ops.recoverSessionLog(entry)
        payloadRecoverable = rebuilt !== null
      } catch (error) {
        // A locked file is not an unreadable one: EACCES/EBUSY means "ask again
        // later". Report the payload as UNKNOWN so the panel keeps offering
        // restore instead of advertising a forced discard that would delete
        // memory the user could still get back.
        logger.warn?.(`[conversation-recycle-bin] could not read the log of ${trashId} right now: ${error?.message ?? error}`)
        payloadRecoverable = null
      }
    }
    // Files under `memory/` with no readable bundle cannot be restored by
    // anything: the entry needs an explicit, phrase-confirmed exit for them.
    let strandedMemory = null
    if (hasMemoryFiles === true && entry !== null && entry.status !== 'trashed') {
      strandedMemory = await ops.hasStrandedMemory(dir).catch(() => null)
    }
    return { hasLogFiles, hasMemoryFiles, payloadRecoverable, strandedMemory }
  }

  async function serializeEntry(entry) {
    const retentionDays = config.trashRetentionDays
    // The Client must not recompute the window from `deletedAt`: a browser clock
    // that is a day off would shift the promise the Host actually keeps. The
    // countdown is therefore decided here, once, by the same predicate the sweep
    // uses (`daysUntilExpiry`), and `expiresAt` carries the absolute deadline.
    const daysLeft = daysUntilExpiry(entry, { retentionDays, now: now() })
    const disk = await entryDisk(entry.trashId, entry)
    // An entry created by archiving can be brought back by UNARCHIVING it, and
    // the sweep then refuses to purge it (`E_SESSION_ALIVE`). Left alone, the row
    // would keep advertising "expires in N days" forever — a promise the Host has
    // already decided not to keep. Only automatic entries are probed: user
    // deletions keep the existing behaviour and their existing cost.
    let revived = null
    if (isAutoEntry(entry) && typeof entry.sessionId === 'string' && entry.sessionId !== '') {
      try {
        const session = await gateway.inspect(entry.sessionId)
        if (session !== null && session !== undefined) revived = session.archived === false
      } catch {
        // Unknown is not "revived": keep the countdown and let the sweep decide.
        revived = null
      }
    }
    // An automatic entry is NEVER purged by the sweep (see `sweepExpiredTrash`):
    // the Host's archive contract is "hide the conversation, keep the log", so
    // the only exit is the user purging it by hand. Advertising "expires in N
    // days" would be the same lie 0.3.24 fixed in the other direction, so the
    // countdown is withheld for this origin instead of being computed and then
    // ignored by the janitor.
    // `hold` (default) withholds the countdown for archive-filed entries: the
    // sweep never retires them, so "expires in N days" would be exactly the lie
    // 0.3.24 fixed in the other direction. With `retentionMode: 'purge'` the
    // countdown is real again and must be shown.
    const autoHold = isAutoEntry(entry) && config.autoArchive.retentionMode !== 'purge' && revived !== true
    return {
      trashId: entry.trashId,
      sessionId: entry.sessionId,
      title: entry.title,
      mode: entry.mode,
      includeMemory: entry.includeMemory,
      // Additive fields. An older manifest has no `origin` and reads as a user
      // deletion, which is exactly what it was.
      origin: isAutoEntry(entry) ? AUTO_ORIGIN : 'user',
      archivedAt: entry.archivedAt ?? null,
      revived,
      deletedAt: entry.deletedAt,
      updatedAt: entry.updatedAt,
      daysLeft: revived === true || autoHold ? null : daysLeft,
      expiresAt: revived === true || autoHold || daysLeft === null ? null : entry.deletedAt + Number(retentionDays) * DAY_MS,
      // Why the countdown is absent. `null` = normal retention. The Client must
      // render a hold, not an empty countdown.
      hold: autoHold ? AUTO_ORIGIN : null,
      memory: entry.memory?.total ?? 0,
      memoryAdapters: Array.isArray(entry.memory?.adapters) ? entry.memory.adapters : [],
      hasSessionLog: entry.sessionLog !== null && entry.sessionLog !== undefined,
      status: entry.status,
      // The UI renders buttons from the same predicate the routes enforce. Disk
      // payload is part of that predicate: a manifest can be empty while the
      // moved log/memory copy is still on disk, and a status-only answer
      // advertised actions the routes refused.
      capabilities: entryCapabilities(entry, { ...disk, requirePayload: true }),
      // Whitelisted: the raw `cause` carries absolute paths (see publicEntryError).
      error: publicEntryError(entry.error),
    }
  }

  /**
   * A failed entry's error, as it may cross the wire.
   *
   * `cascade.js` stores the original `Error.message` in `cause`, which for a
   * rename failure reads
   *   EPERM: operation not permitted, rename 'D:\…\session.jsonl' -> 'D:\…\trash\x\session'
   * — two absolute paths plus the account name. The Client never renders it (it
   * reads `error.message`, and only on `unreadable` rows), so shipping it was
   * pure leakage with zero product value. Keep the machine-readable shape the UI
   * and the audit trail use; drop the sentence.
   */
  function publicEntryError(error) {
    if (error === null || typeof error !== 'object') return null
    return {
      failedStep: typeof error.failedStep === 'string' ? error.failedStep : null,
      rolledBack: error.rolledBack === true,
    }
  }

  /** A folder whose manifest cannot be read still has a reliable disk payload. */
  async function serializeUnreadable(item) {
    const disk = await entryDisk(item.trashId)
    return {
      trashId: item.trashId,
      sessionId: null,
      title: null,
      mode: null,
      includeMemory: false,
      deletedAt: 0,
      updatedAt: 0,
      memory: 0,
      memoryAdapters: [],
      hasSessionLog: false,
      status: 'unreadable',
      capabilities: entryCapabilities({ status: 'unreadable' }, disk),
      error: {
        code: item.reason,
        message: 'The manifest could not be read; discard this folder only after confirming it holds no log or memory files.',
      },
    }
  }

  async function trashList() {
    // GET must stay side-effect free (RFC 9110 §9.2.1). This used to kick off
    // the retention sweep, so a browser prefetch, a monitor poll or a plain
    // refresh could permanently purge entries the user still wanted to restore.
    // Retention is now driven only by the timers in `lib/index.js` (first sweep
    // after 60s, then every 6h) and by explicit, confirmed purges; `lastSweep`
    // still reports the last background result so vanished rows stay explainable.
    if (trashCache !== null && now() - trashCachedAt < TRASH_CACHE_TTL_MS) return trashCache
    // Every readable manifest is returned: `trashed` entries are the usable
    // recycle bin, while failed/pending/restoring/purging entries used to be
    // invisible and impossible to clean up at all. Directories whose manifest
    // is missing/corrupt are surfaced as `unreadable` so they are not stranded
    // on disk; the Client renders both groups separately.
    const { entries: all, unreadable } = await trash.scanAll()
    const trashed = all.filter((entry) => entry.status === 'trashed')
    const incompleteEntries = all.filter((entry) => entry.status !== 'trashed')
    const [entries, incomplete, unreadableRows] = await Promise.all([
      mapLimit(trashed, 8, serializeEntry),
      mapLimit(incompleteEntries, 8, serializeEntry),
      mapLimit(unreadable, 8, serializeUnreadable),
    ])
    const result = {
      entries,
      incomplete: [...incomplete, ...unreadableRows],
      // What the background sweep did last time, so entries that vanished can be
      // explained instead of looking like a bug. `null` until the first sweep.
      lastSweep: lastRetentionResult,
    }
    trashCache = result
    trashCachedAt = now()
    return result
  }

  /**
   * Automatic retention: purge entries that have been in the recycle bin for
   * more than `trashRetentionDays` days.
   *
   * The sweep runs under the same `serialize` lock as a user mutation, so it
   * can never interleave with a restore/purge of the same entry, and it re-reads
   * each manifest under that lock (the scan that selected the candidates ran
   * outside it). `force` exists for tests and for a Host that just started;
   * production callers use the throttle so a `/trash` poll cannot turn into a
   * scan-and-purge loop.
   *
   * Failure policy: one un-purgeable entry never aborts the sweep. The cascade
   * already wrote its own `purge:failed` audit record, and the entry stays in
   * the bin for the next run or for the user.
   */
  async function sweepExpiredTrash({ force = false } = {}) {
    // `enabled: false` is documented as the master switch, and every route
    // honours it with 503. A background chore that kept deleting entries while
    // the UI is unreachable would be the one path that contradicts it: the user
    // could neither see nor stop the deletion.
    if (config.enabled !== true) {
      return { enabled: false, purged: [], failed: [], retentionDays: 0 }
    }
    const retentionDays = config.trashRetentionDays
    if (!(Number(retentionDays) > 0)) return { enabled: false, purged: [], failed: [], retentionDays: 0 }
    if (retentionSweepInFlight !== null) return retentionSweepInFlight
    if (force !== true && now() - lastRetentionSweepAt < RETENTION_SWEEP_THROTTLE_MS) {
      return { skipped: true, purged: [], failed: [], retentionDays }
    }
    const run = (async () => {
      const scannedAt = now()
      // Clock-jump guard. `lastRetentionSweepAt` is this process's previous
      // sweep; a jump larger than a day means the wall clock moved under us (NTP,
      // a restored snapshot, a manual change), so "everything is expired" is an
      // artefact, not elapsed time. In that case only entries that were ALREADY
      // expired at the last sweep may go, which is none of the ones the jump
      // invented. The high-water mark advances either way, so the next sweep —
      // a normal six hours later — resumes the ordinary behaviour.
      const previousSweepAt = lastRetentionSweepAt
      const clockJump = previousSweepAt > 0 && scannedAt - previousSweepAt > RETENTION_CLOCK_JUMP_MS
      const { entries } = await trash.scanAll()
      const deferredSeen = []
      const expired = selectExpired(entries, { retentionDays, now: scannedAt, limit: RETENTION_MAX_PER_RUN })
        .filter((candidate) => {
          const retry = retentionRetries.get(candidate.trashId)
          if (retry !== undefined && retry.nextAt > scannedAt) return false
          // Automatic entries never leave the bin on a timer under the default
          // `hold` mode (see the refusal below), and they must not eat the
          // per-run slot budget that real expired deletions need. Record them for
          // the caller and drop them. `retentionMode: 'purge'` opts out of this
          // hold, and then they are ordinary candidates again.
          if (isAutoEntry(candidate) && config.autoArchive.retentionMode !== 'purge') {
            deferredSeen.push(candidate.trashId)
            return false
          }
          if (!clockJump) return true
          // Was it expired when we last looked? Then the jump did not create it.
          const deletedAt = Number(candidate.deletedAt)
          if (!Number.isFinite(deletedAt) || deletedAt <= 0) return false
          return deletedAt <= previousSweepAt - Number(retentionDays) * DAY_MS
        })
      if (clockJump) {
        logger.warn?.(`[conversation-recycle-bin] retention: the system clock jumped forward ${Math.round((scannedAt - previousSweepAt) / 3_600_000)}h; this sweep only advances its high-water mark`)
      }
      if (expired.length === 0) {
        return { purged: [], failed: [], deferred: deferredSeen, retentionDays, ...(clockJump ? { clockJump: true } : {}) }
      }
      return serialize(async () => {
        const purged = []
        const failed = []
        const deferred = deferredSeen
        // The janitor must decide from freshly read state: the gateway caches
        // `archived` for 1.5s, and a user who unarchives a conversation inside
        // that window would be judged "still archived" and have it purged.
        gateway.invalidate()
        for (const candidate of expired) {
          const entry = await trash.read(candidate.trashId)
          if (entry === null || !entryCapabilities(entry).canPurge) continue
          // `protectedSessionIds` is a deletion fence the user configured; an
          // unattended sweep must honour it for hard entries too, not just for
          // the soft path below. Otherwise a protected conversation survives the
          // manual delete (E_POLICY_PROTECTED) and is then purged by retention.
          if (typeof entry.sessionId === 'string' && config.protectedSessionIds.includes(entry.sessionId)) {
            failed.push({ trashId: candidate.trashId, code: 'E_POLICY_PROTECTED' })
            retentionRetries.set(candidate.trashId, { failures: 1, nextAt: now() + RETENTION_RETRY_MAX_MS })
            continue
          }
          // An entry filed by the archive listener is NOT a user deletion. The
          // Host's archive contract is "hide the conversation, keep the log", so
          // by default letting the janitor purge it would turn a reversible
          // sidebar action into permanent data loss N days later. These leave the
          // bin only when the user purges them by hand.
          //
          // `autoArchive.retentionMode: 'purge'` opts back into the original
          // promise ("archived → bin → gone after N days"). It is off by default
          // because it is the irreversible one; memory is untouched in both modes.
          if (isAutoEntry(entry) && config.autoArchive.retentionMode !== 'purge') {
            deferred.push(entry.trashId)
            continue
          }
          // A soft entry's log stays on disk, so "the session can still be
          // inspected" is its NORMAL state and must not block retention. Only a
          // conversation the user actually revived (unarchived) or one that is
          // running is left alone: purging it unattended would quiesce and
          // hard-delete the conversation the user is working in. Retention is a
          // janitor, not a killer.
          //
          // `archived` unknown (older Host shape, unreadable workspace state)
          // stays conservative: skip and let the user decide.
          if (entry.mode === 'soft' && typeof entry.sessionId === 'string' && entry.sessionId !== '') {
            let session = null
            try {
              session = await gateway.inspect(entry.sessionId)
            } catch {
              // Cannot decide whether it is back: refusing to purge is the safe
              // answer, and the retry policy keeps it out of the hot path.
              session = { unreadable: true }
            }
            if (session !== null && session !== undefined) {
              const revived = session.archived === false
              const running = session.running === true || session.live === true || session.unreadable === true
              if (revived || running || session.archived !== true) {
                failed.push({ trashId: candidate.trashId, code: 'E_SESSION_ALIVE' })
                // Re-check in hours, not in the next five minutes: a revived
                // conversation is a human decision, not a race to win.
                retentionRetries.set(candidate.trashId, { failures: 1, nextAt: now() + RETENTION_RETRY_MAX_MS })
                continue
              }
            }
          }
          try {
            await runSelfMutation(entry.sessionId, () => performPurge({ entry, ops, trash, audit, now, actor: RETENTION_ACTOR, source: 'retention', requestId: requestId() }))
            purged.push(entry.trashId)
            retentionRetries.delete(entry.trashId)
          } catch (error) {
            const normalized = asDeleteError(error)
            failed.push({ trashId: candidate.trashId, code: normalized.code })
            const failures = (retentionRetries.get(candidate.trashId)?.failures ?? 0) + 1
            const delay = Math.min(RETENTION_RETRY_BASE_MS * 2 ** (failures - 1), RETENTION_RETRY_MAX_MS)
            retentionRetries.set(candidate.trashId, { failures, nextAt: now() + delay })
            logger.warn?.(`[conversation-recycle-bin] retention: ${candidate.trashId} could not be purged (${normalized.code}); next attempt in ${Math.round(delay / 60_000)} min`)
          }
        }
        if (purged.length > 0) {
          gateway.invalidate()
          invalidateTrashCache()
        }
        return { purged, failed, deferred, retentionDays, ...(clockJump ? { clockJump: true } : {}) }
      }, { lockTimeoutMs: TRASH_LOCK_BUDGET_MS })
    })()
      .catch((error) => {
        // A busy lock or a crashed scan is not an error the user can act on:
        // record it and let the next sweep try again.
        const normalized = asDeleteError(error)
        logger.warn?.(`[conversation-recycle-bin] retention sweep skipped (${normalized.code})`)
        return { purged: [], failed: [{ trashId: null, code: normalized.code }], retentionDays }
      })
      .then((result) => {
        lastRetentionResult = { at: now(), purged: result.purged?.length ?? 0, failed: result.failed?.length ?? 0, deferred: result.deferred?.length ?? 0 }
        return result
      })
      .finally(() => {
        retentionSweepInFlight = null
        lastRetentionSweepAt = now()
      })
    retentionSweepInFlight = run
    return run
  }

  async function auditTail(limit) {
    const parsed = Number.parseInt(String(limit ?? '50'), 10)
    const safe = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 200) : 50
    const result = await audit.tail(safe)
    // The audit file is on disk in full; the wire copy still must not carry
    // absolute host paths. `redactDetails` shortens path-like keys and strips
    // absolute paths out of prose, leaving ids/codes/counts intact.
    return { records: redactDetails(result.records), malformed: result.malformed }
  }

  /**
   * The plugin's own transport fence: loopback-only unless `allowNonLoopback`,
   * no cross-site requests, and — when `requireSameOrigin` — an Origin whose
   * full authority (hostname AND effective port) matches the request Host, or
   * the desktop `dsh-app://app` shell origin.
   *
   * This is the FIRST gate. The `connection` fence in `handler` is
   * authoritative when present; this one keeps the route safe in a composition
   * without it and produces the localized error codes the Client knows.
   */
  function transportVerdict(req) {
    // The `dsh-app://app` shortcut is only honoured while the connection layer is
    // also in force: see `requestOriginVerdict`. This used to read the CONFIG
    // (`requireConnection !== false`), which is a statement of intent, not the
    // presence of the fence: `requireConnection: true` on a composition that has
    // no connection service still trusted one guessable header. Probe the service
    // that actually decides.
    return requestOriginVerdict(req.headers, { ...config, trustAppShell: connectionFencePresent() })
  }

  /** Read the connection service without declaring it a hard dependency. */
  function connectionService() {
    try {
      const value = typeof ctx.get === 'function' ? ctx.get('connection') : ctx.connection
      return value ?? undefined
    } catch {
      return undefined
    }
  }

  /**
   * True when a real `connection` service is mounted. Probed rather than
   * injected: a composition without it must still load.
   *
   * `requestRejection` is the 0.2.2-rc.5 contract; 0.2.3-alpha.2 removed it in
   * favour of `admit()`. `engines.dsh` admits both, so probe both.
   */
  function connectionFencePresent() {
    const connection = connectionService()
    return connection !== undefined
      && (typeof connection.requestRejection === 'function' || typeof connection.admit === 'function')
  }

  /**
   * Is this third argument an already-admitted Peer?
   *
   * `hostPeer !== undefined` used to be the whole test, which made every
   * NON-Peer value an admission: `null`, `0`, `''`, `{}` and even a rejection
   * object all skipped the connection fence. The Handler contract only says the
   * argument is "the Peer the WebServer already admitted", and a Host that means
   * "not admitted" writes `null`, so shape has to be checked rather than
   * presence. Anything that is not a plain object, or that looks like the
   * `{ rejection }` branch of `PeerAdmission`, falls back to the real fence
   * (`requestRejection` / `admit` / 503) instead of being trusted.
   *
   * An object with NEITHER `principal` nor `peer` is not an admission this
   * plugin can act on. That is the one shape test that keeps `{}` from being a
   * free pass; a Host that renames the field will fall back to `admit()`/503
   * (fail-closed) and trip the `verify-host-api` drift assertion, which is the
   * outcome to want — silence is not.
   * @param {any} hostPeer
   * @returns {any | null} the Peer, or `null` when this is not one
   */
  function admittedPeer(hostPeer) {
    if (hostPeer === null || hostPeer === undefined) return null
    if (typeof hostPeer !== 'object') return null
    if ('rejection' in hostPeer) return null
    // The Host contract is `PeerAdmission = { peer: PeerScope } | { rejection }`,
    // and `PeerScope = { principal }`. Presence of a KEY is not presence of a
    // Peer: `{ peer: { rejection: 401 } }`, `{ peer: undefined }` and
    // `{ principal: null }` all carried a key while meaning "not admitted", and
    // treating them as an admission skipped the connection fence entirely — the
    // same input the owner gate answers with a 401. Check the VALUE.
    if ('peer' in hostPeer) {
      const inner = hostPeer.peer
      if (inner === null || typeof inner !== 'object') return null
      if ('rejection' in inner) return null
      return hostPeer
    }
    if ('principal' in hostPeer) {
      const principal = hostPeer.principal
      if (principal === null || typeof principal !== 'object') return null
      return hostPeer
    }
    return null
  }

  /**
   * Ask the connection layer to admit this request.
   *
   * Returns the rejection status (401/403/…) or `undefined` when admitted. Hosts
   * through 0.2.2-rc.5 answer `requestRejection(req)`; 0.2.3-alpha.2+ removed it
   * and admit the route before invoking the handler, passing the resulting Peer
   * as the handler's third argument (calling `admit()` from this plugin's own
   * Context throws "cannot get property connection.authentication without
   * inject"). Prefer that Peer; only fall back to `admit()` for a carrier that
   * provides neither, and refuse an unreadable admission (503).
   * @param {any} connection
   * @param {import('node:http').IncomingMessage} req
   * @param {any} hostPeer
   * @returns {Promise<number | undefined>}
   */
  async function connectionRejection(connection, req, hostPeer) {
    if (admittedPeer(hostPeer) !== null) return undefined
    if (typeof connection.requestRejection === 'function') {
      return connection.requestRejection(req)
    }
    const admission = await connection.admit.call(connection, req)
    if (admission === null || typeof admission !== 'object') return 503
    if ('rejection' in admission) return admission.rejection ?? 503
    if ('peer' in admission) return undefined
    return 503
  }

  /**
   * Owner-only gate for destructive routes (`requireOwnerPeer: true`).
   *
   * `requestRejection` answers authenticated-or-not; it says nothing about
   * WHICH peer authenticated. Current Hosts can authenticate non-owner peers
   * (remote-access grants), so a deployment that exposes this route through a
   * reverse proxy (`allowedHosts`) would let such a peer delete conversations.
   *
   * The principal shape is host-version specific and could not be verified on
   * a live proxied deployment, so this gate is opt-in and fails CLOSED when it
   * is on: "I cannot tell who you are" is a refusal for a delete, not a pass.
   * With the flag off (the default) behaviour is exactly as before.
   * @returns {Promise<{ ok: true } | { ok: false, status: number, code: string, message: string }>}
   */
  /**
   * The routes the owner-only gate actually guards.
   *
   * `config.schema.json` says "destructive routes" and 0.3.25 implemented "every
   * route": an authenticated principal that was not the owner got 403 on
   * `GET /state` too, so switching the gate on turned a downgrade into a blank
   * panel with no explanation. `POST /preview` is a read that happens to use
   * POST, so it is not destructive either.
   *
   * `/archive-auto/ack` is here even though it deletes nothing: it is the ENABLE
   * SWITCH for the automatic filing path, and turning that on makes every future
   * archive disappear from the sidebar into the recycle bin. Whoever may delete
   * conversations must also be the one who may arm that, otherwise a non-owner
   * peer cannot delete anything directly but can still cause the same effect
   * indirectly.
   */
  const DESTRUCTIVE_PATHS = new Set(['/delete', '/trash/restore', '/trash/purge', '/trash/discard', '/archive-auto/ack'])

  function isDestructiveRequest(req) {
    if (String(req.method ?? 'GET').toUpperCase() !== 'POST') return false
    const pathname = new URL(req.url ?? '/', 'http://host.invalid').pathname
    const path = pathname.startsWith(ROUTE_PREFIX) ? pathname.slice(ROUTE_PREFIX.length) : pathname
    return DESTRUCTIVE_PATHS.has(path)
  }

  /**
   * Does this Host federate peers that are not the browser owner?
   *
   * On 0.2.2-rc.5 `connection.admit()` can only ever return an owner principal
   * (`dsh-client-connection/src/rpc-host.ts`), so no plugin-side check can tell a
   * second person holding the browser cookie from the owner. Where the Host says
   * it accepts remote authorities, destructive routes therefore default to
   * refused until the operator says every peer is the owner.
   */
  function remoteAuthoritiesAccepted(connection) {
    try {
      return connection?.allowsRemoteAuthorities === true
    } catch {
      return false
    }
  }

  /**
   * Owner-only gate for destructive routes (`requireOwnerPeer: true`).
   *
   * Returns `{ ok: true, principal }` or a refusal describing the status and code
   * to send. Fail-closed in every direction: an unreadable admission, a missing
   * `admit`, or a malformed principal all refuse.
   * @param {any} connection
   * @param {import('node:http').IncomingMessage} req
   * @param {any} hostPeer the Peer the WebServer already admitted, when provided
   */
  async function ownerPeerVerdict(connection, req, hostPeer) {
    let peer = admittedPeer(hostPeer)
    if (peer === null) {
      const admit = connection?.admit
      if (typeof admit !== 'function') {
        return {
          ok: false,
          status: 503,
          code: 'E_PEER_UNKNOWN',
          message: 'This Host does not report the requesting principal; owner-only mode refuses the request.',
        }
      }
      try {
        peer = await admit.call(connection, req)
      } catch (error) {
        logger.error?.('[conversation-recycle-bin] principal check failed:', error)
        return { ok: false, status: 503, code: 'E_PEER_UNKNOWN', message: 'The Host could not report the requesting principal.' }
      }
    }
    // Host contract: `admit()` resolves to `PeerAdmission = { peer: PeerScope }
    // | { rejection }` (dsh-client-connection src/rpc.ts, rpc-host.ts:129-137),
    // so the principal lives one level DOWN. Reading `admission.principal`
    // alone made this gate refuse every request — including the owner's — with
    // a 503 the moment `requireOwnerPeer` was switched on. Flattened adapters
    // are still accepted for compatibility.
    const principal = peer?.peer?.principal ?? peer?.principal ?? peer
    const kind = typeof principal?.kind === 'string' ? principal.kind : typeof principal?.type === 'string' ? principal.type : null
    if (kind === null) {
      // `admit()` can answer with a rejection instead of a scope: the session may
      // have expired between `requestRejection` and this call. Collapsing that
      // into "the Host cannot tell who you are" mislabels "not authenticated" as
      // an unverifiable identity, which is the difference between a login prompt
      // and a support ticket.
      const rejection = peer?.rejection ?? peer?.peer?.rejection
      if (rejection === 401) {
        return { ok: false, status: 401, code: 'E_UNAUTHORIZED', message: 'This request is not authenticated with the Host.' }
      }
      if (rejection === 403) {
        return { ok: false, status: 403, code: 'E_FORBIDDEN_ORIGIN', message: 'The Host refused this request at the connection layer.' }
      }
      return { ok: false, status: 503, code: 'E_PEER_UNKNOWN', message: 'The Host returned no principal kind for this request.' }
    }
    if (kind === 'owner') return { ok: true }
    return {
      ok: false,
      status: 403,
      code: 'E_FORBIDDEN_PRINCIPAL',
      message: 'Only the Host owner may delete conversations on this deployment.',
    }
  }

  /** `/state` (or the bare prefix) as a GET — the only route readable without a connection fence. */
  function isStateProbe(req) {
    if (String(req.method ?? 'GET').toUpperCase() !== 'GET') return false
    const pathname = new URL(req.url ?? '/', 'http://host.invalid').pathname
    const path = pathname.startsWith(ROUTE_PREFIX) ? pathname.slice(ROUTE_PREFIX.length) : pathname
    return path === '' || path === '/state'
  }

  /** One request → one response. Route matching stays here, not in `apply`. */
  const handleRequest = async (req, res) => {
    const method = String(req.method ?? 'GET').toUpperCase()
    const url = new URL(req.url ?? '/', 'http://host.invalid')
    const path = url.pathname.startsWith(ROUTE_PREFIX) ? url.pathname.slice(ROUTE_PREFIX.length) : url.pathname

    const origin = transportVerdict(req)
    if (!origin.ok) {
      sendJson(res, origin.error.httpStatus, toWireError(origin.error))
      return
    }

    try {
      // Every read route is gated exactly like the writes. `/state` can be
      // reached without a connection layer, and leaving `/sessions`, `/trash`
      // and `/audit` open would leak conversation titles, deleted titles and
      // audit rows on precisely the composition that has no authentication at
      // all. The header is the one thing a cross-site request cannot set
      // without a preflight, and the OPTIONS preflight is answered 405 with no
      // CORS headers.
      if (method === 'GET' && req.headers?.[REQUIRED_HEADER] !== '1') {
        throw new DeleteError('E_FORBIDDEN_ORIGIN', 'Missing the plugin request header.', {})
      }
      // Deliberate asymmetry: `enabled: false` refuses every mutation but keeps
      // the read routes available (documented in README §4.3). The setting stops
      // deletion, it is not a way to hide data that is already in the recycle
      // bin — an operator who disabled the plugin must still be able to see and
      // purge the entries left on disk. POST answers E_DISABLED below.
      if (method === 'GET' && (path === '' || path === '/state')) {
        // Header already checked above, for every read route.
        sendJson(res, 200, { ok: true, state: await state() })
        return
      }
      if (method === 'GET' && path === '/sessions') {
        sendJson(res, 200, { ok: true, sessions: await sessionsForUi() })
        return
      }
      if (method === 'GET' && path === '/trash') {
        sendJson(res, 200, { ok: true, ...(await trashList()) })
        return
      }
      if (method === 'GET' && path === '/audit') {
        sendJson(res, 200, { ok: true, ...(await auditTail(url.searchParams.get('limit'))) })
        return
      }
      // A GET that matched no route is an unknown endpoint (404), not a 405:
      // 405 is reserved for non-POST verbs on a mounted prefix.
      if (method === 'GET') {
        throw new DeleteError('E_NOT_FOUND', 'Unknown endpoint.', { path: path.slice(0, 120) })
      }
      if (method !== 'POST') {
        throw new DeleteError('E_BAD_REQUEST', 'This endpoint accepts POST requests only.', {}, { httpStatus: 405 })
      }
      const header = req.headers?.[REQUIRED_HEADER]
      if (header !== '1') {
        throw new DeleteError('E_FORBIDDEN_ORIGIN', 'Missing the plugin request header.', {})
      }
      // `/archive-auto/ack` joins `/feedback` on the never-deletes list: it only
      // records the user's answer, and with `enabled: false` disabling every
      // other POST the prompt could otherwise never be answered.
      if (!config.enabled && path !== '/feedback' && path !== '/archive-auto/ack') throw new DeleteError('E_DISABLED', 'Conversation deletion is disabled by configuration.', {})
      const body = await readJsonBody(req)

      // Feedback is available even when deletion is switched off: the two
      // switches answer different questions, and a broken mail transport
      // must not be reported as "deletion disabled".
      if (path === '/feedback') {
        const result = await feedbackService.submit(body)
        sendJson(res, 200, { ok: true, ...result })
        return
      }

      if (path === '/archive-auto/ack') {
        const result = await ackAutoArchive(body?.decision, {
          decidedBy: auditSourceFor(req),
          claimedSource: claimedSurfaceFor(req),
        })
        sendJson(res, 200, { ok: true, autoArchive: result })
        return
      }
      if (path === '/preview') {
        const sessionIds = normalizeSessionIds(body)
        const mode = normalizeMode(body, config)
        const includeMemory = normalizeBoolean(body, 'includeMemory')
        sendJson(res, 200, { ok: true, preview: await preview({ sessionIds, includeMemory, mode }) })
        return
      }
      if (path === '/delete') {
        // Upper-bound lock wait mirroring preview's planTimeoutMs: a 50-item
        // batch legitimately outlives the default 30s, so a second Host waiting
        // on the lock should not be told "busy" while the first is still
        // working. Per-session export/restore plus a bounded live drain each.
        const rawIds = Array.isArray(body?.sessionIds)
          ? body.sessionIds
          : typeof body?.sessionId === 'string'
            ? [body.sessionId]
            : []
        const batchCount = Math.max(1, rawIds.length)
        // Same computation `preview` publishes, assuming the worst case (every
        // item live) so the lock wait can never be shorter than the work.
        const lockBudget = planLockBudgetMs(batchCount, batchCount, config.liveDrainMs, planBudget)
        const result = await serialize(() => deletePlan(body, { source: auditSourceFor(req) }), {
          lockTimeoutMs: lockBudget,
          shouldAbort: () => clientGone(req, res),
        })
        // `ok` means "the plan was executed", not "every item succeeded".
        // A partial batch carries `results` + `failures`; marking the whole
        // response as an error hid those results and made the Client show
        // "The Host refused the request" while rows had already been deleted.
        sendJson(res, 200, { ok: true, partial: result.failures.length > 0, ...result })
        return
      }
      if (path === '/trash/confirm') {
        // Reads the entry first so a confirmation for an unknown trashId is
        // refused here rather than after the user typed DELETE. The comment said
        // this before the code did: `issueTrashConfirmation` only checked "non
        // empty string", so any caller could mint tokens for entries that never
        // existed and crowd the bounded map with them.
        const trashId = typeof body?.trashId === 'string' ? body.trashId : ''
        const action = body?.action === 'discard' ? 'discard' : 'purge'
        // Shape first: `isTrashId` rejects separators too, so a malformed id is a
        // 400 before any path is built.
        if (!isTrashId(trashId)) {
          throw new DeleteError('E_BAD_REQUEST', 'The recycle-bin id is malformed.', {})
        }
        // This route used to be pure memory; it now touches the disk, so it gets
        // its own window instead of the human delete budget. A stranded directory
        // has to stay reachable (discard is the only way to reclaim it), which is
        // why this is a rate limit and not a refusal.
        const confirmSlot = takeConfirmSlot()
        if (!confirmSlot.ok) {
          throw new DeleteError('E_RATE_LIMITED', `Too many confirmation requests; retry in ${Math.ceil(confirmSlot.retryAfterMs / 1000)}s.`, {
            retryAfterMs: confirmSlot.retryAfterMs,
            limit: confirmSlot.limit,
          })
        }
        // Then existence. `discard` is the cleanup path for directories whose
        // manifest cannot be read at all, so a stranded directory is a legitimate
        // target for it; a `purge` needs the readable manifest it would delete.
        // Probing the one entry directory (not the whole bin) keeps a client that
        // sends random ids from making the Host read every manifest.
        //
        // A read that THROWS is the stranded case, not a server error: a manifest
        // that is unreadable (EACCES/EBUSY from an indexer or antivirus, EISDIR
        // from a damaged copy) is exactly the directory `discard` exists for.
        // Letting the throw escape answered 500 E_INTERNAL while `/trash` was
        // offering a Discard button for the same row.
        let entry = null
        try {
          entry = await trash.read(trashId)
        } catch {
          entry = null
        }
        if (entry === null) {
          if (await trash.exists(trashId) === false) {
            throw new DeleteError('E_TRASH_NOT_FOUND', 'That recycle-bin entry does not exist.', { trashId })
          }
          if (action === 'purge') {
            throw new DeleteError('E_TRASH_CONFLICT', 'That recycle-bin entry has no readable manifest, so it can only be discarded.', { trashId })
          }
        }
        sendJson(res, 200, { ok: true, confirmation: issueTrashConfirmation(trashId, action) })
        return
      }
      if (path === '/trash/restore') {
        const result = await serialize(() => restoreEntry(body?.trashId, { source: auditSourceFor(req) }), {
          lockTimeoutMs: TRASH_LOCK_BUDGET_MS,
          shouldAbort: () => clientGone(req, res),
        })
        sendJson(res, 200, { ok: true, ...result })
        return
      }
      if (path === '/trash/purge') {
        // Permanent, irreversible: single-use token AND the shared delete budget.
        const validated = validateTrashConfirmation(body?.confirmToken, body?.trashId, 'purge')
        const reservation = limiter.take(1)
        if (!reservation.ok) {
          throw new DeleteError('E_RATE_LIMITED', `Too many deletions; retry in ${Math.ceil(reservation.retryAfterMs / 1000)}s.`, {
            retryAfterMs: reservation.retryAfterMs,
            limit: reservation.limit,
          })
        }
        const result = await serialize(() => purgeEntry(body?.trashId, body?.confirmPhrase, { source: auditSourceFor(req) }), {
          lockTimeoutMs: TRASH_LOCK_BUDGET_MS,
          shouldAbort: () => clientGone(req, res),
        })
        markTrashConfirmationUsed(validated)
        sendJson(res, 200, { ok: true, ...result })
        return
      }
      if (path === '/trash/discard') {
        const validated = validateTrashConfirmation(body?.confirmToken, body?.trashId, 'discard')
        const reservation = limiter.take(1)
        if (!reservation.ok) {
          throw new DeleteError('E_RATE_LIMITED', `Too many deletions; retry in ${Math.ceil(reservation.retryAfterMs / 1000)}s.`, {
            retryAfterMs: reservation.retryAfterMs,
            limit: reservation.limit,
          })
        }
        const result = await serialize(() => discardEntry(body?.trashId, body?.confirmPhrase, body?.force === true, { source: auditSourceFor(req) }), {
          lockTimeoutMs: TRASH_LOCK_BUDGET_MS,
          shouldAbort: () => clientGone(req, res),
        })
        markTrashConfirmationUsed(validated)
        sendJson(res, 200, { ok: true, ...result })
        return
      }
      throw new DeleteError('E_NOT_FOUND', 'Unknown endpoint.', { path: path.slice(0, 120) })
    } catch (error) {
      const normalized = asDeleteError(error)
      logger.error?.(`[conversation-recycle-bin] ${method} ${path}: ${normalized.code} ${normalized.message}`)
      sendJson(res, normalized.httpStatus, toWireError(normalized))
    }
  }

  /**
   * Route entry point.
   *
   * The plugin mounts a `webServer` prefix directly, so it does NOT pass
   * through `/api` and therefore bypasses DSH's `connection` layer by default.
   * That layer is not cosmetic: `connection.admit()` applies the Host/Origin
   * fence and the browser-session admission, and the desktop update task
   * control listens on `connection/request` to refuse new requests (503) and
   * drain in-flight ones while an app update installs. Without participating,
   * an update or a quit could kill a Host in the middle of a deletion
   * transaction.
   *
   * The service is probed, not injected. With `requireConnection` (the default)
   * a composition that has no `connection` service refuses every mutation
   * instead of silently degrading to the loopback/origin fence alone — that
   * fence cannot tell one local process from another, so "no connection layer"
   * means "any process on this machine can delete". Operators who deliberately
   * run such a composition set `requireConnection: false`.
   */
  const handler = (req, res, hostPeer) => {
    void (async () => {
      const connection = connectionService()
      const hasConnectionFence = connectionFencePresent()
      if (!hasConnectionFence && config.requireConnection !== false) {
        // `/state` stays readable: it carries no conversation data (limits,
        // adapters, switches) and it is how the panel explains why everything
        // else is refused. Every other route — including the session list and
        // the trash — stays 401, because the remaining fence cannot tell one
        // local process from another.
        if (isStateProbe(req)) {
          // Readable without the connection fence, so it must not ALSO be
          // readable without the plugin's private header: otherwise any local
          // process can enumerate the deletion limits, the memory adapters and
          // the auto-archive switch. The Client sends this header on every
          // request, so nothing legitimate loses access.
          if (req.headers?.[REQUIRED_HEADER] !== '1') {
            sendJson(res, 403, toWireError(new DeleteError('E_FORBIDDEN_ORIGIN', 'Missing the plugin request header.', {})))
            return
          }
          const origin = transportVerdict(req)
          if (!origin.ok) {
            sendJson(res, origin.error.httpStatus, toWireError(origin.error))
            return
          }
          sendJson(res, 200, { ok: true, state: await state() })
          return
        }
        logger.error?.('[conversation-recycle-bin] no connection service; refusing request because requireConnection is enabled')
        sendJson(res, 401, toWireError(new DeleteError('E_UNAUTHORIZED', 'This Host has no connection layer to authenticate the request; set requireConnection: false to allow it.', {})))
        return
      }
      if (hasConnectionFence) {
        let rejection
        try {
          rejection = await connectionRejection(connection, req, hostPeer)
        } catch (error) {
          // Fail closed. A connection layer that throws cannot be read as
          // "no opinion": letting the request through here would turn any
          // auth-layer fault into an unauthenticated delete.
          logger.error?.('[conversation-recycle-bin] connection check failed:', error)
          sendJson(res, 503, toWireError(new DeleteError('E_INTERNAL', 'The Host could not verify this request.', {})))
          return
        }
        // The documented contract is `401`, `403`, or undefined for "allowed".
        // Anything else (including a future `503`-style value) is a refusal:
        // only an explicit absence of a verdict lets the request through.
        if (rejection !== undefined && rejection !== null) {
          if (rejection === 401) {
            sendJson(res, 401, toWireError(new DeleteError('E_UNAUTHORIZED', 'This request is not authenticated with the Host.', {})))
            return
          }
          if (rejection === 403) {
            sendJson(res, 403, toWireError(new DeleteError('E_FORBIDDEN_ORIGIN', 'The Host refused this request at the connection layer.', {})))
            return
          }
          sendJson(res, 503, toWireError(new DeleteError('E_INTERNAL', 'The Host could not verify this request.', { verdict: rejection })))
          return
        }
        // The connection layer only answers "authenticated or not". Current
        // Hosts also authenticate non-owner peers (remote-access grants), enough
        // for a proxy exposing this route through `allowedHosts` to let such a
        // peer delete conversations. Opt-in, and fail-closed when on.
        if (config.requireOwnerPeer === true && isDestructiveRequest(req)) {
          // Claiming owner-only isolation on a Host that federates remote
          // authorities would be a promise this Host cannot keep: `admit()` only
          // ever produces an owner principal. Refuse, or make the operator say so.
          if (remoteAuthoritiesAccepted(connection) && config.trustProxiedDeployment !== true) {
            logger.warn?.('[conversation-recycle-bin] destructive route refused: this Host accepts remote authorities and trustProxiedDeployment is false')
            sendJson(res, 403, toWireError(new DeleteError(
              'E_FORBIDDEN_PRINCIPAL',
              'This Host accepts remote authorities, so an owner-only gate cannot be enforced here. Set trustProxiedDeployment: true only if every authenticated peer is the owner.',
              {},
            )))
            return
          }
          const principal = await ownerPeerVerdict(connection, req, hostPeer)
          if (!principal.ok) {
            logger.warn?.(`[conversation-recycle-bin] owner-only mode refused ${principal.code}`)
            sendJson(res, principal.status, toWireError(new DeleteError(principal.code, principal.message, {})))
            return
          }
        }
      }
      const run = () => handleRequest(req, res)
      if (typeof ctx.waterfall === 'function') {
        // Listeners (e.g. the desktop update lock) run outermost-first and may
        // veto by never calling `next()`; when none is registered the built-in
        // `run` executes directly.
        await ctx.waterfall('connection/request', req, res, run)
      } else {
        await run()
      }
    })().catch((error) => {
      logger.error?.('[conversation-recycle-bin] route failure:', error)
      sendJson(res, 500, toWireError(asDeleteError(error)))
    })
  }

  return {
    handler,
    routePrefix: ROUTE_PREFIX,
    /**
     * Run one retention sweep. Called by the Host timer in `index.js` and by
     * `/trash` (throttled); exposed so the entry point does not need to know
     * how the sweep selects its candidates.
     */
    sweepExpiredTrash,
    /**
     * Archive lifecycle entry points, wired by `lib/index.js` to the Host's
     * `workspace/session-archived` / `workspace/session-unarchiving` events.
     * BOTH MUST BE CALLED SYNCHRONOUSLY from inside a Host event: they schedule
     * or cancel, they never await. See `host/archive-hook.js`.
     */
    autoTrashOnArchive,
    cancelAutoArchive,
    /** The switch as the panel renders it (also embedded in `GET /state`). */
    autoArchiveStatus,
    handler_services: { gateway, memoryService, trash, audit, limiter, feedbackService, autoArchiveStore },
    // exported for tests
    __test: { preview, deletePlan, restoreEntry, purgeEntry, discardEntry, state, sessionsForUi, trashList, auditTail, sweepExpiredTrash, issueConfirmation, validateConfirmation, markConfirmationUsed, expectedPhrase, effectiveBatchLimit, feedbackService, autoArchiveStatus, ackAutoArchive, runAutoArchive, autoTrashOnArchive, cancelAutoArchive, isSelfMutating: (sessionId) => selfMutating.has(sessionId), issueTrashConfirmation, trashConfirmationCount: () => trashConfirmations.size, trashConfirmationHas: (token) => trashConfirmations.has(token), trashConfirmationMax: TRASH_CONFIRMATION_MAX },
  }
}
