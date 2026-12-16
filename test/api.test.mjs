import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { cp, mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { normalizeConfig } from '../lib/core/config.js'
import { createFileLock } from '../lib/core/file-lock.js'
import { createDeleteApi, QUEUE_GRACE_MS, ROUTE_PREFIX, TRASH_LOCK_BUDGET_MS, requestOriginVerdict } from '../lib/host/api.js'
import { createSessionLogOps } from '../lib/host/catalog.js'
import { createSessionGateway } from '../lib/host/gateway.js'
import { createLifecycleOps } from '../lib/host/lifecycle.js'
import { projectKey, readSessionLogCwd, resolveDataPaths } from '../lib/host/paths.js'
import { callRoute, makeHttpPair, makeTempHome, makeWorkspaceRegistry, pathExists, seedSession } from './helpers.mjs'

const S1 = 'session-aaaaaaaa-1111'
const S2 = 'session-bbbbbbbb-2222'
const S3 = 'session-dddddddd-4444'
const ORPHAN = 'session-cccccccc-3333'
const HEADERS = {
  'x-conversation-recycle-bin': '1',
  origin: 'http://127.0.0.1:14968',
  'content-type': 'application/json',
  'sec-fetch-site': 'same-origin',
}

async function seedMemory(home, counts) {
  const root = join(home.root, '.dsh-memory', 'data', 'mdcg')
  await mkdir(join(root, 'contextual'), { recursive: true })
  const nodes = {}
  let serial = 0
  for (const [sessionId, count] of Object.entries(counts)) {
    for (let index = 0; index < count; index += 1) {
      serial += 1
      const id = `mem_${serial}`
      nodes[id] = { session: sessionId, path: `contextual/${id}.md`, protected: null }
      await writeFile(join(root, 'contextual', `${id}.md`), `# ${sessionId} memory ${index}\n`, 'utf8')
    }
  }
  await writeFile(join(root, '_index.json'), JSON.stringify({ schema: 2, nodes }), 'utf8')
  return root
}

async function makeFixture({
  configOverrides = {},
  sessionIds = [S1, S2, ORPHAN],
  memoryCounts = { [S1]: 2, [S2]: 1 },
  liveSessionIds = [],
  ctxExtra = {},
  mutationLock = null,
  connection = null,
  clock = null,
  planBudget = null,
  // Mirrors what `lib/index.js` passes: true only when the Host actually
  // publishes the archive events. The default stays false so every existing
  // test keeps exercising the degraded path.
  archiveHookAvailable = false,
} = {}) {
  const home = await makeTempHome()
  const workspaceRegistry = makeWorkspaceRegistry([
    { id: 'ws-1', path: 'D:\\Work', title: 'Work', sessionIds: [S1] },
    { id: 'ws-2', path: 'D:\\Other', title: 'Other', sessionIds: [S2, S3] },
  ])
  const seeded = new Map()
  const items = []
  const cancelledIds = new Set()
  for (const sessionId of sessionIds) {
    const meta = {
      [S1]: { cwd: 'D:\\Work', title: 'Alpha chat', eventCount: 12 },
      [S2]: { cwd: 'D:\\Other', title: 'Beta chat', eventCount: 8 },
      [S3]: { cwd: 'D:\\Other', title: 'Gamma chat', eventCount: 5 },
      [ORPHAN]: { cwd: 'D:\\Unregistered', title: 'Orphan chat', eventCount: 3 },
    }[sessionId]
    seeded.set(sessionId, await seedSession(home, {
      sessionId,
      cwd: meta.cwd,
      title: meta.title,
      eventCount: meta.eventCount,
    }))
    // A session with a live agent is running; the two used to be unrelated
    // signals, and policy gated on "exists" instead of "busy". `running` is a
    // getter because the fixture has to model both "a turn started between
    // preview and confirm" (liveSessionIds grows) and "cancel stopped it".
    const row = { sessionId, updatedAt: Date.now(), blank: false, cwd: meta.cwd }
    Object.defineProperty(row, 'running', {
      enumerable: true,
      get: () => liveSessionIds.includes(sessionId) && !cancelledIds.has(sessionId),
    })
    items.push(row)
  }
  const memoryRoot = await seedMemory(home, memoryCounts)
  const services = {
    workspaceRegistry,
    sessionPersistence: {
      async stat(sessionId) {
        const record = seeded.get(sessionId)
        if (record === undefined) {
          const error = new Error('not found')
          error.code = 'not-found'
          throw error
        }
        // 0.2.1 (rc.2/rc.3) shape: `stat()` reports header/revision/sizeBytes and
        // carries NO `eventCount`. The fixture mirrors that, so a regression that
        // reads `snapshot.eventCount` fails here instead of only on a real Host.
        return { header: record.header, revision: 'rev-1', sizeBytes: record.sizeBytes }
      },
    },
    // The live agent registry is the uncached signal: `controller.list()` is
    // cached for a few seconds, so a turn that starts between preview and
    // confirm would otherwise read as stopped and the delete would fail deep in
    // quiesce instead of being refused with E_POLICY_LIVE.
    agents: {
      get: (sessionId) => (liveSessionIds.includes(sessionId) && !cancelledIds.has(sessionId)
        ? { status: 'running' }
        : undefined),
    },
    sessionController: {
      list: async () => ({ items }),
      // Quiesce waits for the session to report "not running"; the fixture has
      // to actually stop it, or every live delete would hang until the drain
      // window expires and then fail.
      async cancel({ sessionId } = {}) {
        if (typeof sessionId === 'string') cancelledIds.add(sessionId)
      },
    },
    // A live entry exposes `seq`, which the session store defines as the log
    // length (the exact event count).
    sessions: {
      get: (sessionId) => (liveSessionIds.includes(sessionId)
        ? { id: sessionId, seq: seeded.get(sessionId)?.eventCount ?? 0 }
        : undefined),
    },
    // The `connection` service is probed, not injected: a fixture without it
    // keeps the route behind its own fence, exactly like a Host composition
    // that does not publish the service.
    ...(connection === null ? {} : { connection }),
  }
  const normalized = normalizeConfig({
    // Every fixture below deliberately omits the `connection` service, so it
    // has to opt out of the (default-on) requirement. The refusal path itself
    // is covered by `connection: a Host without a connection service refuses
    // by default`.
    requireConnection: connection !== null,
    // The foreign-writer grace window is a fixed sleep inside every hard
    // delete, so paying the production 1.5 s in ~10 unrelated tests bought
    // nothing but wall time. The two tests that actually exercise the window
    // build `createSessionLogOps` directly with their own value (and a stub
    // `delay`), so they are unaffected by this default.
    foreignWriterGraceMs: 0,
    ...configOverrides,
  })
  const config = normalized.value
  const paths = resolveDataPaths(home.root)
  const logs = []
  // Everything the plugin logged, including the automatic path's skip reasons: a
  // silent "nothing happened" is the hardest failure to diagnose from outside.
  const logLines = []
  const api = createDeleteApi({
    ctx: { get: (name) => services[name], ...ctxExtra },
    config,
    paths,
    configWarnings: normalized.warnings,
    ...(clock === null ? {} : { now: clock }),
    logger: {
      error: (...args) => logs.push(args.join(' ')),
      warn: (...args) => logLines.push(`WARN ${args.join(' ')}`),
      info: (...args) => logLines.push(`INFO ${args.join(' ')}`),
    },
    mutationLock,
    ...(planBudget === null ? {} : { planBudget }),
    archiveHookAvailable,
  })
  return { home, api, config, paths, services, workspaceRegistry, seeded, memoryRoot, logs, logLines, items }
}

function call(api, path, { method = 'POST', body = null, headers = {}, abortBody = false, peer = undefined } = {}) {
  return callRoute(api.handler, {
    method,
    path: `${ROUTE_PREFIX}${path}`,
    headers: { ...HEADERS, ...headers },
    body,
    abortBody,
    peer,
  })
}

/**
 * A single-use token for one permanent trash action.
 *
 * `/trash/purge` and `/trash/discard` require one now, bound to (trashId, action)
 * and counted against the delete budget: a constant word DELETE made emptying
 * the bin a stream of cheap, unthrottled requests. Tests ask for it here so each
 * one stays about the action instead of the ceremony.
 */
async function trashToken(api, trashId, action) {
  const result = await call(api, '/trash/confirm', { body: { trashId, action } })
  assert.equal(result.status, 200, `trash confirmation failed: ${result.raw}`)
  const token = result.body?.confirmation?.token
  assert.equal(typeof token, 'string')
  return token
}

test('preview: counts messages + associated memory and issues a single-use token', async () => {
  const fixture = await makeFixture()
  try {
    const result = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: true, mode: 'soft' } })
    assert.equal(result.status, 200)
    assert.equal(result.body.ok, true)
    const preview = result.body.preview
    // Stored, non-live session: the Host exposes no cheap exact count, so the
    // field is an honest `null` (the Client renders "—") instead of a number
    // the Host never provided.
    assert.equal(preview.sessions[0].events, null)
    assert.equal(preview.sessions[0].policy.ok, true)
    assert.equal(preview.memory.total, 2)
    assert.equal(preview.memory.adapters.find((adapter) => adapter.id === 'lingshu').available, true)
    assert.equal(preview.confirmation.phrase, '')
    assert.equal(typeof preview.confirmation.token, 'string')
  } finally {
    await fixture.home.cleanup()
  }
})

test('preview: a live session reports its exact event count from the session seq', async () => {
  const fixture = await makeFixture({ sessionIds: [S1, S2], liveSessionIds: [S1] })
  try {
    const result = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: true, mode: 'soft' } })
    assert.equal(result.status, 200)
    assert.equal(result.body.preview.sessions[0].events, 12)
    assert.equal(result.body.preview.sessions[0].live, true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('lifecycle: a composition without sessionController still archives instead of throwing a cordis error', async () => {
  const archives = []
  const registry = {
    archiveSession: async (sessionId, options) => { archives.push([sessionId, options]) },
    unarchiveSession: async () => {},
  }
  const ctx = { get: (name) => (name === 'workspaceRegistry' ? registry : undefined) }
  // cordis' Proxy trap throws on a property read for a service this composition
  // never provided; the old `?? ctx.sessionController` fallback re-raised it.
  Object.defineProperty(ctx, 'sessionController', {
    get() { throw new Error('cannot get property "sessionController" without inject') },
  })
  const ops = createLifecycleOps({ ctx, gateway: { isRunning: () => false }, config: { liveDrainMs: 0 } })
  const undo = await ops.quiesce({ id: S1, live: true, running: true, archived: false })
  assert.equal(typeof undo, 'function')
  assert.deepEqual(archives, [[S1, { stopActivity: true }]])
})

test('gateway: the running probe reads the agent status', async () => {
  const home = await makeTempHome()
  try {
    const agents = { get: (sessionId) => (sessionId === S1 ? { status: 'running' } : sessionId === S2 ? { status: 'idle' } : undefined) }
    const sessions = { get: (sessionId) => (sessionId === S1 ? { id: sessionId, seq: 9 } : undefined) }
    const gateway = createSessionGateway({
      ctx: { get: (name) => ({ agents, sessions })[name] },
      paths: resolveDataPaths(home.root),
    })
    assert.equal(gateway.isRunning(S1), true)
    assert.equal(gateway.isRunning(S2), false)
    // No agent entry at all means "not running" — the same answer the Host's own
    // list rows give when `agents.get(id)` is undefined.
    assert.equal(gateway.isRunning(S3), false)
    const inspected = await gateway.inspect(S1)
    assert.equal(inspected.events, 9)
  } finally {
    await home.cleanup()
  }
})

test('soft delete: archives the conversation, trashes its memory and keeps the log on disk', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: true, mode: 'soft' } })
    const token = preview.body.preview.confirmation.token
    const result = await call(fixture.api, '/delete', { body: { sessionIds: [S1], includeMemory: true, mode: 'soft', confirmToken: token } })
    assert.equal(result.status, 200)
    assert.equal(result.body.ok, true)
    assert.equal(result.body.results[0].memory, 2)
    assert.equal(fixture.workspaceRegistry.globalState.archived.has(S1), true)

    const index = JSON.parse(await readFile(join(fixture.memoryRoot, '_index.json'), 'utf8'))
    assert.equal(Object.values(index.nodes).some((node) => node.session === S1), false)

    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 1)
    assert.equal(trash.body.entries[0].mode, 'soft')
    assert.equal(trash.body.entries[0].memory, 2)

    const seededDir = fixture.seeded.get(S1).dir
    assert.equal(await pathExists(join(seededDir, 'session.jsonl.zstd')), true)

    const audit = await call(fixture.api, '/audit?limit=10', { method: 'GET' })
    assert.equal(audit.body.records.at(-1).action, 'delete')
    assert.equal(audit.body.records.at(-1).includeMemory, true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('restore: unarchives the conversation and puts its memory back', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: true, mode: 'soft' } })
    await call(fixture.api, '/delete', { body: { sessionIds: [S1], includeMemory: true, mode: 'soft', confirmToken: preview.body.preview.confirmation.token } })
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    const restore = await call(fixture.api, '/trash/restore', { body: { trashId: trash.body.entries[0].trashId } })
    assert.equal(restore.status, 200)
    assert.equal(fixture.workspaceRegistry.globalState.archived.has(S1), false)
    const index = JSON.parse(await readFile(join(fixture.memoryRoot, '_index.json'), 'utf8'))
    assert.equal(Object.values(index.nodes).filter((node) => node.session === S1).length, 2)
    const emptyTrash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(emptyTrash.body.entries.length, 0)
  } finally {
    await fixture.home.cleanup()
  }
})

test('hard delete: no typed confirmation, moves the log into the recycle bin, and restore re-attaches it', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'hard' } })
    assert.equal(preview.body.preview.confirmation.phrase, '')
    const token = preview.body.preview.confirmation.token

    const result = await call(fixture.api, '/delete', { body: { sessionIds: [S2], includeMemory: false, mode: 'hard', confirmToken: token } })
    assert.equal(result.status, 200)
    assert.equal(result.body.ok, true)
    assert.equal(await pathExists(fixture.seeded.get(S2).dir), false)
    assert.equal(fixture.workspaceRegistry.get('ws-2').sessionIds.includes(S2), false)

    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries[0].hasSessionLog, true)
    const restore = await call(fixture.api, '/trash/restore', { body: { trashId: trash.body.entries[0].trashId } })
    assert.equal(restore.status, 200)
    assert.equal(await pathExists(join(fixture.seeded.get(S2).dir, 'session.jsonl.zstd')), true)
    assert.equal(fixture.workspaceRegistry.get('ws-2').sessionIds.includes(S2), true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('hard delete: a live session is stopped and removed instead of being refused', async () => {
  const fixture = await makeFixture({ liveSessionIds: [S1] })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'hard' } })
    assert.equal(preview.body.preview.sessions[0].live, true)
    assert.equal(preview.body.preview.blocked.length, 0)
    assert.equal(preview.body.preview.sessions[0].policy.ok, true)
    assert.match(preview.body.preview.sessions[0].policy.warnings[0], /live agent/)
    const token = preview.body.preview.confirmation.token
    assert.equal(preview.body.preview.confirmation.phrase, '')

    const result = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'hard', confirmToken: token },
    })
    assert.equal(result.status, 200)
    assert.equal(result.body.ok, true)
    assert.equal(await pathExists(fixture.seeded.get(S1).dir), false)
    assert.equal(fixture.workspaceRegistry.get('ws-1').sessionIds.includes(S1), false)
    // A live Agent keeps an archive tombstone so a pending wake cannot
    // recreate the moved log; restoring the trash entry clears it.
    assert.equal(fixture.workspaceRegistry.globalState.archived.has(S1), true)

    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries[0].mode, 'hard')
    const restore = await call(fixture.api, '/trash/restore', { body: { trashId: trash.body.entries[0].trashId } })
    assert.equal(restore.status, 200)
    assert.equal(fixture.workspaceRegistry.globalState.archived.has(S1), false)
    assert.equal(await pathExists(join(fixture.seeded.get(S1).dir, 'session.jsonl.zstd')), true)

    const audit = await call(fixture.api, '/audit?limit=10', { method: 'GET' })
    assert.ok(audit.body.records.some((record) => record.action === 'delete' && record.result === 'success'))
  } finally {
    await fixture.home.cleanup()
  }
})

test('hard delete: a live session refused when stopLiveSessions is disabled', async () => {
  const fixture = await makeFixture({ liveSessionIds: [S1], configOverrides: { stopLiveSessions: false } })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'hard' } })
    assert.equal(preview.body.preview.blocked[0].policy.code, 'E_POLICY_LIVE')
    assert.equal(preview.body.preview.confirmation, null)
  } finally {
    await fixture.home.cleanup()
  }
})

test('authorization: an orphan conversation is refused with a readable policy error', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [ORPHAN], includeMemory: false, mode: 'soft' } })
    assert.equal(preview.status, 200)
    assert.equal(preview.body.preview.blocked[0].policy.code, 'E_POLICY_ORPHAN')
    assert.equal(preview.body.preview.confirmation, null)

    // A token minted for S1 must not authorize ORPHAN (plan binding).
    const s1Preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    const swapped = await call(fixture.api, '/delete', {
      body: { sessionIds: [ORPHAN], includeMemory: false, mode: 'soft', confirmToken: s1Preview.body.preview.confirmation.token },
    })
    assert.equal(swapped.status, 409)
    assert.equal(swapped.body.error.code, 'E_CONFIRM_INVALID')
  } finally {
    await fixture.home.cleanup()
  }
})

test('authorization: a configured protected session is refused', async () => {
  const fixture = await makeFixture({ configOverrides: { protectedSessionIds: [S1] } })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    assert.equal(preview.body.preview.blocked[0].policy.code, 'E_POLICY_PROTECTED')
  } finally {
    await fixture.home.cleanup()
  }
})

test('rollback: a missing log fails the delete and restores the memory it had already moved', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: true, mode: 'hard' } })
    assert.equal(preview.body.preview.memory.total, 1)
    const token = preview.body.preview.confirmation.token
    // Simulate an external loss of the log between preview and confirmation.
    await rm(fixture.seeded.get(S2).dir, { recursive: true, force: true })

    const result = await call(fixture.api, '/delete', {
      body: { sessionIds: [S2], includeMemory: true, mode: 'hard', confirmToken: token },
    })
    assert.equal(result.status, 500)
    assert.equal(result.body.ok, false)
    assert.equal(result.body.error.code, 'E_TRANSACTION_FAILED')
    assert.equal(result.body.error.details.failedStep, 'messages')
    assert.equal(result.body.error.details.rolledBack, true)

    // Memory is back in the live store and the catalog was never mutated.
    const index = JSON.parse(await readFile(join(fixture.memoryRoot, '_index.json'), 'utf8'))
    assert.equal(Object.values(index.nodes).filter((node) => node.session === S2).length, 1)
    assert.equal(fixture.workspaceRegistry.get('ws-2').sessionIds.includes(S2), true)

    const audit = await call(fixture.api, '/audit?limit=10', { method: 'GET' })
    const failed = audit.body.records.find((record) => record.action === 'delete' && record.result === 'rolled-back')
    assert.ok(failed !== undefined)
    assert.equal(failed.rollback.ok, true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('batch: double confirmation with the batch size, then per-session results', async () => {
  const fixture = await makeFixture({ configOverrides: { maxDeletesPerMinute: 10 } })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1, S2], includeMemory: false, mode: 'soft' } })
    assert.equal(preview.body.preview.confirmation.phrase, '2')
    const token = preview.body.preview.confirmation.token

    const wrong = await call(fixture.api, '/delete', { body: { sessionIds: [S1, S2], includeMemory: false, mode: 'soft', confirmToken: token, confirmPhrase: '1' } })
    assert.equal(wrong.status, 400)
    assert.equal(wrong.body.error.code, 'E_CONFIRM_PHRASE')

    const ok = await call(fixture.api, '/delete', { body: { sessionIds: [S1, S2], includeMemory: false, mode: 'soft', confirmToken: token, confirmPhrase: '2' } })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.ok, true)
    assert.equal(ok.body.results.length, 2)
    assert.equal(fixture.workspaceRegistry.globalState.archived.size, 2)
  } finally {
    await fixture.home.cleanup()
  }
})

