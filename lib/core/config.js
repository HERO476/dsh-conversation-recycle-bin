/**
 * Host configuration: defaults, normalization and validation.
 *
 * This package intentionally has no dependency on a schema runtime, so the row
 * config is validated here instead of through an exported `Config` schema. The
 * product of this function is the ONLY config object the rest of the plugin
 * reads, which makes defaults, coercion and warnings one testable unit.
 * `config.schema.json` documents the same contract for human editors.
 */

/** Built-in defaults, also the `cordis.patch.yml` defaults layer. Deep-frozen. */
export const DEFAULTS = deepFreeze({
  enabled: true,
  requireSameOrigin: true,
  // Refuse every request when the Host has no `connection` service. The
  // loopback/origin fence below cannot distinguish two local processes, so
  // without a connection layer any process on this machine could delete a
  // conversation. Set false only for a composition that genuinely has no
  // connection service and is trusted end to end.
  requireConnection: true,
  allowNonLoopback: false,
  // Only the Host owner may run DESTRUCTIVE routes (`/delete`, `/trash/*`).
  // Opt-in because the peer principal shape is host-version specific; when on,
  // "cannot tell" refuses. Read routes stay readable — see the `isDestructiveRequest`
  // note in `host/api.js` for why 0.3.25's all-routes version was a downgrade bug.
  requireOwnerPeer: false,
  // `connection.allowsRemoteAuthorities` means this Host federates peers that are
  // NOT the browser owner. On 0.2.2-rc.5 `admit()` can only ever produce an owner
  // principal, so `requireOwnerPeer` cannot separate those peers from the owner:
  // a second person holding the browser cookie IS the owner as far as this plugin
  // can tell. Rather than advertise isolation the Host cannot provide, a
  // deployment that accepts remote authorities must say so here before
  // destructive routes are reachable through a proxy.
  trustProxiedDeployment: false,
  // Exact authorities a prefix-stripping reverse proxy may present in `Host`
  // (`app.example`, `app.example:8443`, `[::1]:8443`). Empty = loopback only.
  // This exists so an operator behind a proxy does not have to switch
  // `allowNonLoopback` on for every hostname the machine can be reached by.
  allowedHosts: [],
  allowOrphanSessions: false,
  allowSubagentSessions: false,
  // Hard deletion of a live session first stops it (cancel turn + archive
  // `stopActivity`) and waits up to liveDrainMs for the turn to settle. Set
  // `stopLiveSessions: false` to refuse live sessions outright instead.
  stopLiveSessions: true,
  liveDrainMs: 2_000,
  // Hard deletion is a move of the session log. A second DSH Host (desktop and
  // `dsh web` share one DSH_HOME) keeps its own live-session table, so a log
  // can be written by a process this plugin cannot see. Before moving, the
  // newest log mtime is re-checked after this grace window; a log that keeps
  // growing is refused instead of being moved under the writer.
  foreignWriterGraceMs: 1_500,
  protectedSessionIds: [],
  allowedWorkspaceRoots: [],
  defaultMode: 'soft',
  // Days a committed entry may stay in the recycle bin before the Host purges
  // it on its own (see `core/retention.js`). 0 disables the sweep: entries then
  // stay until the user purges or discards them.
  trashRetentionDays: 30,
  maxBatchSessions: 50,
  maxDeletesPerMinute: 20,
  confirmTokenTtlMs: 120_000,
  auditRetentionLines: 5_000,
  auditMaxBytes: 5 * 1024 * 1024,
  memory: {
    enabled: true,
    adapters: ['lingshu', 'generic-json', 'none'],
    lingshu: { rootDir: null },
    generic: { indexFile: null, rootDir: null, sessionField: 'session', nodesPointer: '/nodes' },
    deleteMode: 'trash',
  },
  ui: {
    showRowAction: true,
    showHeaderAction: true,
    batchDoubleConfirm: true,
  },
  // Archive → recycle bin. `enabled` is BOTH the operator veto and the
  // pre-selected answer in the one-time prompt: an archived conversation is a
  // low-risk, reversible action, but turning it into a 30-day countdown is not,
  // so the effective behaviour is `enabled && the user answered "on"`
  // (`<dataDir>/auto-archive.json`). "On by default" therefore means the prompt
  // starts on "on", not that a countdown begins before anyone was asked.
  // `askOnUpgrade` can be turned off by an operator who deploys for others.
  //
  // `retentionMode` decides what happens to an entry that ARCHIVING created once
  // `trashRetentionDays` passes:
  //   - `hold` (default): never swept. Archiving is a reversible "tuck it away"
  //     action, and the host's own contract is "hide it, keep the log", so a
  //     janitor that purged these would turn tidying up into data loss. They leave
  //     the bin only when the user purges them by hand.
  //   - `purge`: swept like a user deletion. This is the original 0.3.24 promise
  //     ("archived → recycle bin → gone after N days") and it is opt-in because it
  //     is irreversible; the UI then shows a real countdown again.
  // Memory is never touched in either mode.
  autoArchive: {
    enabled: true,
    askOnUpgrade: true,
    retentionMode: 'hold',
  },
  // Email feedback channel. `to` is the maintainer inbox this plugin ships
  // with — a public bug-report address, exactly like a link in a README, so a
  // fresh install has somewhere to send feedback. It is stored as
  // `b64:<base64>` so a published tarball does not expose a greppable address
  // (obfuscation, not encryption: the decoder ships with the package) and is
  // decoded in host/feedback.js. `DSH_CRB_FEEDBACK_TO` / `DSH_CRB_FEEDBACK_FROM`
  // still win over it, and `from` is usually left empty so the SMTP connection
  // URL's username is reused. Credentials are environment-only by design.
  feedback: {
    enabled: true,
    to: 'b64:MzQzMzI3NjU3N0BxcS5jb20=',
    from: '',
    transport: 'auto',
    rateLimitPerHour: 5,
    // The visitor's own address always travels in `Reply-To`. Setting this to
    // true also puts it into `From`, which only works on relays that allow an
    // arbitrary sender; QQ/163/Gmail reject it because `From` must equal the
    // authenticated account.
    visitorAsFrom: false,
  },
})

