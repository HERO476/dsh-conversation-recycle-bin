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

function routeSlot() {
  if (globalThis[ROUTE_DISPOSE_SLOT] === undefined) {
    globalThis[ROUTE_DISPOSE_SLOT] = { dispose: null }
  }
  return globalThis[ROUTE_DISPOSE_SLOT]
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

function hookSlot() {
  if (globalThis[HOOK_DISPOSE_SLOT] === undefined) {
    globalThis[HOOK_DISPOSE_SLOT] = { dispose: null }
  }
  return globalThis[HOOK_DISPOSE_SLOT]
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
  const api = createDeleteApi({ ctx, config, paths, archiveHookAvailable })
  ctx.effect(() => {
    const slot = routeSlot()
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
      const live = routeSlot()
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
    const slot = hookSlot()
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
      const live = hookSlot()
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
