/**
 * dsh-conversation-recycle-bin — Host half.
 *
 * The plugin is intentionally thin at the Cordis layer:
 *   - it depends on nothing but `webServer` (the only service needed to reach
 *     the UI); every data service is probed per request so a slimmer profile
 *     degrades to a readable error instead of a failed plugin fiber;
 *   - `apply` itself deletes nothing. The only autonomous work it schedules is
 *     the recycle-bin retention sweep (`trashRetentionDays`, default 30 days),
 *     which is the documented promise of that setting and is switched off with
 *     `trashRetentionDays: 0`. Everything else lives behind the user-confirmed
 *     HTTP plan (see `host/api.js`);
 *   - it registers no agent tool: deleting conversations is a user-only
 *     authority and the model must not be able to execute or authorize it.
 *
 * Installation and rollback are documented in INSTALL.md.
 */
import { normalizeConfig } from './core/config.js'
import { createDeleteApi, ROUTE_PREFIX } from './host/api.js'
import { registerArchiveHook } from './host/archive-hook.js'
import { resolveDataPaths, resolveDshHome } from './host/paths.js'
import { PLUGIN_VERSION } from './version.js'

/**
 * Host-side row id: matches the `id` of the bundle patch row in
 * `cordis.patch.yml`. The Client bundle is addressed differently — the boot
 * graph keys client rows by `package.json#name`, so `client.js` must register
 * as `dsh-conversation-recycle-bin` (see the module id there).
 */
export const name = 'conversation-recycle-bin'

/** The Web server is the only hard dependency; everything else is probed. */
export const inject = ['webServer']

export { PLUGIN_VERSION }

export { ROUTE_PREFIX }

/**
 * Retention cadence. The first sweep waits a minute so a Host start does not
 * compete with boot; afterwards six hours is frequent enough for a
 * day-granularity window and cheap enough to ignore.
 */
const RETENTION_FIRST_SWEEP_MS = 60_000
const RETENTION_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000

/**
 * The live route disposer, kept in a PROCESS-wide slot.
 *
 * `apply` is not guaranteed to be a once-per-process event: the Host can re-run
 * a bundle module without disposing the previous fiber (a failed `loaded without
 * registering` recovery does exactly that), and the Web server *throws* on a
 * duplicate `(kind, path)` registration. A throw inside this effect would kill
 * the fiber before the archive hook and the retention timer below are ever
 * registered — the plugin would look installed while silently never sweeping or
 * auto-filing archived sessions.
 *
 * A module-level `let` only covers the same module INSTANCE. If the bundle is
 * evaluated twice (two fibers, two configuration roots, an ESM cache miss) each
 * copy keeps its own `null`, and the second `register` throws on the first one's
 * live route. The slot lives on `globalThis` so every copy shares one answer.
 */
const ROUTE_DISPOSE_SLOT = Symbol.for('dsh-conversation-recycle-bin.route-dispose')

/** Key used when a Context exposes no stable root: one row for the whole process. */
const PROCESS_WIDE_OWNER = { description: 'process-wide' }

/**
 * How a Context names its root.
 *
 * Cordis ≥ 4 publishes the root Context under a well-known symbol
 * (`Context.root` === `Symbol.for('cordis.root')`), NOT as a `ctx.root`
 * property: every undeclared property read on the context proxy throws
 * `cannot get property "root" without inject`, which used to kill the plugin
 * fiber inside `apply` before any route existed. Older hosts only answer the
 * plain `ctx.root` property. Both reads stay guarded so an unknown future
 * shape degrades to the process-wide slot instead of failing `apply`.
 */
const ROOT_CONTEXT_SYMBOL = Symbol.for('cordis.root')

/**
 * @param {any} ctx
 * @returns {object | undefined} the root Context, when the host exposes one.
 */