const MODES = new Set(['soft', 'hard'])
const ADAPTER_IDS = new Set(['lingshu', 'generic-json', 'none'])
const MEMORY_DELETE_MODES = new Set(['trash', 'keep'])
const FEEDBACK_TRANSPORTS = new Set(['auto', 'smtp', 'http', 'off'])
/** `hold` = never sweep archive-filed entries; `purge` = sweep them like a delete. */
const AUTO_RETENTION_MODES = new Set(['hold', 'purge'])

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clampInt(raw, fallback, min, max, field, warnings) {
  if (raw === undefined) return fallback
  const number = typeof raw === 'number' ? raw : Number.NaN
  if (!Number.isFinite(number)) {
    warnings.push(`${field}: expected a number, using ${fallback}`)
    return fallback
  }
  const rounded = Math.round(number)
  // A fractional value is a config mistake with a silent consequence: 0.4 days
  // rounds to 0, and 0 is the documented "keep forever" spelling. Report the
  // rounding instead of accepting a value that means something else.
  if (rounded !== number) {
    warnings.push(`${field}: ${number} is not an integer, rounded to ${rounded}`)
  }
  if (rounded < min || rounded > max) {
    warnings.push(`${field}: ${rounded} outside [${min}, ${max}], clamped`)
    return Math.min(max, Math.max(min, rounded))
  }
  return rounded
}

function readBool(raw, fallback, field, warnings, { failClosed = false } = {}) {
  if (raw === undefined) return fallback
  if (typeof raw === 'boolean') return raw
  // A row config does not always come from a YAML boolean: an env-var, a JSON
  // override or a hand-edited `"false"` used to fail the type check and fall
  // back to the DEFAULT. For `enabled` (default true) that meant a user who
  // tried to switch the plugin off got it switched on, so the two canonical
  // spellings are parsed here; anything else falls back (fail-closed for the
  // master switch, where an unusable value must not read as "on").
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'true') return true
    if (normalized === 'false') return false
  }
  warnings.push(`${field}: expected a boolean, using ${failClosed ? 'false' : fallback}`)
  return failClosed ? false : fallback
}

function readString(raw, fallback, field, warnings) {
  // `null` is the documented "unset" spelling for nullable fields
  // (`memory.lingshu.rootDir`, `memory.generic.indexFile`), so it must not be
  // reported as a type error on every activation.
  if (raw === undefined || raw === null) return fallback
  if (typeof raw === 'string') return raw.trim()
  warnings.push(`${field}: expected a string, using ${fallback}`)
  return fallback
}

function readEnum(raw, fallback, allowed, field, warnings) {
  if (raw === undefined) return fallback
  if (typeof raw === 'string' && allowed.has(raw)) return raw
  warnings.push(`${field}: expected ${[...allowed].join('|')}, using ${fallback}`)
  return fallback
}