test('batch: permanent deletion is one click, with no batch-size phrase', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1, S2], includeMemory: false, mode: 'hard' } })
    assert.equal(preview.body.preview.confirmation.phrase, '')
    const result = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1, S2], includeMemory: false, mode: 'hard', confirmToken: preview.body.preview.confirmation.token },
    })
    assert.equal(result.status, 200)
    assert.equal(result.body.ok, true)
    assert.equal(result.body.results.length, 2)
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 2)
  } finally {
    await fixture.home.cleanup()
  }
})

test('rate limit: the per-minute budget is enforced across requests', async () => {
  const fixture = await makeFixture({ configOverrides: { maxDeletesPerMinute: 1 } })
  try {
    // Both plans are minted while the budget is still available.
    const first = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    const second = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'soft' } })
    const firstDelete = await call(fixture.api, '/delete', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: first.body.preview.confirmation.token } })
    assert.equal(firstDelete.status, 200)

    const secondDelete = await call(fixture.api, '/delete', { body: { sessionIds: [S2], includeMemory: false, mode: 'soft', confirmToken: second.body.preview.confirmation.token } })
    assert.equal(secondDelete.status, 429)
    assert.equal(secondDelete.body.error.code, 'E_RATE_LIMITED')
    assert.ok(secondDelete.body.error.details.retryAfterMs > 0)

    // With no budget left, preview refuses before the user fills a dialog.
    const blockedPreview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'soft' } })
    assert.equal(blockedPreview.status, 429)
    assert.equal(blockedPreview.body.error.code, 'E_RATE_LIMITED')
  } finally {
    await fixture.home.cleanup()
  }
})

test('security: the private header and same-origin check are enforced', async () => {
  const fixture = await makeFixture()
  try {
    const noHeader = await call(fixture.api, '/preview', { body: { sessionIds: [S1] }, headers: { 'x-conversation-recycle-bin': '' } })
    assert.equal(noHeader.status, 403)
    assert.equal(noHeader.body.error.code, 'E_FORBIDDEN_ORIGIN')

    const crossSite = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' },
    })
    assert.equal(crossSite.status, 403)

    const foreignOrigin = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { origin: 'http://evil.example' },
    })
    assert.equal(foreignOrigin.status, 403)
    assert.equal(foreignOrigin.body.error.code, 'E_FORBIDDEN_ORIGIN')
  } finally {
    await fixture.home.cleanup()
  }
})

test('confirmation: a token cannot be replayed', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    const body = { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: preview.body.preview.confirmation.token }
    assert.equal((await call(fixture.api, '/delete', { body })).status, 200)
    const replay = await call(fixture.api, '/delete', { body })
    assert.equal(replay.status, 409)
    assert.equal(replay.body.error.code, 'E_CONFIRM_INVALID')
  } finally {
    await fixture.home.cleanup()
  }
})

test('preview: batch size limit is enforced', async () => {
  const fixture = await makeFixture({ configOverrides: { maxBatchSessions: 1 } })
  try {
    const result = await call(fixture.api, '/preview', { body: { sessionIds: [S1, S2], includeMemory: false, mode: 'soft' } })
    assert.equal(result.status, 400)
    assert.equal(result.body.error.code, 'E_BATCH_TOO_LARGE')
  } finally {
    await fixture.home.cleanup()
  }
})

test('state: reports memory adapter availability and the current rate budget', async () => {
  const fixture = await makeFixture()
  try {
    const state = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(state.status, 200)
    assert.equal(state.body.state.memory.adapters.find((adapter) => adapter.id === 'lingshu').available, true)
    assert.equal(state.body.state.limits.rate.limit, fixture.config.maxDeletesPerMinute)
    assert.equal(typeof state.body.state.version, 'string')
    assert.equal(state.body.state.limits.effectiveBatch, Math.min(fixture.config.maxBatchSessions, fixture.config.maxDeletesPerMinute))
    // The response must not hand the browser absolute filesystem paths.
    assert.equal('storage' in state.body.state, false)
  } finally {
    await fixture.home.cleanup()
  }
})

test('batch: a partial failure is a result with results and failures, not a refusal', async () => {
  const fixture = await makeFixture({ configOverrides: { maxDeletesPerMinute: 10 } })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1, S2], includeMemory: false, mode: 'hard' } })
    const token = preview.body.preview.confirmation.token
    // Only the second item fails at its catalog step.
    fixture.workspaceRegistry.get('ws-2').detachSession = async () => { throw new Error('writer busy') }
    const result = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1, S2], includeMemory: false, mode: 'hard', confirmToken: token },
    })
    assert.equal(result.status, 200)
    assert.equal(result.body.ok, true)
    assert.equal(result.body.partial, true)
    assert.equal(result.body.error, undefined)
    assert.equal(result.body.results.length, 1)
    assert.equal(result.body.results[0].sessionId, S1)
    assert.equal(result.body.failures.length, 1)
    assert.equal(result.body.failures[0].sessionId, S2)
    // The failed item was rolled back: its log is still on disk.
    assert.equal(await pathExists(join(fixture.seeded.get(S2).dir, 'session.jsonl.zstd')), true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('authorization: the refusal keeps the real policy code', async () => {
  const live = []
  const fixture = await makeFixture({ configOverrides: { stopLiveSessions: false }, liveSessionIds: live })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'hard' } })
    const token = preview.body.preview.confirmation.token
    // The conversation is opened in a live agent between preview and confirm.
    live.push(S1)
    const result = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'hard', confirmToken: token },
    })
    assert.equal(result.status, 409)
    assert.equal(result.body.error.code, 'E_POLICY_LIVE')
    assert.equal(result.body.error.details.refusals[0].code, 'E_POLICY_LIVE')
  } finally {
    await fixture.home.cleanup()
  }
})

test('batch: the effective limit is capped by the remaining minute budget', async () => {
  const fixture = await makeFixture({ configOverrides: { maxBatchSessions: 10, maxDeletesPerMinute: 2 } })
  try {
    const result = await call(fixture.api, '/preview', { body: { sessionIds: [S1, S2, ORPHAN], includeMemory: false, mode: 'soft' } })
    assert.equal(result.status, 400)
    assert.equal(result.body.error.code, 'E_BATCH_TOO_LARGE')
    assert.equal(result.body.error.details.limit, 2)
    assert.equal(result.body.error.details.maxBatchSessions, 10)
  } finally {
    await fixture.home.cleanup()
  }
})

test('trash: an entry that never committed is listed and can be discarded', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'hard' } })
    const token = preview.body.preview.confirmation.token
    await rm(fixture.seeded.get(S2).dir, { recursive: true, force: true })
    const failed = await call(fixture.api, '/delete', { body: { sessionIds: [S2], includeMemory: false, mode: 'hard', confirmToken: token } })
    assert.equal(failed.status, 500)

    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 0)
    assert.equal(trash.body.incomplete.length, 1)
    assert.equal(trash.body.incomplete[0].status, 'failed')
    // The failed entry has no payload anywhere: restoring it would be refused,
    // so the advertised capability must say so (previously it was `true`).
    assert.equal(trash.body.incomplete[0].capabilities.canRestore, false)
    assert.equal(trash.body.incomplete[0].capabilities.canDiscard, true)
    const trashId = trash.body.incomplete[0].trashId

    const wrongPhrase = await call(fixture.api, '/trash/discard', { body: { trashId, confirmToken: await trashToken(fixture.api, trashId, 'discard'), confirmPhrase: 'no' } })
    assert.equal(wrongPhrase.status, 400)
    assert.equal(wrongPhrase.body.error.code, 'E_CONFIRM_PHRASE')

    const discarded = await call(fixture.api, '/trash/discard', { body: { trashId, confirmToken: await trashToken(fixture.api, trashId, 'discard'), confirmPhrase: 'DELETE' } })
    assert.equal(discarded.status, 200)
    assert.equal(await pathExists(join(fixture.paths.trashDir, trashId)), false)
    const after = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(after.body.incomplete.length, 0)

    const audit = await call(fixture.api, '/audit?limit=10', { method: 'GET' })
    assert.ok(audit.body.records.some((record) => record.action === 'discard'))
  } finally {
    await fixture.home.cleanup()
  }
})

test('trash: a failed delete that had moved memory is cleanable once the put-back succeeded', async () => {
  const fixture = await makeFixture()
  try {
    // Only the catalog step fails; the memory stage already moved its nodes and
    // the rollback puts them back, so the entry holds nothing anymore.
    fixture.workspaceRegistry.archiveSession = async () => { throw new Error('catalog exploded') }
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: true, mode: 'soft' } })
    const failed = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: true, mode: 'soft', confirmToken: preview.body.preview.confirmation.token },
    })
    assert.equal(failed.status, 500)
    assert.equal(failed.body.error.details.rolledBack, true)

    const index = JSON.parse(await readFile(join(fixture.memoryRoot, '_index.json'), 'utf8'))
    assert.equal(Object.values(index.nodes).filter((node) => node.session === S1).length, 2)

    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 0)
    assert.equal(trash.body.incomplete.length, 1)
    const trashId = trash.body.incomplete[0].trashId
    // The consumed bundle must not be left behind: a leftover `bundle.json`
    // used to make the entry look like it still held memory payload, so
    // discard refused it forever while restore/purge refused its status.
    assert.equal(await pathExists(join(fixture.paths.trashDir, trashId, 'memory', 'lingshu', 'bundle.json')), false)

    const discarded = await call(fixture.api, '/trash/discard', { body: { trashId, confirmToken: await trashToken(fixture.api, trashId, 'discard'), confirmPhrase: 'DELETE' } })
    assert.equal(discarded.status, 200)
    assert.equal(await pathExists(join(fixture.paths.trashDir, trashId)), false)
  } finally {
    await fixture.home.cleanup()
  }
})

test('hard delete: a catalog step refused halfway puts the archive flag back', async () => {
  const fixture = await makeFixture()
  try {
    // The conversation was archived before the delete; `unarchiveSession` runs
    // first and the detach is then refused, so the rollback must re-archive it
    // instead of leaving a "failed" deletion with a visibly unarchived row.
    await writeFile(
      join(fixture.home.root, 'storages', 'workspace.json'),
      JSON.stringify({ global: { archivedSessionIds: [S1], pinnedSessionIds: [] } }),
      'utf8',
    )
    await markArchived(fixture, S1)
    fixture.workspaceRegistry.get('ws-1').detachSession = async () => { throw new Error('writer busy') }

    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'hard' } })
    assert.equal(preview.body.preview.sessions[0].archived, true)
    const failed = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'hard', confirmToken: preview.body.preview.confirmation.token },
    })
    assert.equal(failed.status, 500)
    assert.equal(failed.body.error.details.failedStep, 'session')
    assert.equal(fixture.workspaceRegistry.globalState.archived.has(S1), true)
    assert.equal(fixture.workspaceRegistry.get('ws-1').sessionIds.includes(S1), true)
    assert.equal(await pathExists(join(fixture.seeded.get(S1).dir, 'session.jsonl.zstd')), true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('lifecycle: a session that will not stop is un-archived when the delete rolls back', async () => {
  const registry = makeWorkspaceRegistry([{ id: 'ws-1', path: 'D:\\Work', sessionIds: [] }])
  const controller = { async cancel() {} }
  const lifecycle = createLifecycleOps({
    ctx: { get: (name) => (name === 'workspaceRegistry' ? registry : controller) },
    // The turn never settles, so the bounded drain expires.
    gateway: { invalidate() {}, async inspect() { return { id: S1, running: true, archived: false } } },
    config: normalizeConfig({ liveDrainMs: 0 }).value,
  })
  await assert.rejects(
    () => lifecycle.quiesce({ id: S1, live: true, running: true, archived: false }),
    (error) => error.code === 'E_POLICY_LIVE',
  )
  // The archive this stage performed must not survive the rolled back delete.
  assert.equal(registry.globalState.archived.has(S1), false)
  assert.ok(registry.events.some((event) => event[0] === 'archive' && event[1] === S1))
  assert.ok(registry.events.some((event) => event[0] === 'unarchive' && event[1] === S1))
})

test('hard delete: a log being written by another instance is not moved', async () => {
  const home = await makeTempHome()
  try {
    const seeded = await seedSession(home, { sessionId: S1, cwd: 'D:\\Work' })
    const logFile = join(seeded.dir, 'session.jsonl.zstd')
    const before = await stat(logFile)
    // The grace window must be LONGER than the gap between seeding and the move.
    // `assertNoForeignWriter` returns early on `age >= grace` WITHOUT looking at
    // the second write, so a 120 ms window made this test a race: it passed
    // locally and failed on the slowest CI runner (node 24 on windows-latest),
    // where the freshly seeded log was already older than 120 ms — the recheck
    // was skipped, the move succeeded, and the rejection never happened. The
    // injected `delay` is instantaneous, so a large window costs nothing.
    const warnings = []
    const ops = createSessionLogOps({
      gateway: { findSessionDir: async () => seeded.dir },
      paths: resolveDataPaths(home.root),
      config: normalizeConfig({ foreignWriterGraceMs: 5_000 }).value,
      // Simulate the second Host writing during the grace window. The mtime is
      // pinned back to the pre-write value on purpose: on filesystems with a
      // coarse timestamp tick (FAT, some network mounts, virtiofs) the write and
      // the seed can share one mtime, and the detector must still see the size
      // change. Without this, the test flipped on those filesystems only.
      delay: async () => {
        await writeFile(logFile, Buffer.alloc(32, 3))
        await utimes(logFile, before.atime, before.mtime)
      },
      logger: { warn: (message) => warnings.push(String(message)) },
    })
    await assert.rejects(
      () => ops.moveToTrash({ id: S1, live: false }, join(home.root, 'entry')),
      (error) => error.code === 'E_POLICY_FOREIGN_WRITER',
    )
    assert.equal(await pathExists(seeded.dir), true)
    // Positive proof that the recheck ran instead of short-circuiting on age:
    // without this, a future window that is too small fails only on a slow
    // runner and looks like a product bug.
    assert.ok(
      warnings.some((line) => line.includes('waiting')),
      `the grace-window recheck never ran, so nothing proved the writer was seen: ${warnings.join(' | ')}`,
    )
  } finally {
    await home.cleanup()
  }
})

test('hard delete: an idle log is moved after the grace window', async () => {
  const home = await makeTempHome()
  try {
    const seeded = await seedSession(home, { sessionId: S1, cwd: 'D:\\Work' })
    const ops = createSessionLogOps({
      gateway: { findSessionDir: async () => seeded.dir },
      paths: resolveDataPaths(home.root),
      config: normalizeConfig({ foreignWriterGraceMs: 40 }).value,
      delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      logger: { warn() {} },
    })
    const moved = await ops.moveToTrash({ id: S1, live: false }, join(home.root, 'entry'))
    assert.equal(await pathExists(moved.to), true)
    assert.equal(await pathExists(seeded.dir), false)
  } finally {
    await home.cleanup()
  }
})

test('security: the full origin authority is compared, not just the hostname', async () => {
  const fixture = await makeFixture()
  try {
    // A second loopback process serving http://127.0.0.1:9999 used to pass a
    // hostname-only comparison and could drive deletions against this Host.
    const foreignPort = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { origin: 'http://127.0.0.1:9999' },
    })
    assert.equal(foreignPort.status, 403)
    assert.equal(foreignPort.body.error.code, 'E_FORBIDDEN_ORIGIN')

    // A missing port is normalized against the Origin's own scheme: the Host
    // header carries no scheme, so `https://host` and `Host: host:443` agree.
    const httpsDefault = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { origin: 'https://127.0.0.1', host: '127.0.0.1:443' },
    })
    assert.equal(httpsDefault.status, 200)

    const httpDefault = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { origin: 'http://127.0.0.1', host: '127.0.0.1:80' },
    })
    assert.equal(httpDefault.status, 200)

    // ...but an https Origin on the plaintext port is still a different origin.
    const schemeMismatch = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { origin: 'https://127.0.0.1', host: '127.0.0.1:14968' },
    })
    assert.equal(schemeMismatch.status, 403)

    // A Host header WITHOUT a port defaults to the Origin's scheme port; it
    // must not match an arbitrary foreign port (that used to pass any port).
    const noPortForeign = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { origin: 'http://127.0.0.1:9999', host: '127.0.0.1' },
    })
    assert.equal(noPortForeign.status, 403)
    assert.equal(noPortForeign.body.error.code, 'E_FORBIDDEN_ORIGIN')

    const noPortDefault = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { origin: 'http://127.0.0.1', host: '127.0.0.1' },
    })
    assert.equal(noPortDefault.status, 200)

    // The desktop shell origin is trusted as same-origin ONLY while the
    // connection layer is also in force (the default). `dsh-app://app` is a
    // string any local process can send, so in the degraded
    // `requireConnection: false` composition — where the origin fence is the only
    // one left — honouring it would be a one-header bypass. This fixture has no
    // connection service, so it must refuse.
    const appShellUntrusted = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { origin: 'dsh-app://app' },
    })
    assert.equal(appShellUntrusted.status, 403)
    assert.equal(appShellUntrusted.body.error.code, 'E_FORBIDDEN_ORIGIN')

    const appShellImpostor = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { origin: 'dsh-app://evil' },
    })
    assert.equal(appShellImpostor.status, 403)
    assert.equal(appShellImpostor.body.error.code, 'E_FORBIDDEN_ORIGIN')
  } finally {
    await fixture.home.cleanup()
  }
})

test('security: the desktop shell origin is trusted only with the connection fence present', async () => {
  // The real desktop composition: a connection service exists, so `dsh-app://app`
  // is defence-in-depth on top of it and stays trusted (the shell's forwarder
  // normally strips Origin anyway, so this path must keep working when it does
  // not).
  const connection = { requestRejection: () => undefined }
  const fixture = await makeFixture({ connection })
  try {
    const appShell = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { origin: 'dsh-app://app' },
    })
    assert.equal(appShell.status, 200)
  } finally {
    await fixture.home.cleanup()
  }
})

test('security: allowedHosts admits exactly the configured proxy authorities', async () => {
  // A prefix-stripping reverse proxy presents its own hostname in `Host`; the
  // only alternative used to be allowNonLoopback, which admits every hostname
  // the machine is reachable by. The allowlist must be exact: a lookalike
  // suffix or an unlisted port stays refused.
  const blockedFixture = await makeFixture()
  try {
    const blocked = await call(blockedFixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { host: 'app.example', origin: 'https://app.example' },
    })
    assert.equal(blocked.status, 403)
    assert.equal(blocked.body.error.code, 'E_FORBIDDEN_HOST')
    assert.deepEqual(blocked.body.error.details.allowedHosts, [])
  } finally {
    await blockedFixture.home.cleanup()
  }

  const bareHost = await makeFixture({ configOverrides: { allowedHosts: ['APP.Example.'] } })
  try {
    const httpDefault = await call(bareHost.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { host: 'app.example', origin: 'https://app.example' },
    })
    assert.equal(httpDefault.status, 200)

    // A bare entry admits any port, but the Origin still has to agree with it.
    const withPort = await call(bareHost.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { host: 'app.example:8443', origin: 'https://app.example:8443' },
    })
    assert.equal(withPort.status, 200)

    const lookalike = await call(bareHost.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { host: 'app.example.evil', origin: 'https://app.example.evil' },
    })
    assert.equal(lookalike.status, 403)
    assert.equal(lookalike.body.error.code, 'E_FORBIDDEN_HOST')
  } finally {
    await bareHost.home.cleanup()
  }

  const pinnedPort = await makeFixture({ configOverrides: { allowedHosts: ['app.example:8443'] } })
  try {
    const match = await call(pinnedPort.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { host: 'app.example:8443', origin: 'https://app.example:8443' },
    })
    assert.equal(match.status, 200)

    const otherPort = await call(pinnedPort.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: { host: 'app.example:9443', origin: 'https://app.example:9443' },
    })
    assert.equal(otherPort.status, 403)
    assert.equal(otherPort.body.error.code, 'E_FORBIDDEN_HOST')
  } finally {
    await pinnedPort.home.cleanup()
  }
})

