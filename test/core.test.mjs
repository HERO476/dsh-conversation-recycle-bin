import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULTS, normalizeConfig, resolveJsonPointer } from '../lib/core/config.js'
import { DeleteError } from '../lib/core/errors.js'
import { evaluateSessionPolicy, isPathInside } from '../lib/core/policy.js'
import { shortPath } from '../lib/core/redact.js'
import { createSlidingWindowLimiter } from '../lib/core/rate-limit.js'
import { runSteps } from '../lib/core/transaction.js'

test('normalizeConfig: empty input yields the documented defaults', () => {
  const { value, warnings } = normalizeConfig(undefined)
  assert.deepEqual(value, DEFAULTS)
  assert.deepEqual(warnings, [])
})

test('normalizeConfig: unknown keys are reported, not thrown', () => {
  const { value, unknownKeys } = normalizeConfig({ nope: 1, enabled: true })
  assert.deepEqual(unknownKeys, ['nope'])
  assert.equal(value.enabled, true)
})

test('normalizeConfig: malformed values fall back, security booleans stay safe', () => {
  const { value, warnings } = normalizeConfig({
    enabled: 'yes',
    stopLiveSessions: 'true',
    liveDrainMs: -5,
    maxBatchSessions: 0,
    maxDeletesPerMinute: -5,
    defaultMode: 'nuke',
    protectedSessionIds: ['session-a', 42],
    allowedWorkspaceRoots: ['D:\\Work'],
    memory: { adapters: ['lingshu', 'bogus'], deleteMode: 'burn' },
  })
  // The master switch is fail-closed: `'yes'` is not a canonical boolean, so an
  // unusable value must not read as "on". Canonical strings ARE parsed, which
  // is why `stopLiveSessions: 'true'` survives as true.
  assert.equal(value.enabled, false)
  assert.equal(value.stopLiveSessions, true)
  assert.equal(value.liveDrainMs, 0)
  assert.equal(value.maxBatchSessions, 1)
  assert.equal(value.maxDeletesPerMinute, 1)
  assert.equal(value.defaultMode, 'soft')
  assert.deepEqual(value.protectedSessionIds, [])
  assert.deepEqual(value.allowedWorkspaceRoots, ['D:\\Work'])
  assert.deepEqual(value.memory.adapters, ['lingshu'])
  assert.equal(value.memory.deleteMode, 'trash')
  assert.ok(warnings.length >= 4)
})

test('normalizeConfig: an empty adapter list degrades to the honest none adapter', () => {
  const { value } = normalizeConfig({ memory: { adapters: [] } })
  assert.deepEqual(value.memory.adapters, ['none'])
})

test('normalizeConfig: allowedHosts keeps only bare authorities and normalizes them', () => {
  const { value, warnings } = normalizeConfig({
    allowedHosts: [
      'App.Example',
      'app.example:8443',
      '  app.example  ',
      'https://app.example/ui/',
      'app.example/path',
      'user@app.example',
      '*.example',
      '',
      42,
    ],
  })
  // Case-folded, trailing dot removed, de-duplicated; anything with a scheme,
  // path, userinfo or wildcard is dropped rather than silently widened.
  assert.deepEqual(value.allowedHosts, ['app.example', 'app.example:8443'])
  assert.equal(warnings.filter((line) => line.startsWith('allowedHosts')).length, 5)
})

test('resolveJsonPointer follows escaped segments', () => {
  const document = { nodes: { a: 1 }, 'a/b': { c: 2 } }
  assert.equal(resolveJsonPointer(document, '/nodes').a, 1)
  assert.deepEqual(resolveJsonPointer(document, '/a~1b'), { c: 2 })
  assert.equal(resolveJsonPointer(document, '/missing'), undefined)
})

test('isPathInside compares Windows paths case-insensitively and by segment', () => {
  assert.equal(isPathInside('D:\\Work', 'd:/work/session'), true)
  assert.equal(isPathInside('D:\\Work', 'D:\\Work2\\x'), false)
  assert.equal(isPathInside('D:\\Work', 'D:\\Work'), true)
})