function readStringArray(raw, fallback, field, warnings) {
  if (raw === undefined) return [...fallback]
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string')) {
    warnings.push(`${field}: expected an array of strings, using the default`)
    return [...fallback]
  }
  return raw.map((item) => item.trim()).filter((item) => item !== '')
}

/** `host`, `host:port` or `[v6]:port` — the only shapes a `Host` header may take. */
const HOST_AUTHORITY_PATTERN = /^(?:\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::\d{1,5})?$/i
const MAX_ALLOWED_HOSTS = 32

/**
 * Normalize the reverse-proxy authority allowlist.
 *
 * Entries are compared case-insensitively as complete authorities. A bare host
 * (`app.example`) matches any port, an entry with a port (`app.example:8443`)
 * matches only that port. Anything that is not a bare authority — a scheme, a
 * path, userinfo, a wildcard — is dropped with a warning: this list is a
 * security boundary, so a typo must not silently widen it.
 */
function readHostList(raw, field, warnings) {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    warnings.push(`${field}: expected an array of authorities, using the default`)
    return []
  }
  const out = []
  for (const item of raw) {
    if (typeof item !== 'string') {
      warnings.push(`${field}: dropped a non-string entry`)
      continue
    }
    const value = item.trim().toLowerCase().replace(/\.$/, '')
    if (value === '') continue
    if (!HOST_AUTHORITY_PATTERN.test(value)) {
      warnings.push(`${field}: dropped "${item}", expected host or host:port without a scheme or path`)
      continue
    }
    if (!out.includes(value)) out.push(value)
  }
  if (out.length > MAX_ALLOWED_HOSTS) {
    warnings.push(`${field}: only the first ${MAX_ALLOWED_HOSTS} entries are used`)
  }
  return out.slice(0, MAX_ALLOWED_HOSTS)
}

/**
 * Normalize one raw row config into the exact object the plugin reads.
 *
 * Never throws: a malformed row must not prevent the plugin fiber from
 * activating (an unavailable delete UI is better than a broken profile), so
 * every invalid value falls back to its default and is reported in `warnings`.
 * Security-relevant booleans are strict: a non-boolean value keeps the SAFE
 * default (e.g. `stopLiveSessions` stays true, so hard deletion still stops a
 * live session before touching its files).
 *
 * @param {unknown} raw row config from `cordis.patch.yml`
 * @returns {{ value: typeof DEFAULTS, warnings: string[], unknownKeys: string[] }}
 */