test('connection: requestRejection short-circuits 401 and 403 before the route runs', async () => {
  for (const [rejection, status, code] of [[401, 401, 'E_UNAUTHORIZED'], [403, 403, 'E_FORBIDDEN_ORIGIN']]) {
    const fixture = await makeFixture({ connection: { requestRejection: () => rejection } })
    try {
      const result = await call(fixture.api, '/state', { method: 'GET' })
      assert.equal(result.status, status)
      assert.equal(result.body.error.code, code)
      // The route itself never ran: no session work happened behind a refusal.
      assert.equal(fixture.logs.length, 0)
    } finally {
      await fixture.home.cleanup()
    }
  }
})

test('connection: an admit-only Host (0.2.3-alpha) admits requests instead of 401', async () => {
  // 0.2.3-alpha.2 removed `requestRejection`; `admit()` returns
  // `{ peer } | { rejection }`. Probing only the removed method made every
  // route except `/state` answer 401 "no connection layer" on a Host that has
  // one and already authenticated the request.
  const fixture = await makeFixture({
    connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) },
  })
  try {
    const state = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(state.status, 200)
    const sessions = await call(fixture.api, '/sessions', { method: 'GET' })
    assert.equal(sessions.status, 200)
  } finally {
    await fixture.home.cleanup()
  }
})

test('connection: an admit-only Host maps rejection statuses and fails closed on unusable admissions', async () => {
  for (const [admission, status, code] of [
    [{ rejection: 401 }, 401, 'E_UNAUTHORIZED'],
    [{ rejection: 403 }, 403, 'E_FORBIDDEN_ORIGIN'],
    [{ rejection: 503 }, 503, 'E_INTERNAL'],
    [{}, 503, 'E_INTERNAL'],
    [null, 503, 'E_INTERNAL'],
  ]) {
    const fixture = await makeFixture({ connection: { admit: () => admission } })
    try {
      const result = await call(fixture.api, '/state', { method: 'GET' })
      assert.equal(result.status, status)
      assert.equal(result.body.error.code, code)
    } finally {
      await fixture.home.cleanup()
    }
  }
})

test('connection: the Peer the Host already admitted is used without calling admit()', async () => {
  // 0.2.3-alpha.2+ admits the route before the handler and passes the Peer as
  // the third argument. Calling `admit()` again from the plugin's own Context
  // throws "cannot get property connection.authentication without inject", so
  // the Peer must win.
  let admitCalls = 0
  const fixture = await makeFixture({
    connection: {
      admit() {
        admitCalls += 1
        throw new Error('admit() must not be called when the Host passed a Peer')
      },
    },
  })
  try {
    const sessions = await call(fixture.api, '/sessions', {
      method: 'GET',
      peer: { principal: { kind: 'owner' } },
    })
    assert.equal(sessions.status, 200)
    assert.equal(admitCalls, 0)
  } finally {
    await fixture.home.cleanup()
  }
})

test('connection: a third argument that is not a Peer is not an admission', async () => {
  // `hostPeer !== undefined` made every non-Peer value count as "the Host already
  // admitted this", so null / 0 / '' / false / {} / a rejection object skipped the
  // fence entirely and reached the route. Requiring a KEY was not enough either:
  // `{ peer: { rejection: 401 } }`, `{ peer: undefined }` and `{ principal: null }`
  // all carry a key while meaning "not admitted", and the owner gate answers the
  // same inputs with 401 — two gates on one handler must not disagree.
  const connection = { requestRejection: () => 401 }
  for (const peer of [
    null, 0, '', false, {}, { rejection: 401 },
    { peer: undefined }, { peer: null }, { peer: { rejection: 401 } }, { peer: 401 },
    { principal: null }, { principal: 401 },
  ]) {
    const fixture = await makeFixture({ connection })
    try {
      const result = await call(fixture.api, '/sessions', { method: 'GET', peer })
      assert.equal(result.status, 401, `expected 401 for peer=${JSON.stringify(peer)}`)
      assert.equal(result.body.error.code, 'E_UNAUTHORIZED')
    } finally {
      await fixture.home.cleanup()
    }
  }
})

test('connection: an admitted Peer in either shape still passes', async () => {
  // The value check must not turn a real Peer into a 503. Both shapes the Host
  // can produce are accepted: the flattened `{ principal }` scope and the
  // `{ peer: { principal } }` admission wrapper.
  for (const peer of [
    { principal: { kind: 'owner' } },
    { peer: { principal: { kind: 'owner' } } },
  ]) {
    const fixture = await makeFixture({ connection: { requestRejection: () => 401 } })
    try {
      const result = await call(fixture.api, '/sessions', { method: 'GET', peer })
      assert.equal(result.status, 200, `expected 200 for peer=${JSON.stringify(peer)}`)
    } finally {
      await fixture.home.cleanup()
    }
  }
})

test('connection: an admit-only Host that throws fails closed with 503', async () => {
  const fixture = await makeFixture({
    connection: {
      admit() {
        throw new Error('admission unavailable')
      },
    },
  })
  try {
    const result = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(result.status, 503)
    assert.equal(result.body.error.code, 'E_INTERNAL')
    assert.equal(fixture.logs.some((line) => line.includes('connection check failed')), true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('connection: a waterfall veto (the desktop update lock) returns 503 without touching the transaction', async () => {
  // The desktop app-update control listens on `connection/request` and refuses
  // new requests while it drains in-flight ones. A listener that never calls
  // `next()` is a veto; the route must not run and must not answer twice.
  const fixture = await makeFixture({
    ctxExtra: {
      waterfall: (name, req, res, next) => {
        assert.equal(name, 'connection/request')
        res.writeHead(503, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: { code: 'E_UNAVAILABLE', message: 'An update is installing.' } }))
      },
    },
  })
  try {
    const result = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(result.status, 503)
    assert.equal(result.body.error.code, 'E_UNAVAILABLE')
    assert.equal(fixture.logs.length, 0)
  } finally {
    await fixture.home.cleanup()
  }
})

test('mutation lock: a busy cross-process lock is E_LOCK_BUSY, not a corrupted manifest', async () => {
  const lockPath = join(process.cwd(), 'test', '.tmp', `mutation-busy-${randomBytes(6).toString('hex')}.lock`)
  const holder = createFileLock({ lockPath, timeoutMs: 2_000, staleMs: 60_000, retryMs: 10 })
  const fixture = await makeFixture({
    // A short wait budget keeps the test fast; production waits 31s because a
    // deletion transaction legitimately takes a while.
    mutationLock: createFileLock({ lockPath, timeoutMs: 60, staleMs: 60_000, retryMs: 10 }),
    // `/delete` used to derive its own lock budget (15s + 16s/item + drain) and
    // hand it to `serialize()`, overriding the lock's own timeout — so this
    // test sat on the whole 33s budget just to observe E_LOCK_BUSY. The budget
    // is now injectable, and `liveDrainMs: 0` removes the last fixed slice.
    planBudget: { baseMs: 40, perItemMs: 20, capMs: 200 },
    configOverrides: { liveDrainMs: 0 },
  })
  const release = await holder.acquire()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    const body = { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: preview.body.preview.confirmation.token }
    const result = await call(fixture.api, '/delete', { body })
    assert.equal(result.status, 409)
    assert.equal(result.body.error.code, 'E_LOCK_BUSY')
    // Refused BEFORE any mutation: the log is still in place, the recycle bin
    // is still empty, and the session is not archived.
    assert.equal(await pathExists(fixture.seeded.get(S1).dir), true)
    assert.equal(await pathExists(join(fixture.paths.trashDir)).then((exists) => (exists ? 'dir' : 'none')), 'none')
    assert.equal(fixture.workspaceRegistry.globalState.archived.has(S1), false)
  } finally {
    await release()
    await fixture.home.cleanup()
  }
})

test('preview: the plan timeout grows with the batch so a long delete is not aborted client-side', async () => {
  const fixture = await makeFixture({ configOverrides: { maxBatchSessions: 50, maxDeletesPerMinute: 50 } })
  try {
    const single = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    assert.equal(typeof single.body.preview.limits.planTimeoutMs, 'number')
    assert.ok(single.body.preview.limits.planTimeoutMs >= 15_000)
    assert.ok(single.body.preview.limits.planTimeoutMs <= 900_000)

    const many = await call(fixture.api, '/preview', { body: { sessionIds: [S1, S2], includeMemory: false, mode: 'soft' } })
    assert.ok(many.body.preview.limits.planTimeoutMs > single.body.preview.limits.planTimeoutMs)

    // A live session adds its drain window to the budget.
    const live = await makeFixture({ liveSessionIds: [S1] })
    try {
      const livePreview = await call(live.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'hard' } })
      assert.ok(livePreview.body.preview.limits.planTimeoutMs > single.body.preview.limits.planTimeoutMs)
    } finally {
      await live.home.cleanup()
    }
  } finally {
    await fixture.home.cleanup()
  }
})

test('sessions: each row carries a deletable verdict and the reason when it is not', async () => {
  const fixture = await makeFixture({ configOverrides: { allowOrphanSessions: false } })
  try {
    const result = await call(fixture.api, '/sessions', { method: 'GET' })
    assert.equal(result.status, 200)
    const rows = result.body.sessions
    const orphan = rows.find((row) => row.id === ORPHAN)
    const owned = rows.find((row) => row.id === S1)
    assert.equal(owned.deletable, true)
    assert.deepEqual(owned.policy.ok, true)
    assert.equal(orphan.deletable, false)
    assert.equal(orphan.policy.ok, false)
    assert.equal(orphan.policy.code, 'E_POLICY_ORPHAN')
    assert.equal(typeof orphan.policy.message, 'string')
  } finally {
    await fixture.home.cleanup()
  }
})

test('audit: the source records which shell asked (web UI vs the desktop app)', async () => {
  const readAuditSources = async (fixture) => {
    const raw = await readFile(fixture.paths.auditFile, 'utf8')
    return raw.trim().split('\n').filter((line) => line !== '').map((line) => JSON.parse(line).source)
  }
  // A valid plan whose session turns out to be a subagent's private
  // conversation before the delete is confirmed is exactly the "denied" path:
  // the token is fine, the policy is not, and the refusal is written to the
  // audit trail with its provenance.
  const deniedFixture = async () => {
    const fixture = await makeFixture({ configOverrides: { maxDeletesPerMinute: 50 } })
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    // `inspect` re-reads the header on every call, so this lands after the
    // token was issued — the same race a live Host can produce.
    fixture.seeded.get(S1).header.origin = 'subagent'
    const denied = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: preview.body.preview.confirmation.token },
    })
    assert.equal(denied.status, 403)
    assert.equal(denied.body.error.code, 'E_POLICY_SUBAGENT')
    return fixture
  }
  // Plain node: the web UI.
  const web = await deniedFixture()
  try {
    assert.ok((await readAuditSources(web)).includes('web-ui'))
  } finally {
    await web.home.cleanup()
  }
  // The Electron shell: same code, different provenance.
  const hadElectron = process.versions.electron
  process.versions.electron = '99.0.0'
  try {
    const desktop = await deniedFixture()
    try {
      assert.ok((await readAuditSources(desktop)).includes('desktop-ui'))
    } finally {
      await desktop.home.cleanup()
    }
  } finally {
    if (hadElectron === undefined) delete process.versions.electron
    else process.versions.electron = hadElectron
  }
})

test('body: a client that disconnects mid-body gets a 400, not a parked mutation chain', async () => {
  const fixture = await makeFixture()
  try {
    // `aborted` fires and `end` never does. The body promise used to stay
    // pending, which parked every later mutation behind it until a restart.
    const aborted = await call(fixture.api, '/delete', { body: { sessionIds: [S1] }, abortBody: true })
    assert.equal(aborted.status, 400)
    assert.equal(aborted.body.error.code, 'E_BAD_REQUEST')
    // The chain is not parked: a well-formed request still completes.
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    assert.equal(preview.status, 200)
  } finally {
    await fixture.home.cleanup()
  }
})

test('body: a client that disconnects mid-body gets a 400, not a parked mutation chain', async () => {
  const fixture = await makeFixture()
  try {
    // `aborted` fires and `end` never does. The body promise used to stay
    // pending, which parked every later mutation behind it until a restart.
    const aborted = await call(fixture.api, '/delete', { body: { sessionIds: [S1] }, abortBody: true })
    assert.equal(aborted.status, 400)
    assert.equal(aborted.body.error.code, 'E_BAD_REQUEST')
    // The chain is not parked: a well-formed request still completes.
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    assert.equal(preview.status, 200)
  } finally {
    await fixture.home.cleanup()
  }
})

test('routing: an unknown path answers 404 for both GET and POST, not a misleading 405', async () => {
  const fixture = await makeFixture()
  try {
    const get = await call(fixture.api, '/does-not-exist', { method: 'GET', headers: {} })
    assert.equal(get.status, 404)
    assert.equal(get.body.error.code, 'E_NOT_FOUND')
    const post = await call(fixture.api, '/does-not-exist', { body: {} })
    assert.equal(post.status, 404)
    assert.equal(post.body.error.code, 'E_NOT_FOUND')
  } finally {
    await fixture.home.cleanup()
  }
})

test('trash: a corrupt manifest is surfaced as unreadable and discardable once empty', async () => {
  const fixture = await makeFixture()
  try {
    const corruptId = 'abc-123456'
    const corruptDir = join(fixture.paths.trashDir, corruptId)
    await mkdir(join(corruptDir, 'memory'), { recursive: true })
    await writeFile(join(corruptDir, 'manifest.json'), '{ broken json', 'utf8')

    const listed = await call(fixture.api, '/trash', { method: 'GET' })
    const row = listed.body.incomplete.find((item) => item.trashId === corruptId)
    assert.ok(row !== undefined)
    assert.equal(row.status, 'unreadable')

    const discarded = await call(fixture.api, '/trash/discard', { body: { trashId: corruptId, confirmToken: await trashToken(fixture.api, corruptId, 'discard'), confirmPhrase: 'DELETE' } })
    assert.equal(discarded.status, 200)
    assert.equal(await pathExists(corruptDir), false)

    // A log with no readable manifest has no session id, so there is no path it
    // could ever be restored to: discard is the only way to reclaim it, and the
    // phrase confirms the user knows it is gone for good.
    const heldId = 'def-654321'
    const heldDir = join(fixture.paths.trashDir, heldId)
    await mkdir(join(heldDir, 'session'), { recursive: true })
    await writeFile(join(heldDir, 'session', 'session.jsonl.zstd'), Buffer.alloc(8, 7), 'utf8')
    await writeFile(join(heldDir, 'manifest.json'), 'junk', 'utf8')
    const discardedLog = await call(fixture.api, '/trash/discard', { body: { trashId: heldId, confirmToken: await trashToken(fixture.api, heldId, 'discard'), confirmPhrase: 'DELETE' } })
    assert.equal(discardedLog.status, 200)
    assert.equal(await pathExists(heldDir), false)

    // Memory bundles are the exception: they can be restored once the manifest
    // is repaired, so discard stays refused while one is on disk.
    const memoryId = 'ghi-111111'
    const memoryDir = join(fixture.paths.trashDir, memoryId)
    await mkdir(join(memoryDir, 'memory', 'codex'), { recursive: true })
    await writeFile(join(memoryDir, 'memory', 'codex', 'bundle.json'), '{"count":1,"entries":[]}', 'utf8')
    await writeFile(join(memoryDir, 'manifest.json'), 'junk', 'utf8')
    const refused = await call(fixture.api, '/trash/discard', { body: { trashId: memoryId, confirmToken: await trashToken(fixture.api, memoryId, 'discard'), confirmPhrase: 'DELETE' } })
    assert.equal(refused.status, 409)
    assert.equal(refused.body.error.code, 'E_TRASH_CONFLICT')
    assert.equal(await pathExists(memoryDir), true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('trash: a confirmation is refused up front for an entry that does not exist', async () => {
  // The route's comment promised this since 0.3.27 and the code only checked
  // "non empty string": any caller could mint tokens for entries that were never
  // allocated and crowd the bounded confirmation map with them.
  const fixture = await makeFixture()
  try {
    for (const action of ['purge', 'discard']) {
      const unknown = await call(fixture.api, '/trash/confirm', { body: { trashId: 'zz-abcdef', action } })
      assert.equal(unknown.status, 404, `expected 404 for ${action}`)
      assert.equal(unknown.body.error.code, 'E_TRASH_NOT_FOUND')
    }
    // A stranded directory (manifest unreadable) has no entry to purge, so purge
    // refuses it while discard — the only way to reclaim the space — does not.
    const strandedId = 'str-123456'
    const strandedDir = join(fixture.paths.trashDir, strandedId)
    await mkdir(join(strandedDir, 'memory'), { recursive: true })
    await writeFile(join(strandedDir, 'manifest.json'), 'junk', 'utf8')
    const purge = await call(fixture.api, '/trash/confirm', { body: { trashId: strandedId, action: 'purge' } })
    assert.equal(purge.status, 409)
    assert.equal(purge.body.error.code, 'E_TRASH_CONFLICT')
    const discard = await call(fixture.api, '/trash/confirm', { body: { trashId: strandedId, action: 'discard' } })
    assert.equal(discard.status, 200)
    assert.equal(typeof discard.body.confirmation.token, 'string')
  } finally {
    await fixture.home.cleanup()
  }
})

test('trash: a manifest that cannot be READ is a stranded entry, not a 500', async () => {
  // `trash.read()` only maps ENOENT to `null`; every other IO error throws. The
  // confirmation route called it bare, so a manifest that is unreadable (EACCES or
  // EBUSY from an indexer/antivirus, EISDIR from a damaged copy) answered
  // 500 E_INTERNAL — while `/trash` lists that same directory as `unreadable` and
  // the Client renders a Discard button for it. A throw here means "I cannot read
  // the manifest", which is exactly the stranded case `discard` exists for.
  const fixture = await makeFixture()
  try {
    const brokenId = 'eisdir-123456'
    const brokenDir = join(fixture.paths.trashDir, brokenId)
    // A directory named manifest.json makes readFile fail with EISDIR.
    await mkdir(join(brokenDir, 'manifest.json'), { recursive: true })

    const purge = await call(fixture.api, '/trash/confirm', { body: { trashId: brokenId, action: 'purge' } })
    assert.equal(purge.status, 409, 'an unreadable manifest is a conflict, not a server error')
    assert.equal(purge.body.error.code, 'E_TRASH_CONFLICT')

    const discard = await call(fixture.api, '/trash/confirm', { body: { trashId: brokenId, action: 'discard' } })
    assert.equal(discard.status, 200)
    assert.equal(typeof discard.body.confirmation.token, 'string')
  } finally {
    await fixture.home.cleanup()
  }
})

test('security: re-using a confirmation renews it instead of handing back a nearly expired one', async () => {
  // Reuse returned the ORIGINAL expiry, so a retry at the tail of the window gave
  // the user a token that expired milliseconds later and their next purge answered
  // E_CONFIRM_EXPIRED — for a confirmation they had just re-requested.
  let clock = 1_700_000_000_000
  const fixture = await makeFixture({ configOverrides: { confirmTokenTtlMs: 5_000 }, clock: () => clock })
  try {
    const { issueTrashConfirmation } = fixture.api.__test
    const first = await issueTrashConfirmation('t-000001', 'purge')
    assert.equal(first.expiresAt, clock + 5_000)

    clock += 4_000
    const again = await issueTrashConfirmation('t-000001', 'purge')
    assert.equal(again.token, first.token, 'the same pair must reuse the live token')
    assert.equal(again.expiresAt, clock + 5_000, 'reuse must renew the deadline')
  } finally {
    await fixture.home.cleanup()
  }
})

test('security: the confirmation route is rate limited', async () => {
  // It was pure memory until 0.3.32 made it probe the disk (one manifest read plus
  // one readdir for a stranded directory), so it became a cheap way to make the
  // Host do file IO. The window is generous for a human (120/min) and still stops
  // a loop. A malformed id is refused BEFORE this budget, so a client cannot burn
  // it with garbage.
  const fixture = await makeFixture()
  try {
    let limited = null
    for (let index = 0; index < 130; index += 1) {
      const result = await call(fixture.api, '/trash/confirm', { body: { trashId: 'zz-abcdef', action: 'purge' } })
      if (result.status === 429) {
        limited = result
        break
      }
      assert.equal(result.status, 404, 'a well-formed unknown id answers 404 until the window fills')
    }
    assert.ok(limited !== null, 'the window must close instead of letting the route run unbounded')
    assert.equal(limited.body.error.code, 'E_RATE_LIMITED')
  } finally {
    await fixture.home.cleanup()
  }
})

test('state: a config the Host silently adjusted is explained on the wire', async () => {
  // `normalizeConfig` downgrades `retentionMode: 'purge'` to `hold` when
  // `requireOwnerPeer` is on, and that warning only reached the Host console:
  // the Settings page showed `hold`, the config file said `purge`, and nothing
  // explained the difference. `/state` now carries the list.
  const fixture = await makeFixture({
    configOverrides: { requireOwnerPeer: true, autoArchive: { retentionMode: 'purge' } },
  })
  try {
    const result = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(result.status, 200)
    assert.equal(result.body.state.autoArchive.retentionMode, 'hold')
    assert.ok(Array.isArray(result.body.state.configWarnings))
    assert.ok(
      result.body.state.configWarnings.some((line) => line.includes('requireOwnerPeer')),
      'the downgrade must say why',
    )
  } finally {
    await fixture.home.cleanup()
  }
})

test('sessions: the list verdict follows the configured default mode (hard refuses live when stopping is off)', async () => {
  const fixture = await makeFixture({
    liveSessionIds: [S1],
    configOverrides: { stopLiveSessions: false, defaultMode: 'hard' },
  })
  try {
    const result = await call(fixture.api, '/sessions', { method: 'GET' })
    const row = result.body.sessions.find((item) => item.id === S1)
    assert.equal(row.deletable, false)
    assert.equal(row.policy.code, 'E_POLICY_LIVE')
  } finally {
    await fixture.home.cleanup()
  }
})

test('rate limit: a failed item refunds its slot; only successes count against the cap', async () => {
  const fixture = await makeFixture({
    configOverrides: { maxDeletesPerMinute: 2 },
    sessionIds: [S1, S2],
  })
  try {
    // S1 fails at its catalog detach step; S2 succeeds. The failed S1 must
    // refund its slot, so the window holds one used deletion, not two.
    fixture.workspaceRegistry.get('ws-1').detachSession = async () => { throw new Error('writer busy') }
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1, S2], includeMemory: false, mode: 'hard' } })
    const result = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1, S2], includeMemory: false, mode: 'hard', confirmToken: preview.body.preview.confirmation.token },
    })
    assert.equal(result.status, 200)
    assert.equal(result.body.partial, true)
    assert.equal(result.body.results[0].sessionId, S2)
    assert.equal(result.body.failures[0].sessionId, S1)
    assert.notEqual(result.body.failures[0].error.code, 'E_RATE_LIMITED')

    const state = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(state.body.state.limits.rate.used, 1)
  } finally {
    await fixture.home.cleanup()
  }
})