test('isPathInside folds `.`/`..` and keeps bare roots comparable', () => {
  // A lexical fence must not be bypassable with `..`: the string prefix of
  // `/a/b/../../etc` still starts with `/a/b`, so the old raw-prefix check
  // answered true for a path that escapes the root.
  assert.equal(isPathInside('/a/b', '/a/b/../../etc'), false)
  assert.equal(isPathInside('D:\\Work', 'D:\\Work\\..\\etc'), false)
  assert.equal(isPathInside('//srv/share/a', '//srv/share/a/../b'), false)
  // A bare root used to be trimmed to '' and failed its own containment test.
  assert.equal(isPathInside('/', '/a'), true)
  assert.equal(isPathInside('/a/b/', '/a/b/c'), true)
  assert.equal(isPathInside('/a/b', '/a/b/../b'), true)
})

test('config: string booleans are parsed and the master switch is fail-closed', () => {
  assert.equal(normalizeConfig({}).value.enabled, true)
  assert.equal(normalizeConfig({ enabled: 'false' }).value.enabled, false)
  assert.equal(normalizeConfig({ enabled: ' TRUE ' }).value.enabled, true)
  // An unusable value cannot leave the plugin silently ON when the user tried
  // to switch it off; every other boolean keeps its safe default.
  assert.equal(normalizeConfig({ enabled: 'yes' }).value.enabled, false)
  assert.equal(normalizeConfig({ requireSameOrigin: 'false' }).value.requireSameOrigin, false)
})

test('policy: refuses protected, orphan, subagent, strict-live and out-of-root sessions', () => {
  const config = normalizeConfig({ protectedSessionIds: ['session-protected'] }).value
  const base = { id: 'session-a', title: 'A', cwd: 'D:\\Work', origin: undefined, blank: false }
  const workspace = { id: 'ws', path: 'D:\\Work' }

  assert.equal(evaluateSessionPolicy({ session: { ...base, id: 'session-protected' }, workspace, live: false, mode: 'soft', config }).error.code, 'E_POLICY_PROTECTED')
  assert.equal(evaluateSessionPolicy({ session: base, workspace: null, live: false, mode: 'soft', config }).error.code, 'E_POLICY_ORPHAN')
  assert.equal(evaluateSessionPolicy({ session: { ...base, origin: 'subagent' }, workspace, live: false, mode: 'soft', config }).error.code, 'E_POLICY_SUBAGENT')

  // Default posture: hard deleting a live session is allowed because the
  // cascade stops it first; it only adds a warning.
  const allowedLive = evaluateSessionPolicy({ session: base, workspace, live: true, mode: 'hard', config })
  assert.equal(allowedLive.ok, true)
  assert.match(allowedLive.warnings[0], /live agent/)

  // Operators can restore the strict refusal.
  const strictConfig = normalizeConfig({ stopLiveSessions: false }).value
  assert.equal(evaluateSessionPolicy({ session: base, workspace, live: true, mode: 'hard', config: strictConfig }).error.code, 'E_POLICY_LIVE')
  assert.equal(evaluateSessionPolicy({ session: base, workspace, live: true, mode: 'soft', config: strictConfig }).ok, true)

  const rooted = normalizeConfig({ allowedWorkspaceRoots: ['E:\\Elsewhere'] }).value
  assert.equal(evaluateSessionPolicy({ session: base, workspace, live: false, mode: 'soft', config: rooted }).error.code, 'E_POLICY_ROOT')
})

test('policy: a soft delete of a running conversation warns that it stops the turn', () => {
  const config = normalizeConfig({}).value
  const base = { id: 'session-a', title: 'A', cwd: 'D:\\Work', blank: false }
  const workspace = { id: 'ws', path: 'D:\\Work' }
  // Soft delete archives with `stopActivity: true`, so it interrupts a running
  // turn exactly like a hard delete; the user must be told before the click.
  const soft = evaluateSessionPolicy({ session: base, workspace, live: true, mode: 'soft', config })
  assert.equal(soft.ok, true)
  assert.equal(soft.warnings.some((warning) => /running right now/.test(warning)), true)
  const idle = evaluateSessionPolicy({ session: base, workspace, live: false, mode: 'soft', config })
  assert.equal(idle.warnings.some((warning) => /running right now/.test(warning)), false)
})

