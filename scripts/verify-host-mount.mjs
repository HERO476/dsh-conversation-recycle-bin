#!/usr/bin/env node
/**
 * Mount smoke test against a REAL DSH host.
 *
 * `verify-host-api` reads source shapes and `verify-host-contract` needs an
 * already-running Host. Neither can prove that `apply()` survives the Host's
 * own Context: 0.3.32 read `ctx.root`, which Cordis 4.2 turned into a throwing
 * property, so the plugin logged "1 entry did not activate" and every route
 * answered 404 while both static gates stayed green. This probe boots an
 * isolated `DSH_HOME` with the plugin installed as a web-profile bundle and
 * asserts the two facts that failure produced:
 *
 *   - the startup log has no "did not activate";
 *   - `GET /conversation-recycle-bin/api/state` answers 200 with this version.
 *
 * It never touches the user's real home, never writes outside a temp directory,
 * and starts the Host with `--no-open --port 0` (no browser, random port).
 *
 * Usage:
 *   node scripts/verify-host-mount.mjs --host=<dsh package dir> [--node=<node>]...
 *
 *   --host=<dir>    a dsh package directory (contains `lib/bin.js`), normally
 *                   `node_modules/@deepseek-ai/dsh` of the version under test.
 *   --node=<path>   Node binary to run the Host with. DSH 0.3.0 requires Node
 *                   ^24.22.3; defaults to the current `process.execPath`.
 *   --timeout=<ms>  how long to wait for the boot URL (default 60000).
 *   --keep          keep the temp DSH_HOME and print its path (debugging).
 *
 * Exit code: 0 = mounted and answering, 1 = mount/route failure, 2 = usage.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const value = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? ''
const keep = args.includes('--keep')
const hostDir = value('host') === '' ? '' : resolve(value('host'))
const nodeBin = value('node') === '' ? process.execPath : resolve(value('node'))
const timeoutMs = Number(value('timeout') === '' ? 60_000 : value('timeout'))

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ROUTE = '/conversation-recycle-bin/api'
const BOOT_URL_PATTERN = /dsh web: (https?:\/\/[^\s]+\/\?token=[^\s]+)/u

async function main() {
  if (hostDir === '') {
    console.log('FAIL  --host=<dsh package dir> is required.')
    console.log('      Point it at an installed @deepseek-ai/dsh package (the directory that holds lib/bin.js).')
    return 2
  }
  if (existsSync(join(hostDir, 'lib', 'bin.js')) !== true) {
    console.log(`FAIL  ${join(hostDir, 'lib', 'bin.js')} does not exist; --host must name a dsh package directory.`)
    return 2
  }
  const pluginVersion = JSON.parse(await readFile(join(pluginRoot, 'package.json'), 'utf8')).version
  const home = await mkdtemp(join(tmpdir(), 'dsh-plugin-mount-'))
  let child = null
  let log = ''
  try {
    await seedProfile(home)
    // Electron's ASAR-aware Node can execute a Host entry inside app.asar, but
    // Windows rejects an ASAR path as a child process working directory. The
    // Host resolves its own modules from the script path, so a real cwd is
    // enough for the packaged Desktop layout.
    const hostCwd = hostDir.toLowerCase().includes('.asar') ? process.cwd() : hostDir
    child = spawn(nodeBin, [join(hostDir, 'lib', 'bin.js'), 'web', '--no-open', '--port', '0'], {
      cwd: hostCwd,
      env: { ...process.env, DSH_HOME: home, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', (chunk) => { log += chunk.toString() })
    child.stderr.on('data', (chunk) => { log += chunk.toString() })

    const bootUrl = await waitForBootUrl(() => log, child, timeoutMs)
    if (bootUrl === null) {
      console.log('FAIL  the Host did not print a web URL before the timeout or exited early.')
      console.log(indent(log))
      return 1
    }

    // 1. Activation: this exact line is emitted by the Host when a plugin entry
    //    failed inside `apply()`.
    const activation = checkActivation(log)
    report('plugin entry activates on the Host (no "did not activate")', activation === null, activation)

    // 2. Route: prove the Host half is really served, not merely logged.
    const state = await fetchState(bootUrl)
    const routeProblem = stateProblem(state, pluginVersion)
    report(
      'GET /conversation-recycle-bin/api/state answers 200 with this version',
      routeProblem === null,
      routeProblem ?? `v${state.body?.state?.version} connectionFence=${state.body?.state?.connectionFence}`,
    )

    const failed = activation !== null || routeProblem !== null
    if (failed) {
      console.log('\n--- Host log ---')
      console.log(indent(log))
      return 1
    }
    console.log(`\nPlugin ${pluginVersion} mounted on ${hostDir}.`)
    return 0
  } finally {
    await stop(child)
    if (keep === true) console.log(`\ntemp DSH_HOME kept at ${home}`)
    else await removeWithRetry(home)
  }
}

/** Remove the temp home, tolerating the transient EAGAIN some filesystems raise. */
async function removeWithRetry(target) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(target, { recursive: true, force: true, maxRetries: 8, retryDelay: 60 })
      return
    } catch (error) {
      if (error?.code !== 'EAGAIN' || attempt >= 8) {
        console.log(`WARN  could not remove the temp DSH_HOME at ${target}: ${error?.message ?? error}`)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 60 * (attempt + 1)))
    }
  }
}