test('rate limit: a mid-plan refusal records every remaining session as a failure', async () => {
  // Pre-0.3.4 the loop `break`ed after pushing the first exhausted item, so a
  // batch of 3 that ran out mid-loop produced {results:[S1], failures:[S2]}
  // and S3 silently disappeared from both arrays. The fix `continue`s: each
  // remaining session gets its own rate-limited failure record.
  //
  // Both /preview and /delete enforce `sessions.length <= limiter.remaining`,
  // so the natural HTTP path never sees a shrinking budget mid-loop. This
  // test monkey-patches the live limiter to succeed once then refuse, which
  // is what a second Host process consuming the same window would do.
  const fixture = await makeFixture({
    configOverrides: { maxDeletesPerMinute: 3 },
    sessionIds: [S1, S2, S3],
  })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1, S2, S3], includeMemory: false, mode: 'hard' } })
    assert.equal(preview.status, 200)
    assert.equal(preview.body.preview.confirmation?.token !== undefined, true)

    const limiter = fixture.api.handler_services.limiter
    const realTake = limiter.take.bind(limiter)
    let callCount = 0
    limiter.take = (cost) => {
      callCount += 1
      if (callCount === 1) return realTake(cost)
      return { ok: false, retryAfterMs: 42_000, limit: limiter.status().limit }
    }

    try {
      const batch = await call(fixture.api, '/delete', {
        body: { sessionIds: [S1, S2, S3], includeMemory: false, mode: 'hard', confirmToken: preview.body.preview.confirmation.token },
      })
      assert.equal(batch.status, 200)
      assert.equal(batch.body.results.length, 1)
      assert.equal(batch.body.results[0].sessionId, S1)
      assert.equal(batch.body.failures.length, 2)
      assert.deepEqual(
        batch.body.failures.map((failure) => failure.sessionId).sort(),
        [S2, S3].sort(),
      )
      assert.ok(batch.body.failures.every((failure) => failure.error.code === 'E_RATE_LIMITED'))
    } finally {
      limiter.take = realTake
    }
  } finally {
    await fixture.home.cleanup()
  }
})

test('trash mutations ask the file lock for the long batch budget, not the generic default', async () => {
  // restore / purge / discard can queue behind a whole batch delete, so the
  // generic 15s lock timeout made the Host answer E_LOCK_BUSY for a request
  // that only needed to wait. The Client budget (client.js
  // TRASH_MUTATION_TIMEOUT_MS = 195s) is deliberately larger, so this lock
  // budget - not the browser's AbortController - decides the outcome.
  const waits = []
  const mutationLock = {
    async acquire(options = {}) {
      waits.push(options.timeoutMs)
      return async () => {}
    },
  }
  const fixture = await makeFixture({ mutationLock })
  try {
    const deleteOne = async (sessionId, mode) => {
      const preview = await call(fixture.api, '/preview', { body: { sessionIds: [sessionId], includeMemory: false, mode } })
      const deleted = await call(fixture.api, '/delete', {
        body: { sessionIds: [sessionId], includeMemory: false, mode, confirmToken: preview.body.preview.confirmation.token },
      })
      assert.equal(deleted.status, 200)
      const trash = await call(fixture.api, '/trash', { method: 'GET' })
      return trash.body.entries[0].trashId
    }

    // restore
    const restoreId = await deleteOne(S1, 'soft')
    waits.length = 0
    const restore = await call(fixture.api, '/trash/restore', { body: { trashId: restoreId } })
    assert.equal(restore.status, 200)
    assert.deepEqual(waits, [TRASH_LOCK_BUDGET_MS])

    // purge
    const purgeId = await deleteOne(S2, 'hard')
    waits.length = 0
    const purge = await call(fixture.api, '/trash/purge', { body: { trashId: purgeId, confirmToken: await trashToken(fixture.api, purgeId, 'purge'), confirmPhrase: 'DELETE' } })
    assert.equal(purge.status, 200)
    assert.deepEqual(waits, [TRASH_LOCK_BUDGET_MS])

    // discard
    //
    // A soft entry deliberately keeps its log on disk (that is what makes it
    // restorable), so `discard` — which is for entries that never committed —
    // refuses it with E_TRASH_CONFLICT. Discarding a real deletion is not a
    // thing the API offers, so seed the kind discard exists for: a manifest
    // with no session/ and no memory/ directory.
    const pendingId = `pending${Date.now().toString(36)}-e1`
    const pendingDir = join(fixture.paths.trashDir, pendingId)
    await mkdir(pendingDir, { recursive: true })
    await writeFile(join(pendingDir, 'manifest.json'), JSON.stringify({
      format: 1,
      trashId: pendingId,
      sessionId: S3,
      title: 'never committed',
      mode: 'hard',
      includeMemory: false,
      deletedAt: Date.now(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      status: 'pending',
      sessionLog: null,
      memory: { total: 0, adapters: [] },
      catalog: {},
      error: null,
    }, null, 2), 'utf8')
    waits.length = 0
    const discard = await call(fixture.api, '/trash/discard', { body: { trashId: pendingId, confirmToken: await trashToken(fixture.api, pendingId, 'discard'), confirmPhrase: 'DELETE' } })
    assert.equal(discard.status, 200)
    assert.deepEqual(waits, [TRASH_LOCK_BUDGET_MS])
  } finally {
    await fixture.home.cleanup()
  }
})

/* ------------------------------------------------------------------ *
 * 0.3.8 regressions
 * ------------------------------------------------------------------ */

test('mutation lock: a stale lock that cannot be removed ends in E_LOCK_BUSY, not an endless spin', async () => {
  const dir = join(process.cwd(), 'test', '.tmp')
  await mkdir(dir, { recursive: true })
  const lockPath = join(dir, `stale-stuck-${randomBytes(6).toString('hex')}.lock`)
  await writeFile(lockPath, `${JSON.stringify({ pid: 999_999, nonce: 'dead', at: 0 })}\n`, 'utf8')
  // A provably dead owner makes the lock stale; the failing `rm` is the Windows
  // case (a handle the lock cannot see holds the file). Before 0.3.8 this loop
  // had no sleep and no deadline, so it never returned.
  const realRm = rm
  const lock = createFileLock({
    lockPath,
    timeoutMs: 300,
    staleMs: 1,
    retryMs: 5,
    isProcessAlive: () => false,
    fsApi: {
      open: (await import('node:fs/promises')).open,
      stat: (await import('node:fs/promises')).stat,
      readFile: (await import('node:fs/promises')).readFile,
      utimes: (await import('node:fs/promises')).utimes,
      rm: async () => {
        const error = new Error('EPERM: operation not permitted')
        error.code = 'EPERM'
        throw error
      },
    },
  })
  const started = Date.now()
  await assert.rejects(() => lock.acquire(), (error) => error.code === 'E_LOCK_BUSY')
  // Bounded by the budget, not by luck.
  assert.ok(Date.now() - started < 5_000)
  await realRm(lockPath, { force: true })
})

test('trash: a malformed id is a 400 before any path is built', async () => {
  const fixture = await makeFixture()
  try {
    // An EMPTY id cannot even be confirmed: that refusal is part of the fence,
    // so it is asserted on the confirmation route itself.
    const emptyConfirm = await call(fixture.api, '/trash/confirm', { body: { trashId: '', action: 'discard' } })
    assert.equal(emptyConfirm.status, 400)
    assert.equal(emptyConfirm.body.error.code, 'E_BAD_REQUEST')

    // 0.3.32 refuses here: the confirmation route validates the id shape itself,
    // so no token is ever minted for one. It used to hand out a token for ANY
    // string and let the discard route answer 400 afterwards.
    for (const trashId of ['../../etc', 'a/b', 'x'.repeat(200), 'not a valid id']) {
      const confirm = await call(fixture.api, '/trash/confirm', { body: { trashId, action: 'discard' } })
      assert.equal(confirm.status, 400, `expected 400 for ${JSON.stringify(trashId)}`)
      assert.equal(confirm.body.error.code, 'E_BAD_REQUEST')
    }
  } finally {
    await fixture.home.cleanup()
  }
})

test('connection: a throwing connection layer fails closed with 503', async () => {
  const fixture = await makeFixture({
    connection: {
      requestRejection() {
        throw new Error('auth store unavailable')
      },
    },
  })
  try {
    const result = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    assert.equal(result.status, 503)
    assert.equal(result.body.error.code, 'E_INTERNAL')
    // The transaction never started.
    assert.equal(await pathExists(fixture.seeded.get(S1).dir), true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('queue: a fully read body is not a disconnect', async () => {
  // Regression for 0.3.8: Node auto-destroys the readable side of an
  // IncomingMessage once the body has been consumed, so `req.destroyed` is true
  // on every healthy POST. Treating it as "client gone" rejected every
  // deletion with E_ABANDONED. The socket, not the request stream, is the
  // signal that survives a normal request.
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    const pair = makeHttpPair({
      path: `${ROUTE_PREFIX}/delete`,
      headers: HEADERS,
      body: {
        sessionIds: [S1],
        includeMemory: false,
        mode: 'soft',
        confirmToken: preview.body.preview.confirmation.token,
      },
    })
    pair.request.destroyed = true
    pair.request.readableEnded = true
    pair.request.complete = true
    fixture.api.handler(pair.request, pair.response)
    await pair.done
    assert.equal(pair.response.statusCode, 200, pair.response.body)
    assert.equal(JSON.parse(pair.response.body).ok, true)
    // The deletion actually ran: the conversation is now in the recycle bin.
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 1)
  } finally {
    await fixture.home.cleanup()
  }
})

test('queue: a request whose client is already gone is not applied', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    const pair = makeHttpPair({
      path: `${ROUTE_PREFIX}/delete`,
      headers: HEADERS,
      body: {
        sessionIds: [S1],
        includeMemory: false,
        mode: 'soft',
        confirmToken: preview.body.preview.confirmation.token,
      },
    })
    // The tab closed while the request was queued.
    pair.response.destroyed = true
    fixture.api.handler(pair.request, pair.response)
    await pair.done
    assert.equal(pair.response.statusCode, 409)
    assert.equal(JSON.parse(pair.response.body).error.code, 'E_ABANDONED')
    // The transaction never ran: the log is still in place and nothing moved.
    assert.equal(await pathExists(fixture.seeded.get(S1).dir), true)
    assert.equal(fixture.workspaceRegistry.globalState.archived.has(S1), false)
  } finally {
    await fixture.home.cleanup()
  }
})

test('retention: an entry older than trashRetentionDays is purged by a sweep, never by a listing', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'hard' } })
    const deleted = await call(fixture.api, '/delete', {
      body: { sessionIds: [S2], includeMemory: false, mode: 'hard', confirmToken: preview.body.preview.confirmation.token },
    })
    assert.equal(deleted.status, 200)

    const listed = await fixture.api.__test.trashList()
    assert.equal(listed.entries.length, 1)
    const trashId = listed.entries[0].trashId
    assert.equal(await pathExists(join(fixture.paths.trashDir, trashId)), true)

    // Age the manifest past the 30-day window, then let the listing sweep it.
    const manifestPath = join(fixture.paths.trashDir, trashId, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.deletedAt = Date.now() - 31 * 86_400_000
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')

    const swept = await fixture.api.__test.sweepExpiredTrash({ force: true })
    assert.deepEqual(swept.purged, [trashId])
    assert.equal(await pathExists(join(fixture.paths.trashDir, trashId)), false)

    const after = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(after.body.entries.length, 0)
    // The session stays deleted: retention purges the bundle, it never restores.
    assert.equal(await pathExists(fixture.seeded.get(S2).dir), false)

    const audit = await call(fixture.api, '/audit?limit=20', { method: 'GET' })
    const record = audit.body.records.find((item) => item.action === 'purge' && item.trashId === trashId)
    assert.ok(record, 'the automatic purge is audited')
    assert.equal(record.source, 'retention')
  } finally {
    await fixture.home.cleanup()
  }
})

test('retention: an archived soft entry is purged when expired', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'soft' } })
    const deleted = await call(fixture.api, '/delete', {
      body: { sessionIds: [S2], includeMemory: false, mode: 'soft', confirmToken: preview.body.preview.confirmation.token },
    })
    assert.equal(deleted.status, 200)
    const trashId = (await readdir(fixture.paths.trashDir))[0]
    const entryDir = join(fixture.paths.trashDir, trashId)

    // The fixture registry keeps archive state in memory; the gateway reads the
    // Host's workspace document, so mirror the soft delete's archive marker.
    await writeFile(join(fixture.home.root, 'storages', 'workspace.json'), JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, workspaceIds: [], archivedSessionIds: [S2], pinnedSessionIds: [] },
      tables: { workspaces: {} },
    }), 'utf8')
    const manifestPath = join(entryDir, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.deletedAt = Date.now() - 31 * 86_400_000
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')

    const swept = await fixture.api.__test.sweepExpiredTrash({ force: true })
    assert.deepEqual(swept.purged, [trashId])
    assert.deepEqual(swept.failed, [])
    assert.equal(await pathExists(entryDir), false)
    // Soft delete keeps the log until the purge actually happens.
    assert.equal(await pathExists(fixture.seeded.get(S2).dir), false)
  } finally {
    await fixture.home.cleanup()
  }
})

test('retention: a revived soft entry is kept for the user', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'soft' } })
    await call(fixture.api, '/delete', {
      body: { sessionIds: [S2], includeMemory: false, mode: 'soft', confirmToken: preview.body.preview.confirmation.token },
    })
    const trashId = (await readdir(fixture.paths.trashDir))[0]
    const entryDir = join(fixture.paths.trashDir, trashId)
    const manifestPath = join(entryDir, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.deletedAt = Date.now() - 31 * 86_400_000
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')

    // No archive marker: the user unarchived the conversation after deleting it.
    const swept = await fixture.api.__test.sweepExpiredTrash({ force: true })
    assert.deepEqual(swept.purged, [])
    assert.deepEqual(swept.failed, [{ trashId, code: 'E_SESSION_ALIVE' }])
    assert.equal(await pathExists(entryDir), true)
    assert.equal(await pathExists(fixture.seeded.get(S2).dir), true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('recovery: projectKey and the zstd log header rebuild the original path', async (t) => {
  const zstd = await import('node:zlib')
  if (typeof zstd.zstdCompressSync !== 'function') {
    t.skip('this Node runtime has no zstd codec')
    return
  }
  const home = await makeTempHome()
  try {
    const dir = join(home.root, 'sessions', 'scratch', 'session-aaaaaaaa-1111')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'session.v4.jsonl.zstd'), zstd.zstdCompressSync(
      Buffer.from(`${JSON.stringify({ type: 'session', version: 4, cwd: 'D:\\Work' })}\n`, 'utf8'),
    ))
    assert.equal(projectKey('D:\\Work'), '--D-Work--')
    assert.equal(await readSessionLogCwd(dir), 'D:\\Work')
  } finally {
    await home.cleanup()
  }
})