test('policy: orphan deletion can be opted into and reports a warning', () => {
  const config = normalizeConfig({ allowOrphanSessions: true }).value
  const result = evaluateSessionPolicy({
    session: { id: 'session-a', cwd: 'D:\\Work' },
    workspace: null,
    live: false,
    mode: 'soft',
    config,
  })
  assert.equal(result.ok, true)
  assert.equal(result.warnings.length, 1)
})

test('rate limiter: sliding window, refill and status', () => {
  let clock = 1_000
  const limiter = createSlidingWindowLimiter({ limit: 2, windowMs: 60_000, now: () => clock })
  const first = limiter.take(1)
  assert.equal(first.ok, true)
  assert.equal(first.remaining, 1)
  const second = limiter.take(1)
  assert.equal(second.ok, true)
  assert.equal(second.remaining, 0)
  const denied = limiter.take(1)
  assert.equal(denied.ok, false)
  assert.equal(denied.limit, 2)
  assert.ok(denied.retryAfterMs > 0)
  clock += 60_001
  assert.equal(limiter.take(1).ok, true)
  assert.equal(limiter.status().used, 1)
})

test('rate limiter: a failed reservation releases its slot instead of spending the cap', () => {
  let clock = 1_000
  const limiter = createSlidingWindowLimiter({ limit: 1, windowMs: 60_000, now: () => clock })
  const failed = limiter.take(1)
  assert.equal(failed.ok, true)
  failed.release()
  assert.equal(limiter.status().used, 0)
  // The refunded slot is available again for a genuine deletion.
  const retry = limiter.take(1)
  assert.equal(retry.ok, true)
  assert.equal(limiter.status().used, 1)
})

test('runSteps: executes in order and reports success', async () => {
  const order = []
  const result = await runSteps([
    { name: 'a', run: async () => { order.push('a'); return async () => { order.push('undo-a') } } },
    { name: 'b', run: async () => { order.push('b') } },
  ])
  assert.deepEqual(result, { ok: true, completed: ['a', 'b'] })
  assert.deepEqual(order, ['a', 'b'])
})

test('runSteps: rolls completed steps back in REVERSE order', async () => {
  const order = []
  const result = await runSteps([
    { name: 'memory', run: async () => { order.push('memory'); return async () => { order.push('undo-memory') } } },
    { name: 'messages', run: async () => { order.push('messages'); return async () => { order.push('undo-messages') } } },
    { name: 'session', run: async () => { order.push('session'); throw new Error('boom') } },
  ])
  assert.equal(result.ok, false)
  assert.equal(result.failedStep, 'session')
  assert.equal(result.rolledBack, true)
  assert.deepEqual(order, ['memory', 'messages', 'session', 'undo-messages', 'undo-memory'])
})

test('runSteps: one failing undo does not stop the others and marks the rollback incomplete', async () => {
  const result = await runSteps([
    { name: 'a', run: async () => async () => { throw new Error('undo-a failed') } },
    { name: 'b', run: async () => async () => {} },
    { name: 'c', run: async () => { throw new Error('c failed') } },
  ])
  assert.equal(result.ok, false)
  assert.equal(result.rolledBack, false)
  assert.equal(result.rollbackErrors.length, 1)
  assert.equal(result.rollbackErrors[0].step, 'a')
})

test('errors: unknown exceptions are normalized without leaking the message', () => {
  const error = new DeleteError('E_TRANSACTION_FAILED', 'rolled back', { sessionId: 's' })
  assert.equal(error.httpStatus, 500)
  assert.equal(error.toJSON().sessionId, undefined)
  assert.equal(error.toJSON().details.sessionId, 's')
})

