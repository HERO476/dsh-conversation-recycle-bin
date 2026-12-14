/**
 * Real-Host mount smoke test.
 *
 * The unit suite runs against fake Contexts, so it cannot prove that `apply()`
 * survives the Host's own Cordis Context. DSH 0.3.0 + Cordis 4.2 removed the
 * plain `ctx.root` property; reading it THREW, the plugin entry reported
 * "did not activate", and every route answered 404 — while the source-shape
 * gates stayed green. This wrapper runs `scripts/verify-host-mount.mjs` against
 * a real installed Host.
 *
 * It is opt-in because it needs an installed DSH (and, for 0.3.0, Node
 * ^24.22.3), which a plain CI runner does not have:
 *
 *   DSH_MOUNT_HOST=/path/to/node_modules/@deepseek-ai/dsh \
 *   DSH_MOUNT_NODE=/path/to/node-v24/bin/node \
 *   node --test test/mount-smoke.test.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const host = process.env.DSH_MOUNT_HOST ?? ''
const nodeBin = process.env.DSH_MOUNT_NODE ?? process.execPath

test('mount: the plugin activates on a real DSH host', (t) => {
  if (host === '') {
    t.skip('set DSH_MOUNT_HOST=<installed @deepseek-ai/dsh dir> (and DSH_MOUNT_NODE for Node 24) to run the real-Host mount smoke test')
    return
  }
  if (existsSync(join(host, 'lib', 'bin.js')) !== true) {
    assert.fail(`DSH_MOUNT_HOST does not look like a dsh package directory: ${host}`)
  }
  const result = spawnSync(nodeBin, [join(here, '..', 'scripts', 'verify-host-mount.mjs'), `--host=${host}`], {
    stdio: 'inherit',
  })
  assert.equal(result.status, 0, `mount smoke test exited with ${result.status ?? result.signal}`)
})