test('retention: trashRetentionDays 0 keeps entries forever', async () => {
  const fixture = await makeFixture({ configOverrides: { trashRetentionDays: 0 } })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'hard' } })
    await call(fixture.api, '/delete', {
      body: { sessionIds: [S2], includeMemory: false, mode: 'hard', confirmToken: preview.body.preview.confirmation.token },
    })
    const listed = await fixture.api.__test.trashList()
    const trashId = listed.entries[0].trashId
    const manifestPath = join(fixture.paths.trashDir, trashId, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.deletedAt = Date.now() - 400 * 86_400_000
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')

    const swept = await fixture.api.__test.sweepExpiredTrash({ force: true })
    assert.equal(swept.enabled, false)
    assert.deepEqual(swept.purged, [])
    assert.equal(await pathExists(join(fixture.paths.trashDir, trashId)), true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('retention: an entry that never committed is not swept, however old', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'hard' } })
    await rm(fixture.seeded.get(S2).dir, { recursive: true, force: true })
    const failed = await call(fixture.api, '/delete', {
      body: { sessionIds: [S2], includeMemory: false, mode: 'hard', confirmToken: preview.body.preview.confirmation.token },
    })
    assert.equal(failed.status, 500)

    const listed = await fixture.api.__test.trashList()
    assert.equal(listed.entries.length, 0)
    assert.equal(listed.incomplete.length, 1)
    const trashId = listed.incomplete[0].trashId
    const manifestPath = join(fixture.paths.trashDir, trashId, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.deletedAt = Date.now() - 400 * 86_400_000
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')

    const swept = await fixture.api.__test.sweepExpiredTrash({ force: true })
    assert.deepEqual(swept.purged, [])
    // Still listed as incomplete so the user can inspect and discard it.
    assert.equal(await pathExists(join(fixture.paths.trashDir, trashId)), true)
    const after = await fixture.api.__test.trashList()
    assert.equal(after.incomplete.length, 1)
  } finally {
    await fixture.home.cleanup()
  }
})

test('retention: a disabled plugin never sweeps, and the bin stays unreachable', async () => {
  const source = await makeFixture()
  const disabled = await makeFixture({ configOverrides: { enabled: false } })
  try {
    const preview = await call(source.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'hard' } })
    await call(source.api, '/delete', {
      body: { sessionIds: [S2], includeMemory: false, mode: 'hard', confirmToken: preview.body.preview.confirmation.token },
    })
    const trashId = (await source.api.__test.trashList()).entries[0].trashId
    // Same manifest, different Host config: this is the "user turned the plugin
    // off" case, and the timer used to keep deleting entries anyway.
    await cp(join(source.paths.trashDir, trashId), join(disabled.paths.trashDir, trashId), { recursive: true })
    const manifestPath = join(disabled.paths.trashDir, trashId, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.deletedAt = Date.now() - 400 * 86_400_000
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')

    const swept = await disabled.api.__test.sweepExpiredTrash({ force: true })
    assert.equal(swept.enabled, false)
    assert.deepEqual(swept.purged, [])
    assert.equal(await pathExists(join(disabled.paths.trashDir, trashId)), true)

    // Reads stay available so the user can see what is in the bin; only the
    // janitor is switched off, which is the whole point of the gate.
    const route = await call(disabled.api, '/trash', { method: 'GET' })
    assert.equal(route.status, 200)
    assert.deepEqual(route.body.entries.map((entry) => entry.trashId), [trashId])
    assert.equal(route.body.lastSweep, null)
  } finally {
    await source.home.cleanup()
    await disabled.home.cleanup()
  }
})

test('retention: listing never waits for the mutation lock', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'hard' } })
    await call(fixture.api, '/delete', {
      body: { sessionIds: [S2], includeMemory: false, mode: 'hard', confirmToken: preview.body.preview.confirmation.token },
    })
    // Read the id from disk: calling `trashList()` here would run a sweep and
    // start the five-minute throttle, so the listing below would skip it.
    const trashId = (await readdir(fixture.paths.trashDir))[0]
    const entryDir = join(fixture.paths.trashDir, trashId)
    const manifestPath = join(entryDir, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.deletedAt = Date.now() - 31 * 86_400_000
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')

    // A live owner holds the cross-process lock, so a sweep that ran inline
    // would sit in `acquire` for the full 180 s lock budget.
    const lockPath = join(fixture.paths.dataDir, 'mutation.lock')
    await writeFile(lockPath, `${JSON.stringify({ pid: process.pid, nonce: 'held-by-test', at: Date.now() })}
`, 'utf8')

    const started = Date.now()
    const listed = await call(fixture.api, '/trash', { method: 'GET' })
    const elapsed = Date.now() - started
    assert.equal(listed.status, 200)
    assert.ok(elapsed < 1500, `listing took ${elapsed} ms`)
    // The entry is still there: the response describes the bin as it was, and
    // the sweep is a background concern.
    assert.deepEqual(listed.body.entries.map((entry) => entry.trashId), [trashId])

    // Let the background sweep finish so the fixture can be cleaned up.
    await rm(lockPath, { force: true })
    await fixture.api.__test.sweepExpiredTrash()
    assert.equal(await pathExists(entryDir), false)
  } finally {
    await fixture.home.cleanup()
  }
})

test('retention: every entry carries the Host countdown', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'hard' } })
    await call(fixture.api, '/delete', {
      body: { sessionIds: [S2], includeMemory: false, mode: 'hard', confirmToken: preview.body.preview.confirmation.token },
    })
    const listed = await call(fixture.api, '/trash', { method: 'GET' })
    const entry = listed.body.entries[0]
    assert.equal(entry.daysLeft, 30)
    assert.equal(entry.expiresAt, entry.deletedAt + 30 * 86_400_000)
    // The Client greys out what the Host would refuse; without these flags it
    // only finds out after the click.
    assert.equal(entry.capabilities.canRestore, true)
    assert.equal(entry.capabilities.canPurge, true)
    assert.equal(listed.body.lastSweep !== undefined, true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('mutation lock: a lock that cannot be removed on release is demoted instead of poisoning the next acquire', async () => {
  const home = await makeTempHome()
  try {
    const lockPath = join(home.root, 'mutation.lock')
    const fsp = await import('node:fs/promises')
    let refuseRemoval = true
    const lock = createFileLock({
      lockPath,
      timeoutMs: 500,
      staleMs: 60_000,
      retryMs: 5,
      warn: () => {},
      fsApi: {
        open: fsp.open,
        stat: fsp.stat,
        readFile: fsp.readFile,
        writeFile: fsp.writeFile,
        utimes: fsp.utimes,
        rm: async (target, options) => {
          if (refuseRemoval) {
            const error = new Error('EPERM: operation not permitted')
            error.code = 'EPERM'
            throw error
          }
          return fsp.rm(target, options)
        },
      },
    })
    const release = await lock.acquire()
    // The release cannot delete the file (a handle it cannot see holds it).
    await release()
    refuseRemoval = false
    // 0.3.11 left the lock owned by this live pid, so this acquire waited out
    // its whole budget and every later mutation failed with E_LOCK_BUSY.
    const again = await lock.acquire()
    await again()
    assert.equal(await pathExists(lockPath), false)
  } finally {
    await home.cleanup()
  }
})

test('mutation lock: a live pid is broken after ONE stale window, and not before', async () => {
  const home = await makeTempHome()
  try {
    const lockPath = join(home.root, 'mutation.lock')
    const fsp = await import('node:fs/promises')
    const writeStale = async (ageMs) => {
      await writeFile(lockPath, `${JSON.stringify({ pid: process.pid, nonce: 'held', at: Date.now() })}
`, 'utf8')
      const when = new Date(Date.now() - ageMs)
      await fsp.utimes(lockPath, when, when)
    }
    const makeLock = () => createFileLock({
      lockPath,
      timeoutMs: 1_500,
      staleMs: 120_000,
      retryMs: 5,
      // The pid is alive, so only the missing heartbeat can prove it is not the
      // process that took the lock (pid recycling, or a wedged holder).
      isProcessAlive: () => true,
      warn: () => {},
    })

    // Below one window a live owner is never broken by age: a GC pause must not
    // let a second writer in. This half is what makes the test able to FAIL.
    await writeStale(48_000)
    await assert.rejects(makeLock().acquire(), (error) => error.code === 'E_LOCK_BUSY')

    // Past one window the heartbeat cannot be that late, so it is broken. The
    // fixture used to sit at 21 minutes, which passed whether the tolerance was
    // one window (2 min) or ten (20 min) — the regression could never fail, so
    // the 20-minute E_LOCK_BUSY could silently come back.
    await writeStale(180_000)
    const release = await makeLock().acquire()
    await release()
    assert.equal(await pathExists(lockPath), false)
  } finally {
    await home.cleanup()
  }
})

test('limits: the Host publishes the queue budget it actually enforces', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'hard' } })
    const planTimeoutMs = preview.body.preview.limits.planTimeoutMs
    // The Client used to derive its own budget from the lock budget alone, which
    // is 60 s short of the moment the Host actually gives up.
    assert.equal(preview.body.preview.limits.queueTimeoutMs, planTimeoutMs + QUEUE_GRACE_MS)
    const state = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(state.body.state.limits.queueTimeoutMs, TRASH_LOCK_BUDGET_MS + QUEUE_GRACE_MS)
  } finally {
    await fixture.home.cleanup()
  }
})

test('connection: a Host without a fence still answers the state probe, and nothing else', async () => {
  const fixture = await makeFixture({ configOverrides: { requireConnection: true } })
  try {
    // Without this one read the panel can only say "unauthorized", and the user
    // has no way to learn that the Host needs a connection layer.
    const state = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(state.status, 200)
    assert.equal(state.body.state.connectionFence, false)
    for (const path of ['/sessions', '/trash', '/audit']) {
      const refused = await call(fixture.api, path, { method: 'GET' })
      assert.equal(refused.status, 401, path)
      assert.equal(refused.body.error.code, 'E_UNAUTHORIZED')
    }
  } finally {
    await fixture.home.cleanup()
  }
})

test('confirmation: a failed plan leaves the token usable for the retry', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1, S2], includeMemory: false, mode: 'hard' } })
    const token = preview.body.preview.confirmation.token
    // Both plans fail once their logs are gone (the same way a hand-cleaned
    // DSH_HOME does), which is exactly the case where burning the token forced
    // the user to re-preview everything just to retry.
    for (const sessionId of [S1, S2]) {
      await rm(fixture.seeded.get(sessionId).dir, { recursive: true, force: true })
    }
    const first = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1, S2], includeMemory: false, mode: 'hard', confirmToken: token },
    })
    assert.equal(first.status, 500)

    const retry = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1, S2], includeMemory: false, mode: 'hard', confirmToken: token },
    })
    assert.notEqual(retry.status, 410)
    assert.notEqual(retry.body.error?.code, 'E_CONFIRMATION_USED')
  } finally {
    await fixture.home.cleanup()
  }
})

// Android soft keyboards capitalise the first letter: a user who types "Delete"
// has done what the prompt asked and must not be stuck on a dead button.
test('confirmation: the typed DELETE phrase is matched case-insensitively', async () => {
  const fixture = await makeFixture()
  try {
    // Seed a committed deletion directly: the phrase gate is what this test is
    // about, not the preview/confirm dance in front of it.
    const trashId = `seed${Date.now().toString(36)}-ci`
    const seedDir = join(fixture.paths.trashDir, trashId)
    await mkdir(seedDir, { recursive: true })
    await writeFile(join(seedDir, 'manifest.json'), JSON.stringify({
      format: 1,
      trashId,
      sessionId: S1,
      title: 'case test',
      mode: 'hard',
      includeMemory: false,
      deletedAt: Date.now(),
      createdAt: Date.now(),
      status: 'trashed',
      sessionLog: { sessionId: S1, from: join(fixture.paths.sessionsRoot, 'proj', S1), to: join(seedDir, 'session') },
      catalog: null,
      memory: { adapters: [], total: 0 },
    }), 'utf8')

    const wrong = await call(fixture.api, '/trash/purge', { body: { trashId, confirmToken: await trashToken(fixture.api, trashId, 'purge'), confirmPhrase: 'Delete me' } })
    assert.equal(wrong.status, 400)
    assert.equal(wrong.body.error.code, 'E_CONFIRM_PHRASE')

    const accepted = await call(fixture.api, '/trash/purge', { body: { trashId, confirmToken: await trashToken(fixture.api, trashId, 'purge'), confirmPhrase: 'delete' } })
    assert.equal(accepted.status, 200)
    assert.equal(await pathExists(join(fixture.paths.trashDir, trashId)), false)
  } finally {
    await fixture.home.cleanup()
  }
})

test('errors: the confirmation, trash and memory failure codes are the ones the Client parses', async () => {
  // E_CONFIRM_REQUIRED: no token at all.
  let fixture = await makeFixture()
  try {
    const missing = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'soft' },
    })
    assert.equal(missing.status, 428)
    assert.equal(missing.body.error.code, 'E_CONFIRM_REQUIRED')
  } finally {
    await fixture.home.cleanup()
  }

  // E_CONFIRM_EXPIRED: a token past its TTL, driven by an injected clock so the
  // test does not sleep for the 5s minimum TTL.
  let clock = 1_700_000_000_000
  fixture = await makeFixture({ configOverrides: { confirmTokenTtlMs: 5000 }, clock: () => clock })
  try {
    const preview = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'soft' },
    })
    const token = preview.body.preview.confirmation.token
    clock += 6_000
    const expired = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: token },
    })
    assert.equal(expired.status, 410)
    assert.equal(expired.body.error.code, 'E_CONFIRM_EXPIRED')
  } finally {
    await fixture.home.cleanup()
  }

  // E_TRASH_NOT_FOUND: a well-formed id that was never allocated.
  fixture = await makeFixture()
  try {
    // 0.3.32 refuses at the confirmation step, before the user is asked to type
    // DELETE; the purge route answers the same code for a token that outlived its
    // entry.
    const unknownEntry = await call(fixture.api, '/trash/confirm', { body: { trashId: 'zz-abcdef', action: 'purge' } })
    assert.equal(unknownEntry.status, 404)
    assert.equal(unknownEntry.body.error.code, 'E_TRASH_NOT_FOUND')
  } finally {
    await fixture.home.cleanup()
  }

  // E_DISABLED: the master switch still refuses mutations (reads stay open).
  fixture = await makeFixture({ configOverrides: { enabled: false } })
  try {
    const disabled = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'soft' },
    })
    assert.equal(disabled.status, 503)
    assert.equal(disabled.body.error.code, 'E_DISABLED')
    const state = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(state.status, 200, 'the state probe explains why the plugin is off')
  } finally {
    await fixture.home.cleanup()
  }

  // E_MEMORY_FAILED is covered at the adapter level (memory.test.mjs): the HTTP
  // code only surfaces in the race where the probe passed and the store broke
  // microseconds later, which cannot be constructed deterministically. What the
  // API must do when the store is already broken is degrade honestly: report it
  // unavailable instead of counting it as zero entries.
  fixture = await makeFixture()
  try {
    await writeFile(join(fixture.memoryRoot, '_index.json'), '{ this is not json', 'utf8')
    const preview = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1], includeMemory: true, mode: 'soft' },
    })
    assert.equal(preview.status, 200)
    const lingshu = preview.body.preview.memory.adapters.find((adapter) => adapter.id === 'lingshu')
    assert.equal(lingshu.available, false, 'a broken store must not read as "0 entries"')
    assert.ok(typeof lingshu.reason === 'string' && lingshu.reason.length > 0)
  } finally {
    await fixture.home.cleanup()
  }
})

test('retention: a conversation protected after deletion is not swept', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S2], includeMemory: false, mode: 'hard' } })
    const deleted = await call(fixture.api, '/delete', {
      body: { sessionIds: [S2], includeMemory: false, mode: 'hard', confirmToken: preview.body.preview.confirmation.token },
    })
    assert.equal(deleted.status, 200)

    const listed = await fixture.api.__test.trashList()
    const trashId = listed.entries[0].trashId
    const manifestPath = join(fixture.paths.trashDir, trashId, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.deletedAt = Date.now() - 31 * 86_400_000
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')

    // The user protects the conversation after deleting it. Retention is the
    // unattended path, so it must respect the same fence the manual delete
    // does; otherwise a protected conversation is purged behind the user.
    fixture.config.protectedSessionIds.push(S2)

    const swept = await fixture.api.__test.sweepExpiredTrash({ force: true })
    assert.deepEqual(swept.purged, [])
    assert.ok(swept.failed.some((item) => item.trashId === trashId && item.code === 'E_POLICY_PROTECTED'))
    assert.equal(await pathExists(join(fixture.paths.trashDir, trashId)), true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('preview: adapter state never leaks a filesystem path', async () => {
  const fixture = await makeFixture()
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: true, mode: 'soft' } })
    assert.equal(preview.status, 200)
    const stores = preview.body.preview.memory.stores
    assert.ok(Array.isArray(stores))
    for (const store of stores) {
      assert.equal(typeof store.id, 'string')
      assert.equal('storePath' in store, false)
      assert.equal('indexFile' in store, false)
    }
  } finally {
    await fixture.home.cleanup()
  }
})

test('gateway: an unavailable session list degrades to empty instead of failing the route', async () => {
  const home = await makeTempHome()
  try {
    const warnings = []
    const gateway = createSessionGateway({
      ctx: {
        get: (name) => (name === 'sessionController'
          ? { list: async () => { throw new Error('controller timed out') } }
          : name === 'sessionPersistence'
            ? { list: async () => { throw new Error('persistence timed out') } }
            : undefined),
      },
      paths: resolveDataPaths(home.root),
      logger: { warn: (...args) => warnings.push(args.join(' ')), error() {} },
    })
    assert.deepEqual(await gateway.list(), [])
    assert.ok(warnings.some((line) => line.includes('session list unavailable')))
  } finally {
    await home.cleanup()
  }
})

// The origin fence compares the authority literally. A proxy (or a shell) that
// rewrites `Host` to 127.0.0.1 while the page keeps `localhost` — or drops the
// header entirely — yields a 403 the user cannot explain, so the exact matrix
// is pinned here.
test('origin fence: loopback spellings, the desktop shell and a missing Host', () => {
  const verdict = (headers) => requestOriginVerdict(headers, { requireSameOrigin: true, allowNonLoopback: false, allowedHosts: [] })
  const ok = [
    { host: '127.0.0.1:1067', origin: 'http://127.0.0.1:1067' },
    { host: 'localhost:1067', origin: 'http://localhost:1067' },
    { host: '127.0.0.1:1067', origin: 'dsh-app://app' },
    { host: '127.0.0.1:1067' },
  ]
  for (const headers of ok) assert.equal(verdict(headers).ok, true, JSON.stringify(headers))
  const refused = [
    [{ host: '127.0.0.1:1067', origin: 'http://localhost:1067' }, 'E_FORBIDDEN_ORIGIN'],
    [{ host: 'localhost:1067', origin: 'http://127.0.0.1:1067' }, 'E_FORBIDDEN_ORIGIN'],
    [{ host: '127.0.0.1:1067', origin: 'http://127.0.0.1:1068' }, 'E_FORBIDDEN_ORIGIN'],
    [{ host: '127.0.0.1:1067', 'sec-fetch-site': 'cross-site', origin: 'http://127.0.0.1:1067' }, 'E_FORBIDDEN_ORIGIN'],
    [{ origin: 'http://127.0.0.1:1067' }, 'E_FORBIDDEN_HOST'],
  ]
  for (const [headers, code] of refused) {
    const result = verdict(headers)
    assert.equal(result.ok, false, JSON.stringify(headers))
    assert.equal(result.error.code, code, JSON.stringify(headers))
  }
})