export function normalizeConfig(raw) {
  const warnings = []
  const unknownKeys = []
  const source = isPlainObject(raw) ? raw : {}
  if (raw !== undefined && !isPlainObject(raw)) {
    warnings.push('config: expected an object, using defaults')
  }

  const known = new Set(Object.keys(DEFAULTS))
  for (const key of Object.keys(source)) {
    if (!known.has(key)) unknownKeys.push(key)
  }
  if (unknownKeys.length > 0) {
    warnings.push(`config: unknown keys ignored: ${unknownKeys.join(', ')}`)
  }

  const memoryRaw = isPlainObject(source.memory) ? source.memory : {}
  const lingshuRaw = isPlainObject(memoryRaw.lingshu) ? memoryRaw.lingshu : {}
  const genericRaw = isPlainObject(memoryRaw.generic) ? memoryRaw.generic : {}
  const uiRaw = isPlainObject(source.ui) ? source.ui : {}
  const feedbackRaw = isPlainObject(source.feedback) ? source.feedback : {}
  const autoArchiveRaw = isPlainObject(source.autoArchive) ? source.autoArchive : {}

  const defaultMode = MODES.has(source.defaultMode) ? source.defaultMode : DEFAULTS.defaultMode
  if (source.defaultMode !== undefined && !MODES.has(source.defaultMode)) {
    warnings.push(`defaultMode: expected soft|hard, using ${DEFAULTS.defaultMode}`)
  }

  let adapters
  if (memoryRaw.adapters === undefined) {
    adapters = [...DEFAULTS.memory.adapters]
  } else if (!Array.isArray(memoryRaw.adapters)) {
    // A string here used to fall back to the default silently, so a typo such
    // as `adapters: "lingshu"` left the operator believing only that adapter
    // was in play.
    warnings.push('memory.adapters: expected an array of adapter ids, using the default')
    adapters = [...DEFAULTS.memory.adapters]
  } else {
    adapters = memoryRaw.adapters.filter((id) => ADAPTER_IDS.has(id))
    if (adapters.length !== memoryRaw.adapters.length) {
      warnings.push('memory.adapters: unsupported adapter ids were dropped')
    }
  }
  if (adapters.length === 0) {
    warnings.push('memory.adapters: no usable adapter, using none')
    adapters.push('none')
  }

  const deleteMode = MEMORY_DELETE_MODES.has(memoryRaw.deleteMode)
    ? memoryRaw.deleteMode
    : DEFAULTS.memory.deleteMode
  if (memoryRaw.deleteMode !== undefined && !MEMORY_DELETE_MODES.has(memoryRaw.deleteMode)) {
    warnings.push(`memory.deleteMode: expected trash|keep, using ${DEFAULTS.memory.deleteMode}`)
  }

  const value = {
    enabled: readBool(source.enabled, DEFAULTS.enabled, 'enabled', warnings, { failClosed: true }),
    requireSameOrigin: readBool(source.requireSameOrigin, DEFAULTS.requireSameOrigin, 'requireSameOrigin', warnings),
    requireConnection: readBool(source.requireConnection, DEFAULTS.requireConnection, 'requireConnection', warnings),
    allowNonLoopback: readBool(source.allowNonLoopback, DEFAULTS.allowNonLoopback, 'allowNonLoopback', warnings),
    requireOwnerPeer: readBool(source.requireOwnerPeer, DEFAULTS.requireOwnerPeer, 'requireOwnerPeer', warnings),
    trustProxiedDeployment: readBool(source.trustProxiedDeployment, DEFAULTS.trustProxiedDeployment, 'trustProxiedDeployment', warnings),
    allowedHosts: readHostList(source.allowedHosts, 'allowedHosts', warnings),
    allowOrphanSessions: readBool(source.allowOrphanSessions, DEFAULTS.allowOrphanSessions, 'allowOrphanSessions', warnings),
    allowSubagentSessions: readBool(source.allowSubagentSessions, DEFAULTS.allowSubagentSessions, 'allowSubagentSessions', warnings),
    stopLiveSessions: readBool(source.stopLiveSessions, DEFAULTS.stopLiveSessions, 'stopLiveSessions', warnings),
    liveDrainMs: clampInt(source.liveDrainMs, DEFAULTS.liveDrainMs, 0, 10_000, 'liveDrainMs', warnings),
    foreignWriterGraceMs: clampInt(source.foreignWriterGraceMs, DEFAULTS.foreignWriterGraceMs, 0, 10_000, 'foreignWriterGraceMs', warnings),
    protectedSessionIds: readStringArray(source.protectedSessionIds, DEFAULTS.protectedSessionIds, 'protectedSessionIds', warnings),
    allowedWorkspaceRoots: readStringArray(source.allowedWorkspaceRoots, DEFAULTS.allowedWorkspaceRoots, 'allowedWorkspaceRoots', warnings),
    defaultMode,
    trashRetentionDays: clampInt(source.trashRetentionDays, DEFAULTS.trashRetentionDays, 0, 3650, 'trashRetentionDays', warnings),
    maxBatchSessions: clampInt(source.maxBatchSessions, DEFAULTS.maxBatchSessions, 1, 1000, 'maxBatchSessions', warnings),
    maxDeletesPerMinute: clampInt(source.maxDeletesPerMinute, DEFAULTS.maxDeletesPerMinute, 1, 1000, 'maxDeletesPerMinute', warnings),
    confirmTokenTtlMs: clampInt(source.confirmTokenTtlMs, DEFAULTS.confirmTokenTtlMs, 5_000, 3_600_000, 'confirmTokenTtlMs', warnings),
    auditRetentionLines: clampInt(source.auditRetentionLines, DEFAULTS.auditRetentionLines, 100, 1_000_000, 'auditRetentionLines', warnings),
    auditMaxBytes: clampInt(source.auditMaxBytes, DEFAULTS.auditMaxBytes, 65_536, 1 << 30, 'auditMaxBytes', warnings),
    memory: {
      enabled: readBool(memoryRaw.enabled, DEFAULTS.memory.enabled, 'memory.enabled', warnings),
      adapters,
      lingshu: {
        rootDir: readString(lingshuRaw.rootDir, DEFAULTS.memory.lingshu.rootDir, 'memory.lingshu.rootDir', warnings) || null,
      },
      generic: {
        indexFile: readString(genericRaw.indexFile, DEFAULTS.memory.generic.indexFile, 'memory.generic.indexFile', warnings) || null,
        rootDir: readString(genericRaw.rootDir, DEFAULTS.memory.generic.rootDir, 'memory.generic.rootDir', warnings) || null,
        sessionField: readString(genericRaw.sessionField, DEFAULTS.memory.generic.sessionField, 'memory.generic.sessionField', warnings) || 'session',
        nodesPointer: readString(genericRaw.nodesPointer, DEFAULTS.memory.generic.nodesPointer, 'memory.generic.nodesPointer', warnings) || '/nodes',
      },
      deleteMode,
    },
    ui: {
      showRowAction: readBool(uiRaw.showRowAction, DEFAULTS.ui.showRowAction, 'ui.showRowAction', warnings),
      showHeaderAction: readBool(uiRaw.showHeaderAction, DEFAULTS.ui.showHeaderAction, 'ui.showHeaderAction', warnings),
      batchDoubleConfirm: readBool(uiRaw.batchDoubleConfirm, DEFAULTS.ui.batchDoubleConfirm, 'ui.batchDoubleConfirm', warnings),
    },
    feedback: {
      enabled: readBool(feedbackRaw.enabled, DEFAULTS.feedback.enabled, 'feedback.enabled', warnings),
      to: readString(feedbackRaw.to, DEFAULTS.feedback.to, 'feedback.to', warnings),
      from: readString(feedbackRaw.from, DEFAULTS.feedback.from, 'feedback.from', warnings),
      transport: readEnum(feedbackRaw.transport, DEFAULTS.feedback.transport, FEEDBACK_TRANSPORTS, 'feedback.transport', warnings),
      // A tight floor is deliberate: the route is reachable by any page the
      // Host serves, and every message is an outbound mail from the operator's
      // account. One message a minute is plenty for a human.
      rateLimitPerHour: clampInt(feedbackRaw.rateLimitPerHour, DEFAULTS.feedback.rateLimitPerHour, 1, 100, 'feedback.rateLimitPerHour', warnings),
      visitorAsFrom: readBool(feedbackRaw.visitorAsFrom, DEFAULTS.feedback.visitorAsFrom, 'feedback.visitorAsFrom', warnings),
    },
    autoArchive: {
      // Fail closed: a value nobody can read must not leave an irreversible
      // 30-day countdown armed.
      enabled: readBool(autoArchiveRaw.enabled, DEFAULTS.autoArchive.enabled, 'autoArchive.enabled', warnings, { failClosed: true }),
      askOnUpgrade: readBool(autoArchiveRaw.askOnUpgrade, DEFAULTS.autoArchive.askOnUpgrade, 'autoArchive.askOnUpgrade', warnings, { failClosed: true }),
      // An unusable value falls back to `hold`, the side that cannot destroy data.
      retentionMode: readEnum(autoArchiveRaw.retentionMode, DEFAULTS.autoArchive.retentionMode, AUTO_RETENTION_MODES, 'autoArchive.retentionMode', warnings),
    },
  }

  // `purge` turns "archive" into a delayed permanent delete, and the automatic
  // path carries NO principal: `runAutoArchive` runs from a lifecycle event, not
  // from a request. On a deployment that gates deletes on `requireOwnerPeer`, a
  // non-owner peer could archive a conversation and have the sweep erase it after
  // `trashRetentionDays` — the exact outcome the owner gate exists to prevent.
  // The two switches must not combine into a delete nobody authorized, so
  // owner-only mode forces the reversible branch and says so.
  if (value.requireOwnerPeer === true && value.autoArchive.retentionMode === 'purge') {
    value.autoArchive.retentionMode = 'hold'
    warnings.push('autoArchive.retentionMode: purge is incompatible with requireOwnerPeer, using hold')
  }

  return { value, warnings, unknownKeys }
}

/**
 * Resolve a JSON pointer (`/nodes`, `/a/b`) against a parsed JSON document.
 * Returns `undefined` for a missing path; used by the generic memory adapter.
 */
export function resolveJsonPointer(document, pointer) {
  if (typeof pointer !== 'string' || pointer === '' || pointer === '/') return document
  if (!pointer.startsWith('/')) return undefined
  let cursor = document
  for (const rawSegment of pointer.slice(1).split('/')) {
    const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~')
    if (cursor === null || typeof cursor !== 'object') return undefined
    cursor = cursor[segment]
  }
  return cursor
}