function rootOf(ctx) {
  if (ctx === null || ctx === undefined) return undefined
  try {
    const root = ctx[ROOT_CONTEXT_SYMBOL]
    if (root !== null && root !== undefined && typeof root === 'object') return root
  } catch {
    // A context proxy that refuses even symbols: try the legacy property.
  }
  try {
    const root = ctx.root
    if (root !== null && root !== undefined && typeof root === 'object') return root
  } catch {
    // Cordis ≥ 4 throws here; the caller falls back to the process-wide slot.
  }
  return undefined
}

/**
 * One slot row per OWNER, not one row per process.
 *
 * A shared slot fixed duplicate registration inside one Host, but it also made
 * two DSH app instances in the same Node process (two profiles, two windows, an
 * inspection harness) fight over it: the second `apply` disposed the first
 * instance's route and archive hook, so that instance silently stopped filing
 * archived conversations, with one info line to explain it. The root Context is
 * the stable identity of "one app" — a Cordis app hands every `apply` a NEW child
 * Context, so keying by `ctx` itself would read one app's re-apply as two.
 * Hosts and fixtures without `root` share one process-wide row, which is exactly
 * what 0.3.29 shipped.
 * @param {symbol} symbol
 * @param {any} ctx
 * @returns {{ dispose: null | (() => void) }}
 */
function slotFor(symbol, ctx) {
  const root = rootOf(ctx)
  const owner = root !== undefined ? root : PROCESS_WIDE_OWNER
  const current = globalThis[symbol]
  let root_ = current
  if (typeof root_ !== 'object' || root_ === null || !(root_.byOwner instanceof WeakMap)) {
    root_ = { byOwner: new WeakMap() }
    // A slot written by an older evaluation of this module holds one unowned
    // handle. Release it before it becomes unreachable; that is what the old
    // unconditional overwrite did.
    if (current !== undefined && current !== null && typeof current.dispose === 'function') {
      try {
        current.dispose()
      } catch (error) {
        console.error('[conversation-recycle-bin] legacy slot dispose failed:', error)
      }
    }
    globalThis[symbol] = root_
  }
  let slot = root_.byOwner.get(owner)
  if (slot === undefined) {
    slot = { dispose: null }
    root_.byOwner.set(owner, slot)
  }
  return slot
}

function routeSlot(ctx) {
  return slotFor(ROUTE_DISPOSE_SLOT, ctx)
}

/**
 * Same slot trick for the archive subscription.
 *
 * The route needs it because the Web server throws on a duplicate `(kind, path)`.
 * The hook does not throw, but a second `ctx.on` for the same event silently
 * doubles the work: two `runAutoArchive` passes per archive (the idempotency
 * check saves us from two entries, but it costs a full `scanAll()` and leaves two
 * competing attempts in the map). One shared slot keeps it at exactly one.
 */
const HOOK_DISPOSE_SLOT = Symbol.for('dsh-conversation-recycle-bin.archive-hook-dispose')

function hookSlot(ctx) {
  return slotFor(HOOK_DISPOSE_SLOT, ctx)
}

/**
 * Cordis entry point.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {unknown} rawConfig row config from `cordis.patch.yml`
 */