// The desktop shell does NOT send the browser's header set: `forwardWebRequest`
// (app.asar `lib/main.js`) deletes `host`, `origin`, `cookie` and
// `sec-fetch-site`, re-sets Host from the target URL, and injects the
// Host-issued `dsh-auth-*` cookie. The Origin fence therefore never sees an
// Origin on that route — which is exactly why the two guards below must stay
// independent of it. This test pins the forwarder's header set as a fixture so
// a future change to either side cannot silently widen the route.
test('transport: the handler survives a real http.ServerResponse (status, headers, body)', async () => {
  // The fixture's `res` is a hand-rolled stub with statusCode/end and nothing
  // else, so a regression that depends on a real ServerResponse — a header,
  // `headersSent`, a streamed body — would pass every other test and break in
  // production. One loopback request through node:http closes that gap.
  const { createServer } = await import('node:http')
  const { ROUTE_PREFIX } = await import('../lib/host/api.js')
  const fixture = await makeFixture({ sessionIds: [S1] })
  const server = createServer(fixture.api.handler)
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    const base = `http://127.0.0.1:${port}${ROUTE_PREFIX}`
    const headers = { 'x-conversation-recycle-bin': '1' }
    const state = await fetch(`${base}/state`, { headers })
    assert.equal(state.status, 200)
    const stateBody = await state.json()
    assert.equal(stateBody.ok, true)
    assert.equal(typeof stateBody.state.version, 'string')
    assert.match(state.headers.get('content-type') ?? '', /application\/json/)
    const preview = await fetch(`${base}/preview`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionIds: [S1] }),
    })
    assert.equal(preview.status, 200)
    const previewBody = await preview.json()
    assert.equal(previewBody.preview.sessions.length, 1)
    // A missing private header is refused on the real transport too.
    const noHeader = await fetch(`${base}/state`)
    assert.equal(noHeader.status, 403)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await fixture.home.cleanup()
  }
})

test('boot: a stale fiber cleanup never removes the route a newer apply installed', async () => {
  // The Host's disposer is `table.delete(route.path)` — it deletes by PATH, not
  // by handle identity. Once a second apply() has replaced the route, the first
  // fiber's cleanup must be a no-op; otherwise the live route disappears and
  // every request 404s with no error anywhere.
  const home = await makeTempHome()
  const savedHome = process.env.DSH_HOME
  process.env.DSH_HOME = home.root
  try {
    const { apply, ROUTE_PREFIX } = await import('../lib/index.js')
    const routes = new Map()
    const webServer = {
      register({ kind, path, handler }) {
        if (routes.has(path)) throw new Error(`webserver: duplicate ${kind} route "${path}"`)
        routes.set(path, { kind, path, handler })
        return () => { routes.delete(path) }
      },
    }
    const makeCtx = (sink) => ({
      on: () => () => {},
      effect: (fn) => { sink.push(fn()) },
      webServer,
      get: () => undefined,
    })
    const first = []
    apply(makeCtx(first), {})
    assert.equal(routes.has(ROUTE_PREFIX), true)
    const second = []
    apply(makeCtx(second), {})
    assert.equal(routes.has(ROUTE_PREFIX), true, 'the second apply must not throw')
    // Out-of-order cleanup: the replaced fiber tears down AFTER the new one is live.
    for (const cleanup of first) cleanup()
    assert.equal(routes.has(ROUTE_PREFIX), true, 'a stale cleanup removed the live route')
    for (const cleanup of second) cleanup()
    assert.equal(routes.has(ROUTE_PREFIX), false, 'the live cleanup must still release the route')
  } finally {
    if (savedHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedHome
    await home.cleanup()
  }
})

test('boot: two app instances keep their own route slot', async () => {
  // A Cordis app hands every `apply` a NEW child Context, so keying the slot by
  // `ctx` would read one app's re-apply as two apps. 0.3.29 keyed it by nothing —
  // one process-wide slot — which meant the second app's apply disposed the first
  // app's route and archive hook, and the first app silently stopped filing
  // archived conversations with a single info line to explain it. The root
  // Context is the identity of "one app".
  const home = await makeTempHome()
  const savedHome = process.env.DSH_HOME
  process.env.DSH_HOME = home.root
  try {
    const { apply, ROUTE_PREFIX } = await import('../lib/index.js')
    const makeApp = () => {
      const routes = new Map()
      const root = { name: 'app-root' }
      const webServer = {
        register({ kind, path, handler }) {
          if (routes.has(path)) throw new Error(`webserver: duplicate ${kind} route "${path}"`)
          routes.set(path, { kind, path, handler })
          return () => { routes.delete(path) }
        },
      }
      return { routes, root, webServer }
    }
    const appA = makeApp()
    const appB = makeApp()
    const ctxFor = (app, sink) => ({
      root: app.root,
      on: () => () => {},
      effect: (fn) => { sink.push(fn()) },
      webServer: app.webServer,
      get: () => undefined,
    })
    const cleanupsA = []
    const cleanupsB = []
    apply(ctxFor(appA, cleanupsA), {})
    apply(ctxFor(appB, cleanupsB), {})
    assert.equal(appA.routes.has(ROUTE_PREFIX), true, 'the second app must not take over the first app route')
    assert.equal(appB.routes.has(ROUTE_PREFIX), true)
    for (const cleanup of cleanupsA) cleanup()
    assert.equal(appA.routes.has(ROUTE_PREFIX), false, 'app A must release its own route')
    assert.equal(appB.routes.has(ROUTE_PREFIX), true, 'app A cleanup removed app B route')
  } finally {
    if (savedHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedHome
    await home.cleanup()
  }
})

test('boot: a cordis >= 4 context publishes its root behind a symbol, not `ctx.root`', async () => {
  // Cordis 4 puts the root Context on `ctx[Symbol.for('cordis.root')]`. Reading
  // `ctx.root` on its proxy throws `cannot get property "root" without inject` —
  // DSH 0.3.0-rc.1 killed the plugin fiber exactly there, before the route was
  // registered. The slot lookup must use the symbol (and keep both reads guarded).
  const home = await makeTempHome()
  const savedHome = process.env.DSH_HOME
  process.env.DSH_HOME = home.root
  try {
    const { apply, ROUTE_PREFIX } = await import('../lib/index.js')
    const ROOT = Symbol.for('cordis.root')
    const makeApp = () => {
      const routes = new Map()
      const root = { name: 'app-root' }
      const webServer = {
        register({ kind, path, handler }) {
          if (routes.has(path)) throw new Error(`webserver: duplicate ${kind} route "${path}"`)
          routes.set(path, { kind, path, handler })
          return () => { routes.delete(path) }
        },
      }
      return { routes, root, webServer }
    }
    // The cordis 4 access guard: any undeclared non-symbol property throws.
    const guarded = (target) => new Proxy(target, {
      get(t, prop, receiver) {
        if (typeof prop === 'symbol' || Reflect.has(t, prop)) return Reflect.get(t, prop, receiver)
        throw new Error(`cannot get property "${String(prop)}" without inject`)
      },
    })
    const appA = makeApp()
    const appB = makeApp()
    const ctxFor = (app, sink) => guarded({
      [ROOT]: app.root,
      on: () => () => {},
      effect: (fn) => { sink.push(fn()) },
      webServer: app.webServer,
      get: () => undefined,
    })
    assert.throws(() => ctxFor(appA, []).root, /without inject/, 'the fixture must reproduce the cordis guard')
    const cleanupsA = []
    const cleanupsB = []
    apply(ctxFor(appA, cleanupsA), {})
    apply(ctxFor(appB, cleanupsB), {})
    assert.equal(appA.routes.has(ROUTE_PREFIX), true, 'the symbol root must reach the route registration')
    assert.equal(appB.routes.has(ROUTE_PREFIX), true, 'two app roots must keep separate slots')
    for (const cleanup of cleanupsA) cleanup()
    assert.equal(appA.routes.has(ROUTE_PREFIX), false, 'app A must release its own route')
    assert.equal(appB.routes.has(ROUTE_PREFIX), true, 'app A cleanup removed app B route')
  } finally {
    if (savedHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedHome
    await home.cleanup()
  }
})

test('desktop shell: the forwarder header set (no Origin) still reaches the route', async () => {
  const pool = { owner: { kind: 'owner' } }
  const connection = {
    requestRejection: () => undefined,
    admit: async () => ({ peer: { principal: pool.principal } }),
  }
  const fixture = await makeFixture({ connection, configOverrides: { requireOwnerPeer: true } })
  try {
    pool.principal = { kind: 'owner' }
    const forwarded = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: {
        // Deleted by the forwarder:
        origin: undefined,
        'sec-fetch-site': undefined,
        // Re-set by `fetch` from the Host URL, then kept:
        cookie: 'dsh-auth-desktop=token',
      },
    })
    assert.equal(forwarded.status, 200, `unexpected ${forwarded.status}: ${forwarded.raw}`)
    assert.equal(forwarded.body.ok, true)

    // A missing Origin must not be read as "no principal to check". The read
    // routes stay open for an authenticated principal even with the owner gate
    // on (config.schema.json: the gate covers DESTRUCTIVE routes — refusing
    // reads turned a downgrade into a blank panel). The gate itself is exercised
    // on `/delete` in the owner-only tests below.
    pool.principal = { kind: 'share-viewer' }
    const readAsForeignPrincipal = await call(fixture.api, '/state', {
      method: 'GET',
      headers: { origin: undefined, 'sec-fetch-site': undefined, cookie: 'dsh-auth-desktop=token' },
    })
    assert.equal(readAsForeignPrincipal.status, 200)

    // And the plugin's own request header is still required on that route:
    // dropping Origin must not turn a cross-process request into a pass.
    pool.principal = { kind: 'owner' }
    const noPluginHeader = await call(fixture.api, '/preview', {
      body: { sessionIds: [S1] },
      headers: {
        origin: undefined,
        'sec-fetch-site': undefined,
        'x-conversation-recycle-bin': undefined,
        cookie: 'dsh-auth-desktop=token',
      },
    })
    assert.equal(noPluginHeader.status, 403)
    assert.equal(noPluginHeader.body.error.code, 'E_FORBIDDEN_ORIGIN')
  } finally {
    await fixture.home.cleanup()
  }
})

// Memory files whose bundle was never written are unrecoverable: the list must
// say so, and the discard route must accept the forced (phrase-confirmed) exit
// that the panel then offers.
test('trash: stranded memory files offer, and accept, the forced discard', async () => {
  const fixture = await makeFixture()
  try {
    const trashId = `strand-${Date.now().toString(36)}`
    const entryDir = join(fixture.paths.trashDir, trashId)
    await mkdir(join(entryDir, 'memory', 'md', 'files'), { recursive: true })
    await writeFile(join(entryDir, 'memory', 'md', 'files', 'n1.content'), 'body', 'utf8')
    await writeFile(join(entryDir, 'memory', 'md', 'ORPHANED.json'), '{"format":1}', 'utf8')
    await writeFile(join(entryDir, 'manifest.json'), JSON.stringify({
      format: 1,
      trashId,
      sessionId: S1,
      title: 'stranded memory',
      mode: 'hard',
      includeMemory: true,
      deletedAt: Date.now(),
      createdAt: Date.now(),
      status: 'failed',
      sessionLog: null,
      catalog: null,
      memory: { adapters: [], total: 0 },
    }), 'utf8')

    const listed = await call(fixture.api, '/trash', { method: 'GET' })
    const row = [...(listed.body.trash ?? []), ...(listed.body.incomplete ?? [])].find((item) => item.trashId === trashId)
    assert.ok(row !== undefined, 'the entry must be listed')
    assert.equal(row.capabilities.strandedMemory, true)
    assert.equal(row.capabilities.canForceDiscard, true)

    const withoutForce = await call(fixture.api, '/trash/discard', { body: { trashId, confirmToken: await trashToken(fixture.api, trashId, 'discard'), confirmPhrase: 'DELETE' } })
    assert.equal(withoutForce.status, 409)
    assert.equal(await pathExists(entryDir), true)

    const forced = await call(fixture.api, '/trash/discard', { body: { trashId, confirmToken: await trashToken(fixture.api, trashId, 'discard'), confirmPhrase: 'delete', force: true } })
    assert.equal(forced.status, 200)
    assert.equal(await pathExists(entryDir), false)
  } finally {
    await fixture.home.cleanup()
  }
})

test('state: a missing memory store reports its stable reason, never a raw path', async () => {
  // `/state` is a SUCCESS response and the one route that can be read without a
  // connection fence. A store that was never installed used to surface its raw
  // ENOENT message (absolute `_index.json` path) here and in the dialog. It is
  // now the stable `no-memory-store` key the Client localizes (issue #2).
  const fixture = await makeFixture({
    configOverrides: {
      memory: {
        enabled: true,
        adapters: ['generic-json'],
        generic: { indexFile: 'C:\\Users\\someone\\.dsh\\storages\\nodes.json', rootDir: 'C:\\Users\\someone\\.dsh\\storages' },
      },
    },
  })
  try {
    const result = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(result.status, 200)
    const state = result.body.state ?? {}
    const reason = String(state.memory?.adapters?.[0]?.reason ?? '')
    assert.equal(reason, 'no-memory-store')
    assert.ok(!reason.includes('someone'), `adapter reason not redacted: ${reason}`)
    assert.equal(typeof state.diagnostics, 'object', `state keys: ${Object.keys(state).join(',')}`)
  } finally {
    await fixture.home.cleanup()
  }
})

test('preview: adapter diagnostics are redacted before they cross HTTP', async () => {
  // `/preview` is a SUCCESS response too. A store that EXISTS but is broken
  // (here: malformed JSON) keeps its real diagnostic message, which names the
  // index file; both `adapters[].reason` and `stores[].reason` must arrive
  // redacted. (A merely MISSING store is the stable `no-memory-store` key now,
  // so it no longer exercises the path redactor — this fixture does.)
  const brokenDir = join(process.cwd(), 'test', '.tmp', `preview-redact-someone-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`)
  await mkdir(brokenDir, { recursive: true })
  try {
    const indexFile = join(brokenDir, 'nodes.json')
    await writeFile(indexFile, '{ not valid json', 'utf8')
    const fixture = await makeFixture({
      configOverrides: {
        memory: {
          enabled: true,
          adapters: ['generic-json'],
          generic: { indexFile, rootDir: brokenDir },
        },
      },
    })
    try {
      const result = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: true, mode: 'soft' } })
      assert.equal(result.status, 200)
      const memory = result.body.preview.memory
      const reasons = [...(memory.adapters ?? []), ...(memory.stores ?? [])]
        .map((item) => String(item.reason ?? ''))
        .filter((reason) => reason !== '')
      assert.ok(reasons.some((reason) => reason.includes('nodes.json')), `expected an unavailable-store reason, got: ${reasons.join(' | ')}`)
      for (const reason of reasons) {
        assert.ok(!reason.includes('someone'), `adapter reason not redacted: ${reason}`)
      }
    } finally {
      await fixture.home.cleanup()
    }
  } finally {
    await rm(brokenDir, { recursive: true, force: true })
  }
})

test('redact: a network URL survives, a host path still shortens', async () => {
  const { redactDetails } = await import('../lib/core/redact.js')
  // The drive-letter rule used to eat the `p:/` inside a scheme, so a
  // cross-origin rejection reported `details.origin = "httevil.example"` and a
  // diagnostic link came back as `httpb`. The URL is the one field an operator
  // can act on, so it must pass through untouched.
  assert.equal(redactDetails({ origin: 'http://evil.example' }).origin, 'http://evil.example')
  assert.equal(redactDetails({ message: 'see https://example.com/docs/a/b' }).message, 'see https://example.com/docs/a/b')
  assert.equal(
    redactDetails({ message: 'http://127.0.0.1:6108/conversation-recycle-bin/api/state' }).message,
    'http://127.0.0.1:6108/conversation-recycle-bin/api/state',
  )
  // …while every path shape still loses its directories.
  assert.equal(redactDetails({ path: 'C:\\Users\\a\\.dsh\\index.json' }).path, 'index.json')
  assert.equal(redactDetails({ message: 'ENOENT C:\\Users\\a\\b.txt' }).message, 'ENOENT b.txt')
  assert.equal(redactDetails({ message: '//server/share/a/b.txt' }).message, 'b.txt')
  assert.equal(redactDetails({ message: 'file:///C:/Users/a/secret.txt' }).message, 'file:///secret.txt')
})

test('preview: a SUCCESS response never carries the workspace path', async () => {
  const fixture = await makeFixture({ sessionIds: [S1] })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1] } })
    assert.equal(preview.status, 200)
    const item = preview.body.preview.sessions[0]
    // `/preview` is a success response, so it never passes through
    // `redactDetails`; the absolute `workspace.path` used to ride along with
    // it and leak the operator's directory layout. The Client groups by id and
    // title only.
    assert.ok(item.workspace, 'the workspace must still be described')
    assert.equal('path' in item.workspace, false, 'workspace.path must not cross the wire')
    assert.ok(item.workspace.id, 'the Client groups by id')
  } finally {
    await fixture.home.cleanup()
  }
})

test('security: requireOwnerPeer refuses a non-owner peer on a destructive route', async () => {
  // `share-viewer` is the only non-owner principal kind the installed Host
  // actually declares (dsh-experimental-liveshare viewer-principal.ts). It never
  // reaches an HTTP route on 0.2.2-rc.5 — which is precisely why the gate cannot
  // isolate a second holder of the browser cookie: `admit()` only ever yields
  // `{ kind: 'owner' }`. Claiming otherwise is a contract defect, not a missing
  // test. This case pins the gate's behaviour on the routes it does guard.
  const nonOwner = { requestRejection: () => undefined, admit: () => ({ peer: { principal: { kind: 'share-viewer' } } }) }
  const fixture = await makeFixture({ connection: nonOwner, configOverrides: { requireOwnerPeer: true } })
  try {
    // Reads stay open: an owner gate that also refuses `/state` shows the user a
    // blank panel with no explanation instead of a permission error.
    const state = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(state.status, 200)
    // The destructive route refuses, and it refuses before any token is spent.
    const deleted = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: 'unspent' },
    })
    assert.equal(deleted.status, 403)
    assert.equal(deleted.body.error.code, 'E_FORBIDDEN_PRINCIPAL')
  } finally {
    await fixture.home.cleanup()
  }
})

test('security: requireOwnerPeer admits the owner on a destructive route', async () => {
  const owner = { requestRejection: () => undefined, admit: async () => ({ peer: { principal: { kind: 'owner' } } }) }
  const fixture = await makeFixture({ connection: owner, configOverrides: { requireOwnerPeer: true } })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    const result = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: preview.body.preview.confirmation.token },
    })
    assert.equal(result.status, 200, `unexpected ${result.status}: ${result.raw}`)
  } finally {
    await fixture.home.cleanup()
  }
})

test('security: a Host that accepts remote authorities refuses destructive routes unless trusted', async () => {
  // On rc.5 `admit()` cannot separate a proxied peer from the owner, so the
  // plugin must not advertise owner-only isolation on such a Host.
  const owner = { requestRejection: () => undefined, admit: async () => ({ peer: { principal: { kind: 'owner' } } }), allowsRemoteAuthorities: true }
  const fixture = await makeFixture({ connection: owner, configOverrides: { requireOwnerPeer: true } })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    const refused = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: preview.body.preview.confirmation.token },
    })
    assert.equal(refused.status, 403)
    assert.equal(refused.body.error.code, 'E_FORBIDDEN_PRINCIPAL')
    assert.match(refused.body.error.message, /trustProxiedDeployment/)
    // Reads are still available, so the panel can explain itself.
    assert.equal((await call(fixture.api, '/state', { method: 'GET' })).status, 200)
  } finally {
    await fixture.home.cleanup()
  }

  // The operator's explicit opt-in restores the route.
  const trusted = await makeFixture({
    connection: { requestRejection: () => undefined, admit: async () => ({ peer: { principal: { kind: 'owner' } } }), allowsRemoteAuthorities: true },
    configOverrides: { requireOwnerPeer: true, trustProxiedDeployment: true },
  })
  try {
    const preview = await call(trusted.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    const ok = await call(trusted.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: preview.body.preview.confirmation.token },
    })
    assert.equal(ok.status, 200, `unexpected ${ok.status}: ${ok.raw}`)
  } finally {
    await trusted.home.cleanup()
  }
})