/** Write the four files a web profile needs and link the plugin into it. */
async function seedProfile(home) {
  const profile = join(home, 'profiles', 'web')
  const modules = join(profile, 'node_modules')
  await mkdir(modules, { recursive: true })
  await symlink(pluginRoot, join(modules, 'dsh-conversation-recycle-bin'), 'junction').catch(async (error) => {
    // POSIX requires no type argument; a retry keeps Windows junctions working.
    if (error?.code !== 'EINVAL') throw error
    await symlink(pluginRoot, join(modules, 'dsh-conversation-recycle-bin'), 'dir')
  })
  await writeFile(join(profile, 'package.json'), `${JSON.stringify({
    name: 'dsh-profile-web',
    private: true,
    dependencies: { 'dsh-conversation-recycle-bin': `file:${pluginRoot}` },
    dsh: {
      profile: {
        bundles: [
          '@deepseek-ai/dsh-base',
          '@deepseek-ai/dsh-web-app',
          'dsh-conversation-recycle-bin',
        ],
      },
    },
  }, null, 2)}\n`)
  await writeFile(join(profile, 'cordis.yml'), '[]\n')
  await writeFile(join(profile, 'cordis.patch.yml'), '[]\n')
  await writeFile(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
}

/** The boot URL, or null on timeout / early exit. */
function waitForBootUrl(readLog, child, timeout) {
  return new Promise((resolvePromise) => {
    const started = Date.now()
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      clearInterval(timer)
      resolvePromise(value)
    }
    const timer = setInterval(() => {
      const match = readLog().match(BOOT_URL_PATTERN)
      if (match !== null) finish(match[1])
      else if (child.exitCode !== null) finish(null)
      else if (Date.now() - started > timeout) finish(null)
    }, 100)
    child.once('error', () => finish(null))
  })
}

/** A non-null reason when the Host reported a failed entry. */
function checkActivation(log) {
  const match = log.match(/(\d+) entr(?:y|ies) did not activate/u)
  if (match !== null) return `${match[1]} entr${match[1] === '1' ? 'y' : 'ies'} did not activate`
  if (log.includes('cannot get property "root" without inject')) return 'ctx.root threw while applying the plugin'
  return null
}

/** Exchange the boot token for a cookie and read `/state`. */
async function fetchState(bootUrl) {
  const base = new URL(bootUrl).origin
  // `redirect: 'manual'` is required: fetch has no cookie jar, so a followed 303
  // would drop the `set-cookie` it just received and report 401 on a healthy Host.
  const page = await fetch(bootUrl, { redirect: 'manual' })
  const setCookies = typeof page.headers.getSetCookie === 'function'
    ? page.headers.getSetCookie()
    : (page.headers.get('set-cookie') === null ? [] : [page.headers.get('set-cookie')])
  const cookie = setCookies.map((line) => line.split(';')[0]).filter(Boolean).join('; ')
  await page.body?.cancel()
  const response = await fetch(`${base}${ROUTE}/state`, {
    headers: {
      cookie,
      'x-conversation-recycle-bin': '1',
      origin: base,
    },
  })
  const text = await response.text()
  let body = null
  try {
    body = JSON.parse(text)
  } catch {
    body = null
  }
  return { status: response.status, body, text }
}

function stateProblem(state, version) {
  if (state.status !== 200) return `HTTP ${state.status}: ${state.text.slice(0, 200)}`
  if (state.body?.ok !== true) return `unexpected envelope: ${state.text.slice(0, 200)}`
  if (state.body?.state?.version !== version) {
    return `state.version ${String(state.body?.state?.version)} != package ${version}`
  }
  if (state.body?.state?.connectionFence !== true) return 'state.connectionFence is not true'
  return null
}

function report(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

function indent(text) {
  return String(text).trim().split('\n').map((line) => `      ${line}`).join('\n')
}

async function stop(child) {
  if (child === null || child.exitCode !== null) return
  child.kill('SIGTERM')
  await new Promise((resolvePromise) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolvePromise()
    }, 3_000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolvePromise()
    })
  })
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error('mount probe error:', error?.stack ?? error)
    process.exit(2)
  })