export function apply(ctx, rawConfig) {
  const { value: config, warnings } = normalizeConfig(rawConfig)
  for (const warning of warnings) console.warn(`[conversation-recycle-bin] config: ${warning}`)

  const dshHome = resolveDshHome()
  const paths = resolveDataPaths(dshHome)
  // Known before the API exists: `/state` reports it, and an automatic entry is
  // never scheduled when the Host has no event bus to schedule it from.
  const archiveHookAvailable = typeof ctx.on === 'function'
  const api = createDeleteApi({ ctx, config, paths, archiveHookAvailable, configWarnings: warnings })
  ctx.effect(() => {
    const slot = routeSlot(ctx)
    if (typeof slot.dispose === 'function') {
      try {
        slot.dispose()
      } catch (error) {
        console.error('[conversation-recycle-bin] stale route dispose failed:', error)
      }
      slot.dispose = null
    }
    const dispose = ctx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler: api.handler })
    slot.dispose = dispose
    console.info(
      `[conversation-recycle-bin] API registered at ${ROUTE_PREFIX} (dshHome=${dshHome}, `
      + `mode=${config.defaultMode}, memory=${config.memory.enabled ? 'on' : 'off'}, `
      + `trash=${paths.trashDir})`,
    )
    return () => {
      // The Host's disposer is `table.delete(route.path)`: it deletes by PATH,
      // not by handle identity (dsh-host-webserver register()). A fiber whose
      // route was already replaced by a newer apply() must therefore never run
      // its disposer — doing so removes the CURRENT route and every request
      // 404s with no error anywhere. Out-of-order or partial cleanup is exactly
      // what the duplicate-apply recovery path produces.
      const live = routeSlot(ctx)
      if (live.dispose !== dispose) return
      live.dispose = null
      try {
        dispose()
      } catch (error) {
        console.error('[conversation-recycle-bin] route dispose failed:', error)
      }
    }
  })

  // Archive → recycle bin. The Host publishes `workspace/session-archived`
  // after the durable archive write and `workspace/session-unarchiving` before
  // it removes the id (a cancel hook); `dsh-experimental-worktree` uses the same
  // pair. Both handlers here are synchronous by contract — the archive event is
  // dispatched from inside the registry's own operation, so anything awaited in
  // a listener would deadlock that queue (see `host/archive-hook.js`).
  ctx.effect(() => {
    if (config.enabled !== true) return () => {}
    const slot = hookSlot(ctx)
    // Release a handle left behind by an earlier evaluation of this module
    // before subscribing again (see HOOK_DISPOSE_SLOT).
    if (typeof slot.dispose === 'function') {
      try {
        slot.dispose()
      } catch (error) {
        console.warn('[conversation-recycle-bin] stale archive hook dispose failed:', error)
      }
      slot.dispose = null
    }
    const hook = registerArchiveHook({
      ctx,
      onArchived: (sessionId) => api.autoTrashOnArchive(sessionId),
      onUnarchiving: (sessionId) => api.cancelAutoArchive(sessionId),
    })
    slot.dispose = hook.dispose
    if (hook.available) {
      console.info('[conversation-recycle-bin] archive hook subscribed (archive → recycle bin)')
    } else {
      console.warn(`[conversation-recycle-bin] archive hook unavailable (${hook.reason}); archived conversations will not enter the recycle bin`)
    }
    return () => {
      // Only the owner of the CURRENT subscription may tear it down: a fiber
      // whose hook was already replaced by a newer apply() must not unhook the
      // live one (that is how an archive listener silently disappears).
      const live = hookSlot(ctx)
      if (live.dispose !== hook.dispose) return
      live.dispose = null
      hook.dispose()
    }
  })

  // Recycle-bin retention. The sweep is idempotent and takes the same mutation
  // lock as a user action, so a Host that restarts mid-sweep simply resumes on
  // the next tick. Both timers are unref'd: a Host that is otherwise done must
  // still be able to exit.
  ctx.effect(() => {
    // A disabled plugin answers 503 on every route. A retention timer that kept
    // deleting entries while the UI is unreachable would be the one path that
    // contradicts the switch, so no timer is registered at all.
    if (config.enabled !== true) return () => {}
    const sweep = () => {
      void api.sweepExpiredTrash().catch((error) => {
        console.warn('[conversation-recycle-bin] retention sweep failed:', error)
      })
    }
    const first = setTimeout(sweep, RETENTION_FIRST_SWEEP_MS)
    const timer = setInterval(sweep, RETENTION_SWEEP_INTERVAL_MS)
    first.unref?.()
    timer.unref?.()
    return () => {
      clearTimeout(first)
      clearInterval(timer)
    }
  })
}