test('security: both PeerAdmission shapes report the principal (host contract regression)', async () => {
  // The Host resolves `admit()` to `PeerAdmission = { peer: PeerScope } | { rejection }`
  // (dsh-client-connection src/rpc.ts, rpc-host.ts:129-137). This plugin used to
  // read `admission.principal` — one level too high — so the owner-only gate
  // answered 503 to EVERY request, the owner included, the moment it was turned
  // on. The flattened shape stays accepted for adapters that hand the scope
  // through directly.
  for (const admission of [{ peer: { principal: { kind: 'owner' } } }, { principal: { kind: 'owner' } }]) {
    const connection = { requestRejection: () => undefined, admit: async () => admission }
    const fixture = await makeFixture({ connection, configOverrides: { requireOwnerPeer: true } })
    try {
      // Asserted on a destructive route: the gate must admit the owner where it
      // actually guards, not merely fail to block a read.
      const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
      const result = await call(fixture.api, '/delete', {
        body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: preview.body.preview.confirmation.token },
      })
      assert.equal(result.status, 200, `unexpected ${result.status} for ${JSON.stringify(admission)}`)
    } finally {
      await fixture.home.cleanup()
    }
  }
})

test('security: requireOwnerPeer fails closed when the principal is unknown', async () => {
  // A connection layer that cannot report a principal must refuse: "I cannot
  // tell who you are" is not permission to delete. The gate is checked on a
  // destructive route because read routes deliberately stay open.
  const opaque = { requestRejection: () => undefined }
  const fixture = await makeFixture({ connection: opaque, configOverrides: { requireOwnerPeer: true } })
  try {
    const result = await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: 'unspent' },
    })
    assert.equal(result.status, 503)
    assert.equal(result.body.error.code, 'E_PEER_UNKNOWN')
  } finally {
    await fixture.home.cleanup()
  }
})

test('security: requireOwnerPeer stays out of the way when it is off (default)', async () => {
  const nonOwner = { requestRejection: () => undefined, admit: () => ({ peer: { principal: { kind: 'guest' } } }) }
  const fixture = await makeFixture({ connection: nonOwner })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    assert.equal(preview.status, 200, 'default behaviour must not change')
  } finally {
    await fixture.home.cleanup()
  }
})

/* ================================================================== *
 * Archive → recycle bin
 *
 * The listeners are dispatched by the Host from INSIDE its own archive
 * operation, so the fixture has to model that: `makeArchiveBus()` is the same
 * `ctx.on` surface `lib/index.js` uses, and `fire()` plays the publisher.
 * ================================================================== */

function makeArchiveBus() {
  const listeners = { archived: new Set(), unarchiving: new Set() }
  const setFor = (event) => (event === 'workspace/session-archived'
    ? listeners.archived
    : event === 'workspace/session-unarchiving'
      ? listeners.unarchiving
      : null)
  return {
    listeners,
    ctxExtra: {
      on: (event, listener) => {
        const set = setFor(event)
        if (set === null) return () => {}
        set.add(listener)
        return () => set.delete(listener)
      },
    },
    fire(name, sessionId) {
      const set = name === 'archived' ? listeners.archived : listeners.unarchiving
      for (const listener of set) listener({ sessionId })
    },
  }
}

/**
 * Let the `setImmediate`-scheduled automatic pass run to completion.
 *
 * Real time, not microtasks: that pass takes the cross-process file lock and
 * writes a manifest, so it needs actual I/O ticks (a bare `setImmediate` loop
 * only drains microtasks and asserted against a half-finished chain).
 */
async function flushScheduled(predicate = null, { settleMs = 800, timeoutMs = 5000 } = {}) {
  const started = Date.now()
  const deadline = started + timeoutMs
  // A fixed tick budget was the wrong unit. The scheduled pass takes the
  // cross-process file lock and writes a manifest, so its wall time depends on
  // disk I/O, not on how many `setTimeout(5)` slices it got: the suite passed
  // on an idle machine and failed with `0 !== 1` on a loaded one. Callers that
  // know what they are waiting for pass a predicate and return as soon as it
  // holds; the rest settle for a generous quiet window.
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    const elapsed = Date.now() - started
    if (predicate === null) {
      if (elapsed >= settleMs) return
    } else if (elapsed >= 40 && (await predicate())) {
      return
    }
    if (Date.now() >= deadline) return
  }
}

/**
 * Keep the fixture's two views of "archived" in sync, like the real Host.
 *
 * The gateway decides from `storages/workspace.json` (cached for 1.5 s) while the
 * catalog mutates the in-memory registry object; on a real Host both are the same
 * fact. Patching the fake's two mutators means every later call — including the
 * plugin's own `unarchiveSession` during a restore — updates both, so a test can
 * assert on either without inventing a fake-only rule.
 */
function syncLedger(fixture) {
  const registry = fixture.workspaceRegistry
  if (registry.__ledgerSynced === true) return
  const writeArchived = async (sessionId, archived) => {
    const file = fixture.paths.workspaceFile
    let document = {}
    try {
      document = JSON.parse(await readFile(file, 'utf8'))
    } catch {
      // first write
    }
    document.global = document.global ?? {}
    const current = Array.isArray(document.global.archivedSessionIds) ? document.global.archivedSessionIds : []
    document.global.archivedSessionIds = archived
      ? [...new Set([...current, sessionId])]
      : current.filter((id) => id !== sessionId)
    await writeFile(file, JSON.stringify(document), 'utf8')
    fixture.api.handler_services.gateway.invalidate()
  }
  const archive = registry.archiveSession.bind(registry)
  const unarchive = registry.unarchiveSession.bind(registry)
  registry.archiveSession = async (sessionId, options) => {
    const result = await archive(sessionId, options)
    await writeArchived(sessionId, true)
    return result
  }
  registry.unarchiveSession = async (sessionId) => {
    const result = await unarchive(sessionId)
    await writeArchived(sessionId, false)
    return result
  }
  registry.__ledgerSynced = true
}

async function markArchived(fixture, sessionId) {
  syncLedger(fixture)
  await fixture.workspaceRegistry.archiveSession(sessionId)
}

async function markUnarchived(fixture, sessionId) {
  syncLedger(fixture)
  await fixture.workspaceRegistry.unarchiveSession(sessionId)
}

async function makeAutoFixture(options = {}) {
  const bus = makeArchiveBus()
  const fixture = await makeFixture({
    ...options,
    ctxExtra: { ...(options.ctxExtra ?? {}), ...bus.ctxExtra },
    archiveHookAvailable: true,
  })
  // The subscription itself lives in `lib/index.js#apply`, so the fixture wires
  // it exactly the same way — through `registerArchiveHook` — instead of calling
  // the api's entry points directly. A test that skipped this would prove the
  // delete works while the wiring that triggers it was never exercised.
  const { registerArchiveHook } = await import('../lib/host/archive-hook.js')
  const hook = registerArchiveHook({
    ctx: { on: bus.ctxExtra.on },
    onArchived: (sessionId) => fixture.api.autoTrashOnArchive(sessionId),
    onUnarchiving: (sessionId) => fixture.api.cancelAutoArchive(sessionId),
    logger: { warn: (...args) => fixture.logLines.push(`HOOK ${args.join(' ')}`), error() {} },
  })
  assert.equal(hook.available, true, 'the fixture must expose the event bus')
  return { ...fixture, bus, hook }
}

test('auto: an unanswered prompt reports off everywhere and moves nothing', async () => {
  const fixture = await makeAutoFixture()
  try {
    const state = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(state.status, 200)
    const auto = state.body.state.autoArchive
    assert.equal(auto.state, 'unasked')
    assert.equal(auto.effective, 'off')
    assert.equal(auto.reason, 'unasked')
    assert.equal(auto.promptPending, true)
    assert.equal(auto.hookAvailable, true)
    assert.equal(auto.configured, true)
    assert.equal(auto.retentionDays, 30)

    // The Host archives S1 and publishes the event. Nothing may be filed.
    await markArchived(fixture, S1)
    fixture.bus.fire('archived', S1)
    await flushScheduled()
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 0)
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: the one-time answer is stored by the Host and ends the prompt', async () => {
  const fixture = await makeAutoFixture()
  try {
    const ack = await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    assert.equal(ack.status, 200)
    assert.equal(ack.body.autoArchive.state, 'on')
    assert.equal(ack.body.autoArchive.effective, 'on')
    assert.equal(ack.body.autoArchive.promptPending, false)
    assert.equal(typeof ack.body.autoArchive.decidedAt, 'number')

    // Durable: a second read (another browser, another Host) sees the answer.
    const stored = JSON.parse(await readFile(join(fixture.paths.dataDir, 'auto-archive.json'), 'utf8'))
    assert.equal(stored.state, 'on')
    assert.equal(stored.ackedVersion, JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version)

    const state = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(state.body.state.autoArchive.effective, 'on')
    assert.equal(state.body.state.autoArchive.promptPending, false)
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: the answer is reachable while deletion is disabled, and deletes nothing', async () => {
  // With `enabled: false` every POST answers 503 except `/feedback`; the prompt
  // could otherwise never be answered. The ack route only writes the state file.
  const fixture = await makeAutoFixture({ configOverrides: { enabled: false } })
  try {
    const blocked = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    assert.equal(blocked.status, 503)
    const ack = await call(fixture.api, '/archive-auto/ack', { body: { decision: 'off' } })
    assert.equal(ack.status, 200)
    assert.equal(ack.body.autoArchive.state, 'off')
    // Still disabled afterwards: answering the question is not a way in.
    const stillBlocked = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    assert.equal(stillBlocked.status, 503)
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: an operator veto wins over a stored "on"', async () => {
  const fixture = await makeAutoFixture({ configOverrides: { autoArchive: { enabled: false } } })
  try {
    const state = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(state.body.state.autoArchive.configured, false)
    assert.equal(state.body.state.autoArchive.effective, 'off')
    assert.equal(state.body.state.autoArchive.reason, 'config-disabled')
    // No prompt either: asking a question whose answer cannot take effect is
    // exactly the kind of noise that trains people to dismiss dialogs.
    assert.equal(state.body.state.autoArchive.promptPending, false)
    // And the route refuses, so a hand-written POST cannot arm it.
    const ack = await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    assert.equal(ack.status, 503)
    assert.equal(ack.body.error.code, 'E_DISABLED')
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: archiving files exactly one entry, with no memory and soft mode', async () => {
  const fixture = await makeAutoFixture()
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    // S1 has 2 memory entries in the fixture: the automatic entry must not
    // touch them (product rule: deleting these conversations never deletes
    // memory).
    await markArchived(fixture, S1)
    fixture.bus.fire('archived', S1)
    await flushScheduled()

    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 1, `one archive must produce one entry; logs=${fixture.logLines.join(' | ')}`)
    const entry = trash.body.entries[0]
    assert.equal(entry.sessionId, S1)
    assert.equal(entry.origin, 'auto-archive')
    assert.equal(entry.mode, 'soft')
    assert.equal(entry.includeMemory, false)
    assert.equal(entry.memory, 0)
    // An automatic entry is never purged by the sweep, so it carries no
    // deadline: `hold` says why, and the countdown fields stay null. (Before
    // 0.3.26 this asserted daysLeft === 30 while the janitor never retired
    // the row — a countdown the Host had already decided not to keep.)
    assert.equal(entry.hold, 'auto-archive')
    assert.equal(entry.daysLeft, null)
    assert.equal(entry.expiresAt, null)

    // Memory is untouched on disk.
    const indexFile = join(fixture.home.root, '.dsh-memory', 'data', 'mdcg', '_index.json')
    const nodes = JSON.parse(await readFile(indexFile, 'utf8')).nodes
    assert.equal(Object.values(nodes).filter((node) => node.session === S1).length, 2)

    // The audit record is attributed to the autonomous path, and drops the title.
    const audit = await call(fixture.api, '/audit?limit=20', { method: 'GET' })
    const record = audit.body.records.find((item) => item.action === 'delete' && item.sessionId === S1)
    assert.equal(record.actor, 'system:archive-auto')
    assert.equal(record.source, 'auto-archive')
    assert.equal(record.title, null)
    assert.equal(record.origin, 'auto-archive')
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: at-least-once delivery never files a second entry', async () => {
  const fixture = await makeAutoFixture()
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    // The Host may dispatch the event more than once (retry, a replayed
    // operation, two Hosts sharing one DSH_HOME). All of them must collapse.
    fixture.bus.fire('archived', S1)
    fixture.bus.fire('archived', S1)
    fixture.bus.fire('archived', S1)
    await flushScheduled(async () => (await call(fixture.api, '/trash', { method: 'GET' })).body.entries.length === 1)
    fixture.bus.fire('archived', S1)
    await flushScheduled()

    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 1)
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: the archive listener returns synchronously (the registry-queue deadlock guard)', async () => {
  const fixture = await makeAutoFixture()
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    // The Host awaits its listeners from INSIDE `archiveSession`'s operation.
    // If a listener awaited the deletion (which touches the catalog), that
    // operation would be waiting for work queued behind itself: a permanent
    // registry deadlock. Model it exactly.
    let settled = false
    const operation = (async () => {
      const results = []
      for (const listener of fixture.bus.listeners.archived) results.push(listener({ sessionId: S1 }))
      return Promise.all(results)
    })().then(() => { settled = true })

    await operation
    assert.equal(settled, true, 'the archive operation must finish without waiting for the entry')
    // The entry is filed on a later tick, not inside the Host's operation.
    const before = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(before.body.entries.length, 0)
    await flushScheduled()
    const after = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(after.body.entries.length, 1)
  } finally {
    await fixture.home.cleanup()
  }
})

test('archive hook: a listener that returns a promise is recorded, not just logged', async () => {
  const { registerArchiveHook } = await import('../lib/host/archive-hook.js')
  const listeners = new Map()
  const ctx = {
    on: (event, listener) => {
      listeners.set(event, listener)
      return () => listeners.delete(event)
    },
  }
  const quiet = { warn() {}, error() {} }
  // A promise-returning handler IS the registry deadlock: it still runs, so the
  // mistake is invisible at runtime. It has to be assertable in a gate, not
  // merely mentioned in a log line.
  const hook = registerArchiveHook({ ctx, onArchived: async () => {}, onUnarchiving: () => {}, logger: quiet })
  assert.equal(hook.available, true)
  listeners.get('workspace/session-archived')({ sessionId: S1 })
  assert.equal(hook.violations.length, 1)
  assert.equal(hook.violations[0].event, 'workspace/session-archived')
  // A synchronous handler keeps the list empty, so the assertion is not vacuous.
  const clean = registerArchiveHook({ ctx, onArchived: () => {}, onUnarchiving: () => {}, logger: quiet })
  listeners.get('workspace/session-archived')({ sessionId: S1 })
  assert.equal(clean.violations.length, 0)
})

test('auto: un-archiving before the entry exists cancels it', async () => {
  const fixture = await makeAutoFixture()
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    fixture.bus.fire('archived', S1)
    // The user brings it back in the same tick: nothing may be filed.
    await markUnarchived(fixture, S1)
    fixture.bus.fire('unarchiving', S1)
    await flushScheduled()
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 0)
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: un-archiving an entry that already exists stops the countdown without deleting it', async () => {
  const fixture = await makeAutoFixture()
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    fixture.bus.fire('archived', S1)
    await flushScheduled()

    // Now the user unarchives it. The entry stays (it is the audit trail of what
    // happened) but the sweep refuses to purge it, so the row must stop
    // advertising a deadline it will not keep.
    await markUnarchived(fixture, S1)
    fixture.bus.fire('unarchiving', S1)
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 1)
    assert.equal(trash.body.entries[0].revived, true)
    assert.equal(trash.body.entries[0].daysLeft, null)
    assert.equal(trash.body.entries[0].expiresAt, null)

    // And the sweep leaves it alone, for the same reason it always did.
    const swept = await fixture.api.__test.sweepExpiredTrash({ force: true })
    assert.equal(swept.purged.length, 0)
    const stillThere = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(stillThere.body.entries.length, 1)
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: restoring an archive-filed entry really brings the conversation back', async () => {
  const fixture = await makeAutoFixture()
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    fixture.bus.fire('archived', S1)
    await flushScheduled()
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    const trashId = trash.body.entries[0].trashId

    // The entry's snapshot says `archived: true` (that is how the conversation
    // was filed). Replaying it verbatim used to report success while the row
    // stayed hidden, which the user reads as data loss.
    const restored = await call(fixture.api, '/trash/restore', { body: { trashId } })
    assert.equal(restored.status, 200)
    assert.equal(fixture.workspaceRegistry.archivedSessionIds.includes(S1), false)
    const after = await call(fixture.api, '/sessions', { method: 'GET' })
    assert.equal(after.body.sessions.find((session) => session.id === S1).archived, false)
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: a protected conversation is refused and the refusal is audited', async () => {
  const fixture = await makeAutoFixture({ configOverrides: { protectedSessionIds: [S1] } })
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    fixture.bus.fire('archived', S1)
    await flushScheduled()
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 0)
    const audit = await call(fixture.api, '/audit?limit=20', { method: 'GET' })
    const skip = audit.body.records.find((item) => item.action === 'auto-archive-skip')
    assert.equal(skip.code, 'E_POLICY_PROTECTED')
    assert.equal(skip.actor, 'system:archive-auto')
    assert.equal(skip.title, null)
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: an entry holding memory is never purged (E_MEMORY_GUARD)', async () => {
  const fixture = await makeAutoFixture()
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    fixture.bus.fire('archived', S1)
    await flushScheduled()
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    const trashId = trash.body.entries[0].trashId

    // Simulate the one thing that must never happen: an automatic entry that
    // carries memory (a hand-edited manifest, or a caller that bypassed the
    // origin guard). Purging would delete the directory and the only copy with it.
    const manifestPath = join(fixture.paths.trashDir, trashId, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.includeMemory = true
    manifest.memory = { adapters: [{ id: 'lingshu', count: 2 }], total: 2, protected: 0, skipped: [] }
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')

    const purged = await call(fixture.api, '/trash/purge', { body: { trashId, confirmToken: await trashToken(fixture.api, trashId, 'purge'), confirmPhrase: 'DELETE' } })
    assert.equal(purged.status, 409)
    assert.equal(purged.body.error.code, 'E_MEMORY_GUARD')
    // Nothing was removed.
    assert.equal(await pathExists(manifestPath), true)
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: the cascade refuses to create an automatic entry with memory', async () => {
  const fixture = await makeAutoFixture()
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    const session = await fixture.api.handler_services.gateway.inspect(S1)
    // The automatic path itself always passes `includeMemory: false`. A caller
    // that tries otherwise is a bug, and an exception is the only honest answer:
    // silently ignoring the flag would let a mis-wired call site look correct
    // while changing what "never deletes memory" means.
    const { performSessionDelete } = await import('../lib/core/cascade.js')
    await assert.rejects(
      () => performSessionDelete({
        session,
        mode: 'soft',
        includeMemory: true,
        ops: {
          memory: { exportForSession: async () => ({ total: 0, adapters: [], protected: 0, skipped: [] }), restoreEntry: async () => {} },
          sessionLog: { moveToTrash: async () => null, restoreEntry: async () => {} },
          catalog: { capture: async () => ({}), remove: async () => async () => {}, restore: async () => async () => {} },
        },
        trash: fixture.api.handler_services.trash,
        audit: { append: async () => {} },
        config: fixture.config,
        origin: 'auto-archive',
      }),
      (error) => error.code === 'E_MEMORY_GUARD',
    )
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: automatic filing does not spend the user delete budget', async () => {
  const fixture = await makeAutoFixture({ configOverrides: { maxDeletesPerMinute: 1 } })
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    fixture.bus.fire('archived', S1)
    await flushScheduled(async () => (await call(fixture.api, '/trash', { method: 'GET' })).body.entries.length === 1)
    // With the shared limiter one automatic entry spent the whole per-minute
    // budget, so the human's next deletion answered 429 for a deletion they
    // never asked for. Automatic filing is bounded by the archive event rate
    // and audited under `source: auto-archive`, so it must not touch the
    // interactive budget.
    const state = await call(fixture.api, '/state', { method: 'GET' })
    assert.equal(state.body.state.limits.rate.used, 0)
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: a held entry advertises no countdown in /trash', async () => {
  const fixture = await makeAutoFixture()
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    fixture.bus.fire('archived', S1)
    await flushScheduled(async () => (await call(fixture.api, '/trash', { method: 'GET' })).body.entries.length === 1)
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    const entry = trash.body.entries[0]
    // The sweep never retires an automatic entry, so a countdown here would be a
    // promise the Host has already decided not to keep — the same lie 0.3.24
    // fixed in the other direction.
    assert.equal(entry.hold, 'auto-archive')
    assert.equal(entry.daysLeft, null)
    assert.equal(entry.expiresAt, null)
  } finally {
    await fixture.home.cleanup()
  }
})

