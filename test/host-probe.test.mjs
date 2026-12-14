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
import { readFile } from 'node:fs/promises'
import test from 'node:test'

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
