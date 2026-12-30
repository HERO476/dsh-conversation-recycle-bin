/**
 * The Host-contract probe must not lie about which Host line it defends.
 *
 * `scripts/verify-host-api.mjs` carried a hard-coded `0.2.x` warning while the
 * plugin's `engines.dsh` admitted 0.3.x, so the one build the plugin had just
 * been exercised on was announced as untested — and a genuine drift on 0.3.x
 * would have looked like the expected warning. These assertions are static on
 * purpose: the probe itself is executed in CI and against a real Host, and
 * running it here would duplicate that.
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { isHostManifest, normalizeHostArg } from '../scripts/host-layout.mjs'

const probe = await readFile(new URL('../scripts/verify-host-api.mjs', import.meta.url), 'utf8')
const snapshot = JSON.parse(await readFile(new URL('../host-contract.snapshot.json', import.meta.url), 'utf8'))
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

/** The `REGRESSION_TESTED_HOST_LINES` list, read out of the probe source. */
function testedLines() {
  const match = /const REGRESSION_TESTED_HOST_LINES = \[([^\]]*)\]/u.exec(probe)
  assert.ok(match !== null, 'the probe must declare REGRESSION_TESTED_HOST_LINES')
  return [...match[1].matchAll(/'([^']+)'/g)].map((entry) => entry[1])
}

test('probe: the regression-tested Host lines are declared as a list', () => {
  const lines = testedLines()
  assert.ok(lines.length > 0, 'at least one tested line')
  for (const line of lines) assert.match(line, /^[0-9]+\.[0-9]+$/u, `"${line}" is a major.minor line`)
})

test('probe: the snapshot Host line is one the release claims to have tested', () => {
  const line = String(snapshot.hostVersion).split('.').slice(0, 2).join('.')
  assert.ok(testedLines().includes(line), `snapshot hostVersion ${snapshot.hostVersion} -> line ${line} must be in REGRESSION_TESTED_HOST_LINES`)
})

test('probe: every line inside engines.dsh is regression tested or explicitly warned about', () => {
  // The warning exists for ranges wider than the tested set; what must never
  // happen is a tested line being narrower than the admitted range without the
  // warning firing for the difference. The warning fires for anything absent
  // from the list, so the only invariant the list has to keep is "contains
  // every line this release actually ran".
  const engine = String(pkg.engines?.dsh ?? '')
  assert.ok(engine !== '', 'engines.dsh is declared')
  assert.ok(testedLines().includes(String(snapshot.hostVersion).split('.').slice(0, 2).join('.')), 'snapshot line is tested')
  assert.ok(/REGRESSION_TESTED_HOST_LINES\.includes/u.test(probe), 'the warning keys off that list, not a literal version')
  assert.ok(!/hostLine !== '0\.2'/u.test(probe), 'the old hard-coded 0.2 comparison is gone')
})

test('probe: engines.dsh admits the 0.4 line and still stops before 0.5', () => {
  // 0.4.0-rc.1 ships a new Cordis line (4.3) and a session-format catalogue
  // (v4 multi-frame zstd logs, write leases). The plugin was exercised on that
  // host; an engines.dsh upper bound of <0.4.0-0 makes the Host skip the whole
  // bundle with "skipping profile bundle … incompatible" and every route 404s.
  const engine = String(pkg.engines?.dsh ?? '')
  assert.ok(testedLines().includes('0.4'), '0.4 is declared as a regression-tested Host line')
  assert.match(engine, /<0\.5\.0-0/u, 'the upper bound is above the 0.4 line')
  assert.doesNotMatch(engine, /<0\.4\.0-0/u, 'the bound that made 0.4.0-rc.1 skip the bundle is gone')
})

test('probe: the handler assertion is scoped to the HTTP route type', () => {
  // 0.3.0 declares a four-argument `WebUpgradeRoute.handler` beside
  // `WebRoute.handler`. A whole-file scan reads that as HTTP drift.
  assert.ok(/handlerParameterListsInType\(webServer, 'WebRoute'\)/u.test(probe), 'the assertion scopes to WebRoute')
  assert.ok(/function isUpgradeSignature/u.test(probe), 'the upgrade shape is named, not counted')
})

test('probe: the admission assertion accepts the method-shorthand declaration', () => {
  // `admit(request: X): PeerAdmission {` has no dot and no colon before the
  // parenthesis; the previous pattern required a second `(` and answered "no
  // admit" for the shape 0.3.0 actually ships.
  assert.ok(/function connectionAdmissionProbe/u.test(probe), 'the admission predicate is extracted and testable')
  assert.ok(/\?<!\[\\w\$\.\]\)admit/u.test(probe), 'the predicate matches a bare declaration site')
})

test('probe: an npm-installed web Host tree resolves through its hoisted scope', async () => {
  // Outside the checkout on purpose: a hoisted `node_modules` in an ancestor
  // (a developer with dependencies installed) must not capture the walk-up.
  const root = await mkdtemp(join(tmpdir(), 'dsh-host-layout-'))
  const standaloneRoot = await mkdtemp(join(tmpdir(), 'dsh-host-standalone-'))
  try {
    const scope = join(root, 'node_modules', '@deepseek-ai')
    const dsh = join(scope, 'dsh')
    await mkdir(dsh, { recursive: true })
    await mkdir(join(scope, 'dsh-host-webserver'), { recursive: true })
    // The install root's own manifest is a private profile manifest, not the Host.
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'web-profile-private', version: '9.9.9' }))
    const dshManifest = JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0-rc.4' })
    await writeFile(join(dsh, 'package.json'), dshManifest)

    // Every spelling a caller reasonably passes resolves to the tree root...
    assert.equal(normalizeHostArg(root), root)
    assert.equal(normalizeHostArg(scope), root)
    assert.equal(normalizeHostArg(dsh), root)
    // ...and the manifest predicate accepts the Host package, never the dummy root.
    assert.equal(isHostManifest(dshManifest), true)
    assert.equal(isHostManifest(await readFile(join(root, 'package.json'), 'utf8')), false)
    assert.equal(isHostManifest('{not json'), false)

    // A standalone desktop-style package tree (no hoisted siblings) stays put.
    const desktopManifest = JSON.stringify({ name: '@deepseek-ai/dsh-desktop-runtime', version: '0.3.0-rc.4' })
    await writeFile(join(standaloneRoot, 'package.json'), desktopManifest)
    assert.equal(normalizeHostArg(standaloneRoot), standaloneRoot)
    assert.equal(isHostManifest(desktopManifest), true)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 60 })
    await rm(standaloneRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 60 })
  }
})

test('probe: verify-host-api reads the Host manifest, not the install-root package.json', () => {
  // Regression: on `npm i @deepseek-ai/dsh@0.3.0-rc.4` (the web carrier) the
  // probe read the install root's private manifest, printed the dummy name as
  // the Host version and SKIPped the engines assertion; pointed at the dsh
  // package directory it reported ten phantom "package missing" failures.
  assert.ok(/from '\.\/host-layout\.mjs'/u.test(probe), 'the layout helper is imported')
  assert.ok(/HOST_MANIFEST_CANDIDATES/u.test(probe), 'manifest candidates are shared with the helper')
  assert.ok(/async function readHostManifest/u.test(probe), 'manifest selection is one helper')
  assert.ok(/normalizeHostArg\(resolve\(hostArg\)\)/u.test(probe), '--host is normalised before probing')
  assert.ok(!/host\.readFirst\(\['dsh\/package\.json', 'package\.json'\]\)/u.test(probe), 'the root package.json is no longer accepted blindly')
})