test('policy: an idle conversation stays deletable when live agents are not stopped', () => {
  const config = normalizeConfig({ stopLiveSessions: false }).value
  const workspace = { id: 'ws', path: 'D:\Work' }
  // `live` only means the Host still knows the session; gating the hard-delete
  // refusal on it made every idle conversation undeletable under this config.
  const idle = { id: 'session-idle', title: 'Idle', cwd: 'D:\Work', blank: false, running: false }
  assert.equal(evaluateSessionPolicy({ session: idle, workspace, live: true, mode: 'hard', config }).ok, true)
  const busy = { ...idle, running: true }
  assert.equal(evaluateSessionPolicy({ session: busy, workspace, live: true, mode: 'hard', config }).error.code, 'E_POLICY_LIVE')
  // A Host that does not report the flag at all keeps the strict reading.
  const unknown = { id: 'session-unknown', title: 'U', cwd: 'D:\Work', blank: false }
  assert.equal(evaluateSessionPolicy({ session: unknown, workspace, live: true, mode: 'hard', config }).error.code, 'E_POLICY_LIVE')
  // A soft delete only warns when a turn is actually running.
  assert.equal(evaluateSessionPolicy({ session: idle, workspace, live: true, mode: 'soft', config })
    .warnings.some((warning) => /running right now/.test(warning)), false)
})

test('normalizeConfig: a rounded integer and a replaced adapter list are both reported', () => {
  // 0.4 days used to become 0 (= keep forever) with no warning at all, which
  // silently inverts the intent of the setting.
  const rounded = normalizeConfig({ trashRetentionDays: 0.4 })
  assert.equal(rounded.value.trashRetentionDays, 0)
  assert.ok(rounded.warnings.some((line) => line.includes('trashRetentionDays') && line.includes('rounded')))

  const replaced = normalizeConfig({ memory: { adapters: 'lingshu' } })
  assert.deepEqual(replaced.value.memory.adapters, DEFAULTS.memory.adapters)
  assert.ok(replaced.warnings.some((line) => line.includes('memory.adapters')))
})

test('normalizeConfig: purge is downgraded to hold when the owner gate is on', () => {
  // The automatic archive path carries no principal, so `purge` would let a
  // non-owner peer's archive become a permanent delete the owner gate never saw.
  const combined = normalizeConfig({ requireOwnerPeer: true, autoArchive: { retentionMode: 'purge' } })
  assert.equal(combined.value.autoArchive.retentionMode, 'hold')
  assert.ok(combined.warnings.some((line) => line.includes('requireOwnerPeer') && line.includes('hold')))

  // Without the owner gate the operator's choice stands, and `hold` stays `hold`.
  const alone = normalizeConfig({ autoArchive: { retentionMode: 'purge' } })
  assert.equal(alone.value.autoArchive.retentionMode, 'purge')
  assert.equal(normalizeConfig({ requireOwnerPeer: true }).value.autoArchive.retentionMode, 'hold')
})

test('shortPath: a path that ends at a home directory hides the account name', () => {
  // The last segment is what makes `cwd` usable as a subtitle, so it cannot be
  // dropped wholesale — but when the path ENDS at home, that segment IS the
  // account name.
  assert.equal(shortPath('C:\\Users\\34332'), '<path>')
  assert.equal(shortPath('C:\\Users\\34332\\AI\\proj'), 'proj')
  assert.equal(shortPath('/home/alice'), '<path>')
  assert.equal(shortPath('/home/alice/work'), 'work')
  assert.equal(shortPath('/Users/bob'), '<path>')
  assert.equal(shortPath('/root'), '<path>')
  assert.equal(shortPath('D:\\a\\b\\session.jsonl'), 'session.jsonl')
  // Windows paths are case-insensitive and toolchains emit lowercase drive
  // letters and directory names freely, so a case-sensitive rule leaked the
  // account name for exactly the spellings most likely to appear.
  assert.equal(shortPath('c:/users/34332'), '<path>')
  assert.equal(shortPath('C:\\users\\34332'), '<path>')
  assert.equal(shortPath('c:\\USERS\\34332'), '<path>')
  // The legacy profile root and a UNC share stop at a user the same way.
  assert.equal(shortPath('C:\\Documents and Settings\\bob'), '<path>')
  assert.equal(shortPath('\\\\server\\Users\\bob'), '<path>')
})