test('trash: a user entry still carries its countdown', async () => {
  const fixture = await makeFixture({ sessionIds: [S1] })
  try {
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1] } })
    const token = preview.body.preview.confirmation.token
    await call(fixture.api, '/delete', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: token } })
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    const entry = trash.body.entries[0]
    // The hold applies to archived entries only; a user deletion keeps its
    // retention promise (and this assertion is what proves the two differ).
    assert.equal(entry.hold, null)
    assert.notEqual(entry.daysLeft, null)
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: turning the switch off stops new entries and retention never purges the old ones', async () => {
  const fixture = await makeAutoFixture()
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    fixture.bus.fire('archived', S1)
    await flushScheduled(async () => (await call(fixture.api, '/trash', { method: 'GET' })).body.entries.length === 1)
    const first = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(first.body.entries.length, 1)

    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'off' } })
    // A NEW archive after the switch is off files nothing…
    await markArchived(fixture, S2)
    fixture.bus.fire('archived', S2)
    await flushScheduled()
    const second = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(second.body.entries.length, 1)
    assert.equal(second.body.entries[0].sessionId, S1)
    // …and the entry already in the bin is NOT purgeable by the janitor. The
    // Host's archive contract is "hide the conversation, keep the log", so an
    // automatic entry may only leave the bin when the USER purges it by hand.
    // An unattended 30-day delete here turned a reversible sidebar action into
    // permanent data loss — and on this deployment the archived set is not
    // small.
    const trashId = second.body.entries[0].trashId
    const manifestPath = join(fixture.paths.trashDir, trashId, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.deletedAt = Date.now() - 31 * 86_400_000
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
    const swept = await fixture.api.__test.sweepExpiredTrash({ force: true })
    assert.equal(swept.purged.length, 0)
    assert.deepEqual(swept.deferred, [trashId])
    const still = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(still.body.entries.length, 1)
    // The user's own purge is the only exit for an automatic entry, and it must
    // still work.
    const purged = await call(fixture.api, '/trash/purge', { body: { trashId, confirmToken: await trashToken(fixture.api, trashId, 'purge'), confirmPhrase: 'DELETE' } })
    assert.equal(purged.status, 200)
  } finally {
    await fixture.home.cleanup()
  }
})

test('retention: a forward clock jump only advances the high-water mark', async () => {
  let fakeNow = Date.UTC(2026, 0, 1, 12, 0, 0)
  const fixture = await makeFixture({ clock: () => fakeNow, sessionIds: [S1] })
  const { performSessionDelete } = await import('../lib/core/cascade.js')
  try {
    // The sweep only retires a SOFT entry while its session is still archived
    // (a revived conversation is a human decision, not a race to win).
    await markArchived(fixture, S1)
    const session = await fixture.api.handler_services.gateway.inspect(S1)
    const outcomes = []
    for (const mode of ['soft']) {
      outcomes.push(await performSessionDelete({
        session,
        mode,
        includeMemory: false,
        ops: {
          memory: { exportForSession: async () => ({ total: 0, adapters: [], protected: 0, skipped: [] }), restoreEntry: async () => {} },
          sessionLog: { moveToTrash: async () => null, restoreEntry: async () => {} },
          catalog: { capture: async () => ({ sessionId: S1 }), remove: async () => async () => {} },
        },
        trash: fixture.api.handler_services.trash,
        audit: { append: async () => {} },
        config: fixture.config,
        now: () => fakeNow,
      }))
    }
    assert.equal(outcomes.length, 1)

    // A first sweep establishes the process's high-water mark.
    const first = await fixture.api.__test.sweepExpiredTrash({ force: true })
    assert.equal(first.purged.length, 0)

    // The wall clock jumps 400 days (NTP correction, restored snapshot, someone
    // setting it). Every entry now looks expired; destroying them all would be
    // an irreversible answer to a clock bug.
    fakeNow += 400 * 86_400_000
    const jumped = await fixture.api.__test.sweepExpiredTrash({ force: true })
    assert.equal(jumped.clockJump, true)
    assert.equal(jumped.purged.length, 0)
    const after = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(after.body.entries.length, 1, 'the entry must survive the jump')

    // Six hours later the sweep is back to normal and the (now genuinely old)
    // entry is retired.
    fakeNow += 6 * 3_600_000
    const normal = await fixture.api.__test.sweepExpiredTrash({ force: true })
    assert.equal(normal.clockJump, undefined)
    assert.equal(normal.purged.length, 1)
  } finally {
    await fixture.home.cleanup()
  }
})

/* ================================================================== *
 * Regressions from the v0.3.24-v0.3.26 audit
 *
 * Every case here corresponds to a defect found by reading the code while
 * all 269 tests were green. Each must fail if its fix is reverted.
 * ================================================================== */

test('security: an admit() rejection passes through as 401/403, never 503', async () => {
  // The session can expire between requestRejection and admit(). Collapsing
  // that refusal into 'the Host cannot tell who you are' turns a login prompt
  // into a support ticket. This branch had no coverage at all: deleting it
  // left the whole suite green.
  for (const [rejection, status, code] of [[401, 401, 'E_UNAUTHORIZED'], [403, 403, 'E_FORBIDDEN_ORIGIN']]) {
    const connection = { requestRejection: () => undefined, admit: async () => ({ rejection }) }
    const fixture = await makeFixture({ connection, configOverrides: { requireOwnerPeer: true } })
    try {
      const result = await call(fixture.api, '/delete', {
        body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: 'unspent' },
      })
      assert.equal(result.status, status, 'admit rejection ' + rejection + ' became ' + result.status + ': ' + result.raw)
      assert.equal(result.body.error.code, code)
    } finally {
      await fixture.home.cleanup()
    }
  }
})

test('security: every read route requires the plugin header', async () => {
  // 0.3.26 added the header check before the GET dispatch; the security test
  // that claimed to cover it only exercised POST. Deleting the GET check must
  // fail THIS case, not a transport smoke test that happens to notice.
  const fixture = await makeFixture({ configOverrides: { requireConnection: false } })
  try {
    for (const route of ['/state', '/sessions', '/trash', '/audit']) {
      const without = await call(fixture.api, route, {
        method: 'GET',
        headers: { 'x-conversation-recycle-bin': undefined },
      })
      assert.equal(without.status, 403, route + ' without the header -> ' + without.status)
      assert.equal(without.body.error.code, 'E_FORBIDDEN_ORIGIN')
      const withHeader = await call(fixture.api, route, { method: 'GET' })
      assert.equal(withHeader.status, 200, route + ' with the header -> ' + withHeader.status)
    }
  } finally {
    await fixture.home.cleanup()
  }
})

test('privacy: a failed trash entry never ships the raw filesystem cause', async () => {
  // cascade.js records the original Error.message, which for a rename failure
  // is EPERM ... rename 'D:\\...\\session.jsonl' -> 'D:\\...\\trash\\x\\session'.
  // The Client never renders it, so it was pure leakage of two absolute paths.
  const fixture = await makeFixture()
  try {
    fixture.workspaceRegistry.archiveSession = async () => {
      throw new Error('EPERM: operation not permitted, rename C:\\Users\\someone\\AI\\secret\\session.jsonl -> C:\\Users\\someone\\AppData\\dsh\\trash\\x\\session')
    }
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: preview.body.preview.confirmation.token },
    })
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.incomplete.length, 1)
    const failed = trash.body.incomplete[0]
    assert.equal(failed.status, 'failed')
    assert.equal(failed.error.cause, undefined, 'the raw cause crossed the wire')
    assert.equal(typeof failed.error.failedStep, 'string')
    assert.equal(failed.error.rolledBack, true)
    assert.equal(/[A-Za-z]:[\\/]/.test(JSON.stringify(trash.body)), false, 'an absolute path reached the wire')
  } finally {
    await fixture.home.cleanup()
  }
})

test('privacy: /sessions and /preview ship a project name, never an absolute cwd', async () => {
  // Both routes carry cwd as a UI subtitle. Shipping it verbatim contradicted
  // the redactor's own PATH_KEYS list and 0.3.25's 'Host paths never cross the
  // wire' note, while /state and /audit were redacted.
  const fixture = await makeFixture()
  try {
    const sessions = await call(fixture.api, '/sessions', { method: 'GET' })
    assert.equal(sessions.status, 200)
    assert.ok(sessions.body.sessions.length > 0)
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    assert.equal(preview.status, 200)
    for (const row of [...sessions.body.sessions, ...preview.body.preview.sessions]) {
      if (row.cwd === null || row.cwd === undefined) continue
      assert.equal(/[A-Za-z]:[\\/]/.test(row.cwd) || row.cwd.startsWith('/'), false, 'absolute cwd on the wire: ' + row.cwd)
    }
    // Still useful: the picker renders this as a subtitle.
    assert.ok(sessions.body.sessions.some((row) => typeof row.cwd === 'string' && row.cwd !== ''))
  } finally {
    await fixture.home.cleanup()
  }
})

test('trash: a permanent purge needs a single-use token bound to that entry', async () => {
  // Purge and discard used to accept only the constant word DELETE, so emptying
  // the bin was N cheap requests that never touched the delete budget.
  const fixture = await makeFixture()
  try {
    // A hard delete leaves an entry that can really be purged; a soft one still
    // resolves in the Host and the purge refuses with E_SESSION_ALIVE.
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'hard' } })
    await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'hard', confirmToken: preview.body.preview.confirmation.token },
    })
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 1)
    const trashId = trash.body.entries[0].trashId

    const noToken = await call(fixture.api, '/trash/purge', { body: { trashId, confirmPhrase: 'DELETE' } })
    assert.equal(noToken.status, 428, 'a tokenless purge -> ' + noToken.status)
    assert.equal(noToken.body.error.code, 'E_CONFIRM_REQUIRED')

    const token = await trashToken(fixture.api, trashId, 'purge')
    const wrongEntry = await call(fixture.api, '/trash/purge', {
      body: { trashId: 'zz-abcdef', confirmPhrase: 'DELETE', confirmToken: token },
    })
    assert.equal(wrongEntry.status, 409)
    assert.equal(wrongEntry.body.error.code, 'E_CONFIRM_INVALID')

    const ok = await call(fixture.api, '/trash/purge', { body: { trashId, confirmPhrase: 'DELETE', confirmToken: token } })
    assert.equal(ok.status, 200, ok.raw)

    const replay = await call(fixture.api, '/trash/purge', { body: { trashId, confirmPhrase: 'DELETE', confirmToken: token } })
    assert.equal(replay.status, 409)
    assert.equal(replay.body.error.code, 'E_CONFIRM_INVALID')
  } finally {
    await fixture.home.cleanup()
  }
})

test('trash: a discard token cannot purge', async () => {
  const fixture = await makeFixture()
  try {
    fixture.workspaceRegistry.archiveSession = async () => { throw new Error('catalog exploded') }
    const preview = await call(fixture.api, '/preview', { body: { sessionIds: [S1], includeMemory: false, mode: 'soft' } })
    await call(fixture.api, '/delete', {
      body: { sessionIds: [S1], includeMemory: false, mode: 'soft', confirmToken: preview.body.preview.confirmation.token },
    })
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    const trashId = trash.body.incomplete[0].trashId
    const discardToken = await trashToken(fixture.api, trashId, 'discard')
    const wrongAction = await call(fixture.api, '/trash/purge', {
      body: { trashId, confirmPhrase: 'DELETE', confirmToken: discardToken },
    })
    assert.equal(wrongAction.status, 409)
    assert.equal(wrongAction.body.error.code, 'E_CONFIRM_INVALID')
  } finally {
    await fixture.home.cleanup()
  }
})

/* ================================================================== *
 * 0.3.29 fixes
 * ================================================================== */

/**
 * Archive one conversation the way the HOST does: it writes the ledger and has
 * no idea a plugin caches it, so nothing invalidates that cache. `markArchived`
 * additionally drops the cache because most tests want a clean read; this helper
 * deliberately does not, which is the condition the stale-cache bug needs.
 */
async function markArchivedWithoutInvalidate(fixture, sessionId) {
  const file = fixture.paths.workspaceFile
  let document = {}
  try {
    document = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    // first write
  }
  document.global = document.global ?? {}
  document.global.archivedSessionIds = [...new Set([...(document.global.archivedSessionIds ?? []), sessionId])]
  await writeFile(file, JSON.stringify(document), 'utf8')
  fixture.workspaceRegistry.globalState.archived.add(sessionId)
}

test('auto: a stale workspace-state cache does not drop the second quick archive', async () => {
  // The gateway reads `archived` through a 1.5 s TTL cache. Archiving B right after
  // A used to read B as "not archived" and skip it silently: of two quick archives
  // only the first reached the bin, with no error, no row and no audit record.
  let fakeNow = Date.UTC(2026, 5, 1, 12, 0, 0)
  const fixture = await makeAutoFixture({ clock: () => fakeNow, sessionIds: [S1, S2] })
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    fixture.bus.fire('archived', S1)
    await flushScheduled()
    const first = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(first.body.entries.length, 1)

    // Prime the cache with the world as it is now (S1 archived, S2 not).
    await fixture.api.handler_services.gateway.inspect(S2)

    // The Host archives S2 behind the plugin's back — no invalidation.
    await markArchivedWithoutInvalidate(fixture, S2)
    fixture.bus.fire('archived', S2)
    await flushScheduled()

    const after = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(after.body.entries.length, 2, 'both archives must reach the bin inside one 1.5 s window')
    assert.deepEqual(after.body.entries.map((entry) => entry.sessionId).sort(), [S1, S2].sort())
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: a skipped filing is auditable, not just a log line', async () => {
  const fixture = await makeAutoFixture({ sessionIds: [S1, S2] })
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    // S2 is not archived, so the automatic path must refuse. The host never
    // replays the event, so the audit trail is the only place that can explain
    // why this conversation is missing from the bin.
    fixture.bus.fire('archived', S2)
    await flushScheduled()
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    assert.equal(trash.body.entries.length, 0)

    const audit = await call(fixture.api, '/audit?limit=30', { method: 'GET' })
    const skip = audit.body.records.find((record) => record.action === 'auto-archive-skip' && record.sessionId === S2)
    assert.ok(skip !== undefined, 'the skip must be recorded')
    assert.equal(skip.code, 'not-archived')
    assert.equal(skip.result, 'skipped')
    assert.equal(skip.actor, 'system:archive-auto')
    assert.equal(skip.title, null)
  } finally {
    await fixture.home.cleanup()
  }
})

test('security: permanent-deletion tokens stay bounded and are never evicted', async () => {
  // `POST /trash/confirm` is authenticated-but-cheap. Without a ceiling that Map
  // grows for the life of the Host (no log, no UI symptom), and the DELETE plan
  // map's cleanup never touched it.
  const fixture = await makeFixture({ sessionIds: [S1] })
  try {
    const { issueTrashConfirmation, trashConfirmationCount, trashConfirmationHas, trashConfirmationMax } = fixture.api.__test
    // A retry or a double click re-uses the live token: it must not spend two of
    // the 512 slots, and the token the user is holding must stay the valid one.
    const first = await issueTrashConfirmation('trash-a1', 'purge')
    const second = await issueTrashConfirmation('trash-a1', 'purge')
    assert.equal(second.token, first.token)
    assert.equal(trashConfirmationCount(), 1)

    // Filling the map with DISTINCT ids reaches the ceiling...
    let refused = null
    for (let index = 0; index < trashConfirmationMax + 5; index += 1) {
      try {
        await issueTrashConfirmation(`trash-${String(index).padStart(4, '0')}`, 'purge')
      } catch (error) {
        refused = error
        break
      }
    }
    assert.ok(refused !== null, 'the ceiling must refuse instead of absorbing the overflow')
    assert.equal(refused.code, 'E_RATE_LIMITED')
    const size = trashConfirmationCount()
    assert.ok(size <= trashConfirmationMax, `map must stay bounded, got ${size}`)
    // ...and the token a real user is holding survives. The old ceiling evicted
    // the soonest-expiring tokens, so spam silently invalidated it and the next
    // purge answered E_CONFIRM_INVALID for a confirmation that was never used.
    assert.equal(trashConfirmationHas(first.token), true, 'the first token must never be evicted')
  } finally {
    await fixture.home.cleanup()
  }
})

test('security: the archive switch is owner-gated like a deletion', async () => {
  // `/archive-auto/ack` deletes nothing, but it ARMS the path that makes archived
  // conversations disappear into the bin. Whoever may not delete may not arm it.
  const nonOwner = { requestRejection: () => undefined, admit: () => ({ peer: { principal: { kind: 'share-viewer' } } }) }
  const fixture = await makeFixture({ connection: nonOwner, configOverrides: { requireOwnerPeer: true } })
  try {
    const ack = await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    assert.equal(ack.status, 403)
    const state = await call(fixture.api, '/state', { method: 'GET' })
    assert.notEqual(state.body.state.autoArchive.state, 'on', 'a refused ack must not change the answer')
  } finally {
    await fixture.home.cleanup()
  }
})

test('auto: retentionMode purge restores the 30-day promise for archive entries', async () => {
  const fixture = await makeAutoFixture({ configOverrides: { autoArchive: { retentionMode: 'purge' } } })
  try {
    await call(fixture.api, '/archive-auto/ack', { body: { decision: 'on' } })
    await markArchived(fixture, S1)
    fixture.bus.fire('archived', S1)
    await flushScheduled()
    const trash = await call(fixture.api, '/trash', { method: 'GET' })
    const entry = trash.body.entries[0]
    assert.equal(entry.origin, 'auto-archive')
    // Opting into purge makes the countdown real again.
    assert.equal(entry.hold, null)
    assert.equal(entry.daysLeft, 30)

    const manifestPath = join(fixture.paths.trashDir, entry.trashId, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.deletedAt = Date.now() - 31 * 86_400_000
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')

    const swept = await fixture.api.__test.sweepExpiredTrash({ force: true })
    assert.deepEqual(swept.purged, [entry.trashId], `sweep detail: ${JSON.stringify(swept)}`)
    assert.deepEqual(swept.deferred ?? [], [])
  } finally {
    await fixture.home.cleanup()
  }
})
