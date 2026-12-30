#!/usr/bin/env node
/**
 * Host-API contract snapshot: does THIS dsh build still look like the one this
 * plugin was written against?
 *
 * `test/` runs against a fake Host, so it cannot answer that. `verify-host-contract.mjs`
 * answers it for a RUNNING Host, but needs a session and a live process. This
 * probe sits in between: it reads the installed Host package and asserts the
 * few shapes the plugin actually depends on, so a runtime upgrade that renames
 * a route kind, changes a handler signature or drops a Slot fails here instead
 * of as "the delete button vanished" on one of the two carriers.
 *
 * It never writes, never mounts, and needs no session.
 *
 * Usage:
 *   node scripts/verify-host-api.mjs [--host=<dir>] [--quiet]
 *
 *   --host  a Host tree: the npm install root, its `node_modules/@deepseek-ai`
 *           scope directory, the `@deepseek-ai/dsh` package directory, or a
 *           desktop `resources/app` / `app.asar`. An npm-installed web Host is
 *           hoisted: the layout helper normalises any of those spellings to
 *           the root that holds `node_modules/@deepseek-ai/dsh-host-webserver`,
 *           and the Host manifest is read from `node_modules/@deepseek-ai/dsh/
 *           package.json` rather than the install root's own package.json.
 *           Defaults to $DSH_HOST_DIR; otherwise the probe looks for
 *           <app.asar>/dsh (Windows desktop), then
 *           $DSH_HOME/profiles/node_modules/@deepseek-ai/dsh.
 *
 *   --allow-missing-host  exit 0 (with an explicit SKIP line) when no Host
 *                         installation is present. For CI runners, which never
 *                         have a desktop Host: a red build there says nothing
 *                         about drift, and a silent green says nothing at all 鈥? *                         so the skip is printed.
 *
 * Exit code: 0 = every assertion holds, 1 = drift found, 2 = host not found.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync, statSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join, resolve } from 'node:path'
import { HOST_MANIFEST_CANDIDATES, isHostManifest, normalizeHostArg } from './host-layout.mjs'

const args = process.argv.slice(2)
const quiet = args.includes('--quiet')
const allowMissingHost = args.includes('--allow-missing-host')
/** Release-time mode: a missing Host is a FAILURE, never a skip. */
const requireHost = args.includes('--require-host')
/** Record the assertion list for this Host build (used to refresh the snapshot). */
const writeSnapshotPath = args.find((value) => value.startsWith('--write-snapshot='))?.slice('--write-snapshot='.length) ?? ''
/**
 * Compare against a committed assertion list. Only the NAMES are compared: the
 * pass/fail values depend on the Host that is installed, while the list of
 * assertions is what a refactor can silently drop. This is what lets a
 * Host-less CI runner notice that someone deleted a contract check.
 */
const snapshotPath = args.find((value) => value.startsWith('--snapshot='))?.slice('--snapshot='.length) ?? ''
const hostArg = args.find((value) => value.startsWith('--host='))?.slice('--host='.length)
  ?? process.env.DSH_HOST_DIR
  ?? ''

/**
 * Every `handler(...)` declaration in a Host source file.
 *
 * Two earlier versions of this extraction were wrong in opposite directions. The
 * first (`/handler\s*\(req[^)]*res[^)]*\)/`) matched a four-argument list as
 * happily as a two-argument one. The second (`/handler\s*[:(].../`) only ever
 * matched the `handler: (…) =>` property form: its `(` alternative consumed the
 * paren and then demanded another one, so `const handler = (req, res, peer) =>`
 * and the method shorthand `handler(req, res) {}` produced NO MATCH and the
 * assertion failed with "no parameter list found" — a false red on a healthy
 * Host that merely changed declaration style.
 *
 * `[=:]` instead of `[:(]` covers the assignment form; the property form still
 * works; the lookbehind keeps `responder.handler(req, res)` (a CALL site, which
 * says nothing about the declared shape) out of the result.
 * @param {string} source
 * @returns {string[][]} one entry per parameter list, split on commas
 */
function handlerParameterLists(source) {
  const lists = []
  const pattern = /(?<![.\w$])handler\b\s*(?:[=:]\s*)?(?:async\s+)?(?:function\s*(?:[A-Za-z_$][\w$]*\s*)?)?\(([^()]*)\)/gu
  let match
  while ((match = pattern.exec(source)) !== null) {
    lists.push(match[1].split(',').map((part) => part.trim()).filter((part) => part !== ''))
  }
  return lists
}

/**
 * The `handler` parameter list declared INSIDE one named type or interface.
 *
 * Host 0.3.0 added `WebUpgradeRoute.handler(req, socket, head, peer?)` — a four
 * argument WebSocket-upgrade handler beside the three argument HTTP one. The
 * whole-file scan above then answered "the handler signature widened", which is
 * a false red: the HTTP route contract the plugin actually uses was untouched,
 * and a different route kind had grown a different arity. Anchor the assertion
 * on the `WebRoute` member and keep the whole-file scan as the fallback for
 * builds that declare the route inline.
 *
 * @param {string} source
 * @param {string} typeName e.g. `WebRoute`
 * @returns {string[][]} parameter lists found inside that declaration only
 */
function handlerParameterListsInType(source, typeName) {
  const pattern = new RegExp(
    `(?:export\\s+)?(?:declare\\s+)?(?:interface\\s+${typeName}\\b|type\\s+${typeName}\\s*=)`,
    'u',
  )
  const match = pattern.exec(source)
  if (match === null) return []
  // Walk to the first `{` that opens the declaration body, then to its closing
  // brace while tracking nesting: a type literal nests braces inside members
  // (`Config: z<{ … }>`, callbacks), and stopping at the first `}` would read
  // only the first member.
  const open = source.indexOf('{', match.index + match[0].length)
  if (open === -1) return []
  let depth = 0
  let close = -1
  for (let index = open; index < source.length; index += 1) {
    const ch = source[index]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        close = index
        break
      }
    }
  }
  if (close === -1) return []
  return handlerParameterLists(source.slice(open, close + 1))
}

/**
 * Is this parameter list the WebSocket-upgrade shape (`(req, socket, head, peer?)`)?
 *
 * Used only by the whole-file fallback, where upgrade and HTTP handlers sit in
 * the same text. Naming the shape beats counting arguments: an upgrade handler
 * that legitimately carries four parameters must not read as HTTP drift.
 * @param {string[]} params
 * @returns {boolean}
 */
function isUpgradeSignature(params) {
  if (!Array.isArray(params) || params.length < 3) return false
  return /^(?:socket|sock)\b/iu.test(params[1] ?? '') && /^(?:head|buffer)\b/iu.test(params[2] ?? '')
}

/**
 * The Host lines this release was actually exercised on.
 *
 * `engines.dsh` is an open range on purpose (a hard upper bound makes the Host
 * throw instead of loading), so the probe has to say when the installed build is
 * outside the set anyone ran. Adding a line here is a claim about testing, so it
 * belongs next to the run that produced it, not in a version compare.
 */
const REGRESSION_TESTED_HOST_LINES = ['0.2', '0.3', '0.4']

/**
 * Does this Host's connection package still expose an admission API?
 *
 * Two shapes have shipped: `requestRejection(req)` (through 0.2.2) and
 * `admit(request)` (0.2.3+). Either keeps the plugin's fence working; BOTH
 * missing means every mutation must be refused, which is why this is asserted
 * against the Host source rather than discovered at request time.
 *
 * The match is deliberately narrow — a declaration site or a member call, never
 * the bare word — because the prose in this package says "admit the route"
 * constantly. It must still accept the method-shorthand declaration
 * (`admit(request: X): PeerAdmission {`), which has no dot and no `:` before the
 * parenthesis.
 * @param {string} source
 * @returns {boolean}
 */
function connectionAdmissionProbe(source) {
  return /requestRejection\s*[:(]|\.admit\s*\(|(?<![\w$.])admit\s*(?::\s*)?\(/u.test(source)
}

/**
 * Prove the admission probe above can fail, and can see the shape 0.3.0 uses.
 * @returns {string | null} a description of the failing sample, or `null`
 */
function connectionAdmissionSelfTest() {
  const samples = [
    ['method shorthand', 'admit(request: ConnectionTrustRequest): PeerAdmission {', true],
    ['typed property', 'readonly admission: { admit: (request: X) => PeerAdmission }', true],
    ['member call', 'return connection.admit(request)', true],
    ['legacy', 'requestRejection(request: IncomingMessage): number | undefined', true],
    ['legacy call', 'const status = connection.requestRejection(req)', true],
    ['prose only', 'the connection layer will admit the route before calling the handler', false],
    ['unrelated word', 'readmission(scope)', false],
  ]
  for (const [name, source, expected] of samples) {
    const actual = connectionAdmissionProbe(source)
    if (actual !== expected) return `self-test (${name}): answered ${actual}, expected ${expected}`
  }
  return null
}

/**
 * Replace comments (and optionally string bodies) with spaces, preserving every
 * index.
 *
 * The root check must see CODE only: the JSDoc explaining the Cordis 4.2 trap
 * legitimately contains the text `ctx.root`, and a naive scan flags the very
 * comment that documents the fix. String bodies are masked for the READ scan
 * (so a message that mentions `ctx.root` is not a read) but preserved for the
 * SYMBOL scan, where `Symbol.for('cordis.root')` lives inside a literal.
 * @param {string} source
 * @param {boolean} [maskStrings]
 * @returns {string}
 */
function maskCommentsAndStrings(source, maskStrings = true) {
  const out = source.split('')
  let state = 'code'
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index]
    const next = source[index + 1]
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line'; out[index] = ' '; out[index + 1] = ' '; index += 1; continue }
      if (ch === '/' && next === '*') { state = 'block'; out[index] = ' '; out[index + 1] = ' '; index += 1; continue }
      if (ch === "'") { state = 'single'; continue }
      if (ch === '"') { state = 'double'; continue }
      if (ch === '`') { state = 'template'; continue }
      continue
    }
    if (state === 'line') {
      if (ch === '\n') state = 'code'
      else out[index] = ' '
      continue
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; out[index] = ' '; out[index + 1] = ' '; index += 1; continue }
      if (ch !== '\n') out[index] = ' '
      continue
    }
    // String/template body: optionally blank it, but keep the closing quote and escapes.
    if (ch === '\\') {
      if (maskStrings === true) {
        out[index] = ' '
        if (index + 1 < source.length) { out[index + 1] = ' '; index += 1 }
      } else {
        index += 1
      }
      continue
    }
    if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"') || (state === 'template' && ch === '`')) {
      state = 'code'
      continue
    }
    if (maskStrings === true && ch !== '\n') out[index] = ' '
  }
  return out.join('')
}

/**
 * Does the plugin's root-context read match the Host's Cordis generation?
 *
 * Cordis 4.2 removed the plain `root` property: only `Symbol.for('cordis.root')`
 * exists, and reading `.root` THROWS (`cannot get property "root" without
 * inject`), which aborts activation before a single route is registered. A
 * source-shape gate never saw that, so assert both the symbol access and a
 * guarded legacy read.
 * @param {string} source plugin entry source
 * @param {string} cordisVersion installed or declared Cordis version
 * @returns {string | null} a description of the drift, or null
 */
function rootAccessProblem(source, cordisVersion) {
  const parts = String(cordisVersion ?? '').split('.').map((part) => Number.parseInt(part, 10))
  const [major, minor] = parts
  const needsSymbol = Number.isFinite(major) && Number.isFinite(minor) && (major > 4 || (major === 4 && minor >= 2))
  if (!needsSymbol) return null
  const code = maskCommentsAndStrings(source)
  const reads = [...code.matchAll(/\bctx\s*\??\.\s*root\b/gu)]
  const guarded = [...code.matchAll(/\btry\s*\{/gu)].flatMap((match) => {
    const open = match.index + match[0].lastIndexOf('{')
    let depth = 0
    for (let index = open; index < code.length; index += 1) {
      if (code[index] === '{') depth += 1
      else if (code[index] === '}') {
        depth -= 1
        if (depth === 0) return [[open + 1, index]]
      }
    }
    return []
  })
  const unguarded = reads.filter((read) => !guarded.some(([start, end]) => read.index >= start && read.index < end))
  if (unguarded.length > 0) return 'a ctx.root read is not inside try/catch'
  // Accept both shapes the plugin has shipped: the symbol inline in the access,
  // or a `const ROOT = Symbol.for('cordis.root')` used as `ctx[ROOT]`.
  const withStrings = maskCommentsAndStrings(source, false)
  const symbolConstant = withStrings.match(/const\s+([A-Za-z_$][\w$]*)\s*=\s*Symbol\.for\(['"]cordis\.root['"]\)/u)?.[1] ?? ''
  const key = symbolConstant === '' ? "Symbol\\.for\\(['\"]cordis\\.root['\"]\\)" : `(?:Symbol\\.for\\(['\"]cordis\\.root['\"]\\)|${symbolConstant})`
  if (!new RegExp(`ctx\\s*(?:\\?\\.)?\\s*\\[\\s*${key}\\s*\\]`, 'u').test(withStrings)) {
    return `cordis ${cordisVersion} needs ctx[Symbol.for("cordis.root")]`
  }
  return null
}

/** Prove the root assertion goes red for the pre-fix shape and green for the fix. */
function rootAccessSelfTest() {
  const broken = 'const root = ctx.root'
  const fixed = [
    "const ROOT_CONTEXT_SYMBOL = Symbol.for('cordis.root')",
    'try {',
    '  const root = ctx[ROOT_CONTEXT_SYMBOL]',
    '} catch {}',
    'try {',
    '  const legacy = ctx.root',
    '} catch {}',
  ].join('\n')
  const inline = "try { const root = ctx?.[Symbol.for('cordis.root')] } catch {}"
  // The regression in disguise: the symbol helper exists, but the call site
  // still reads the throwing property directly. A string-only check passed this.
  const helperButUnguarded = [
    "const ROOT_CONTEXT_SYMBOL = Symbol.for('cordis.root')",
    'function rootOf(ctx) {',
    '  try { return ctx[ROOT_CONTEXT_SYMBOL] } catch {}',
    '}',
    'function slotFor(ctx) { const root = ctx.root }',
  ].join('\n')
  if (rootAccessProblem(broken, '4.2.0') === null) return 'root self-test: unguarded ctx.root passed on cordis 4.2'
  if (rootAccessProblem(helperButUnguarded, '4.2.0') === null) return 'root self-test: an unguarded call site passed behind a helper'
  const fixedVerdict = rootAccessProblem(fixed, '4.2.0')
  if (fixedVerdict !== null) return `root self-test: the fixed access failed (${fixedVerdict})`
  if (rootAccessProblem(inline, '4.2.0') !== null) return 'root self-test: the inline symbol access was not recognised'
  const commented = `// never read ctx.root in a comment\n${fixed}`
  if (rootAccessProblem(commented, '4.2.0') !== null) return 'root self-test: a comment mentioning ctx.root was flagged'
  if (rootAccessProblem(broken, '4.1.0') !== null) return 'root self-test: cordis 4.1 was flagged'
  if (rootAccessProblem(fixed, '4.2.0-alpha.2') !== null) return 'root self-test: prerelease 4.2 was not parsed'
  return null
}

/**
 * Is this parameter list the `(req, res, peer?)` contract?
 *
 * Names may differ (`request`/`response`), because a rename is not drift; the
 * ARITY and the optional third argument are. Four or more parameters is drift:
 * the plugin reads the third one as the admitted Peer.
 * @param {string[]} params
 * @returns {boolean}
 */
function isHandlerSignature(params) {
  if (!Array.isArray(params)) return false
  if (params.length !== 2 && params.length !== 3) return false
  const [first, second] = params
  if (!/^(?:req|request)\b/iu.test(first)) return false
  if (!/^(?:res|response)\b/iu.test(second)) return false
  if (params.length === 3 && !/peer/iu.test(params[2])) return false
  return true
}

/**
 * Prove the parser above can fail.
 *
 * A reviewer that cannot be made to go red is decoration. These samples are the
 * shapes a Host upgrade can produce; the last must be refused.
 * @returns {string | null} a description of the failing sample, or `null`
 */
function handlerSignatureSelfTest() {
  const samples = [
    ['req, res', true],
    ['req, res, peer', true],
    ['request, response, peer', true],
    ['req, res, peer, context', false],
    ['peer, req, res', false],
  ]
  for (const [text, expected] of samples) {
    const actual = isHandlerSignature(text.split(',').map((part) => part.trim()))
    if (actual !== expected) return `self-test: (${text}) answered ${actual}, expected ${expected}`
  }
  return null
}

/**
 * Prove the EXTRACTOR can see every declaration shape, and cannot see a call.
 *
 * The signature self-test above only exercises `isHandlerSignature`; it stayed
 * green while the extractor was blind to two of the three shapes a Host can use,
 * which is how a false red reached a release candidate.
 * @returns {string | null} a description of the failing sample, or `null`
 */
function handlerExtractorSelfTest() {
  const samples = [
    ['property', 'register({ kind: "prefix", handler: (req, res, peer) => {} })', 1],
    ['assignment', 'const handler = (req, res, peer) => {}', 1],
    ['shorthand', 'handler(req, res, peer) {}', 1],
    ['async assign', 'const handler = async (req, res) => {}', 1],
    ['call site', 'await responder.handler(req, res)', 0],
    ['member call', 'server.handler(req, res, peer)', 0],
  ]
  for (const [name, source, expected] of samples) {
    const found = handlerParameterLists(source).length
    if (found !== expected) return `self-test (${name}): extracted ${found} list(s), expected ${expected}`
  }
  return null
}

/**
 * Prove the SCOPED extractor reads the HTTP route member and ignores the rest.
 *
 * Host 0.3.0 declares both `WebRoute.handler(req, res, peer?)` and
 * `WebUpgradeRoute.handler(req, socket, head, peer?)` in one file. Reading the
 * whole file reported the upgrade arity as HTTP drift; reading the `WebRoute`
 * body must still see exactly one list, and must keep seeing it when members
 * nest braces or when the declaration is a `type … = { … }` literal.
 * @returns {string | null} a description of the failing sample, or `null`
 */
function handlerTypeScopeSelfTest() {
  const samples = [
    {
      name: 'interface block ignores a later upgrade route',
      source: [
        'export interface WebRoute {',
        '  kind: WebRouteKind',
        '  handler: (req: IncomingMessage, res: ServerResponse, peer?: PeerScope) => void',
        '}',
        'export interface WebUpgradeRoute {',
        '  handler: (req: IncomingMessage, socket: Duplex, head: Buffer, peer?: PeerScope) => void',
        '}',
      ].join('\n'),
      expected: ['req: IncomingMessage', 'res: ServerResponse', 'peer?: PeerScope'],
    },
    {
      name: 'nested braces stay inside the member',
      source: [
        'export type WebRoute = {',
        '  options?: { a: string; b: { c: number } }',
        '  handler: (req, res, peer) => void',
        '}',
        'export type WebUpgradeRoute = { handler: (req, socket, head, peer) => void }',
      ].join('\n'),
      expected: ['req', 'res', 'peer'],
    },
  ]
  for (const sample of samples) {
    const lists = handlerParameterListsInType(sample.source, 'WebRoute')
    if (lists.length !== 1) return `self-test (${sample.name}): extracted ${lists.length} list(s), expected 1`
    if (lists[0].join(',') !== sample.expected.join(',')) {
      return `self-test (${sample.name}): got (${lists[0].join(', ')}), expected (${sample.expected.join(', ')})`
    }
  }
  if (handlerParameterListsInType('export interface Other { handler: (req, res) => void }', 'WebRoute').length !== 0) {
    return 'self-test (absent type): matched a declaration that does not exist'
  }
  if (isUpgradeSignature(['req', 'socket', 'head', 'peer']) !== true) return 'self-test: upgrade shape not recognised'
  if (isUpgradeSignature(['req', 'res', 'peer']) !== false) return 'self-test: HTTP shape read as an upgrade'
  return null
}

/**
 * The assertion names this probe must run, whether or not a Host is installed.
 *
 * The snapshot check used to live after the "no Host" early return, so the one
 * runner that cannot read a Host — CI — was also the runner where the check was
 * unreachable. A Host-less run compared nothing and exited 0 while assertions
 * were being deleted. Comparing against this fixed list makes the deletion
 * visible without a Host; comparing `results` against it makes a silently
 * skipped assertion visible when a Host IS present.
 */
const DECLARED_ASSERTIONS = [
  'host package.json is readable',
  'plugin engines.dsh admits the installed host',
  'plugin root access matches the Host cordis generation',
  'webServer still supports kind "prefix"',
  'webServer handler keeps the (req, res, peer?) signature',
  'connection still exposes requestRejection or admit',
  'client module system keeps __ModuleLoader__.load',
  'client resource stays <id>/client.js',
  'slot sidebar.workspaces.session.menu.item is still contributed',
  'slot conversation.session.header.actions is still contributed',
  'slot shell.overlay is still contributed',
  'slot settings.section is still contributed',
  'client bundle registers under the package name',
  'dsh-workspace still publishes workspace/session-archived',
  'dsh-workspace still publishes workspace/session-unarchiving',
  'host project keys stay bounded at 251 chars',
  'host escapes unsafe code units as ~XXXX',
  'host still ships the projection cache the checkpoint shape belongs to',
  'plugin projectKey reproduces the golden vector',
  'plugin session segment passes a plain id through',
  'plugin session segment escapes a separator',
  'plugin projection version matches the Host checkpoint spec',
]

const results = []
function record(name, ok, detail) {
  results.push({ name, ok })
  if (quiet !== true) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` 鈥?${detail}` : ''}`)
}
function skip(name, why) {
  results.push({ name, ok: true })
  if (quiet !== true) console.log(`SKIP  ${name} 鈥?${why}`)
}

/* ------------------------------------------------------------------ *
 * Host location
 * ------------------------------------------------------------------ */

/** Minimal read-only asar reader: header JSON, then uncompressed entries. */
async function openAsar(path) {
  const { open } = await import('node:fs/promises')
  const handle = await open(path, 'r')
  const head = Buffer.alloc(16)
  await handle.read(head, 0, 16, 0)
  const headerSize = head.readUInt32LE(12)
  const headerBuffer = Buffer.alloc(headerSize)
  await handle.read(headerBuffer, 0, headerSize, 16)
  const header = JSON.parse(headerBuffer.toString('utf8'))
  // The pickle pads the JSON string to a 4-byte boundary; treating the declared
  // length as the data offset shifts every entry by up to 3 bytes and yields
  // "Unexpected token '}'" from an otherwise valid package.json.
  const base = 16 + Math.ceil(headerSize / 4) * 4
  const entry = (relPath) => {
    let node = header
    for (const segment of relPath.split('/').filter(Boolean)) {
      if (!node.files || !node.files[segment]) return null
      node = node.files[segment]
    }
    return node
  }
  return {
    kind: 'asar',
    // An app.asar always nests the runtime under `dsh/`.
    pkgPrefix: 'dsh',
    label: path,
    async read(relPath) {
      const node = entry(relPath)
      if (node === null || node.files) return null
      const buffer = Buffer.alloc(node.size)
      await handle.read(buffer, 0, node.size, base + Number(node.offset))
      return buffer.toString('utf8')
    },
    async readFirst(candidates) {
      for (const candidate of candidates) {
        const text = await this.read(candidate)
        if (text !== null) return text
      }
      return null
    },
    /** Every file path under `prefix` (recursive), as host-relative paths. */
    async list(prefix) {
      const root = entry(prefix)
      if (root === null || !root.files) return []
      const out = []
      const walk = (node, path) => {
        for (const [name, child] of Object.entries(node.files ?? {})) {
          const next = `${path}/${name}`
          if (child.files) walk(child, next)
          else out.push(next)
        }
      }
      walk(root, prefix.replace(/\/+$/, ''))
      return out
    },
    async close() { await handle.close() },
  }
}

function openDirectory(root) {
  // The `dsh/` nesting is an asar-layout detail, not a rule. Inside app.asar the
  // Host packages sit at `dsh/node_modules/@deepseek-ai`; a `--host` package
  // directory or the unpacked `resources/app` tree puts them one level up. A
  // wrong prefix turns every assertion into a false "package missing", which is
  // exactly how this probe used to report 9 phantom drifts.
  const pkgPrefix = existsSync(join(root, 'dsh', 'node_modules', '@deepseek-ai'))
    ? 'dsh'
    : ''
  return {
    kind: 'dir',
    pkgPrefix,
    label: root,
    async read(relPath) {
      const path = join(root, relPath)
      if (existsSync(path) !== true) return null
      return readFile(path, 'utf8')
    },
    async readFirst(candidates) {
      for (const candidate of candidates) {
        const text = await this.read(candidate)
        if (text !== null) return text
      }
      return null
    },
    async list(prefix) {
      const { readdir } = await import('node:fs/promises')
      const out = []
      const walk = async (absolute, relative) => {
        let entries
        try {
          entries = await readdir(absolute, { withFileTypes: true })
        } catch {
          return
        }
        for (const entry of entries) {
          const nextAbsolute = join(absolute, entry.name)
          const nextRelative = `${relative}/${entry.name}`
          if (entry.isDirectory()) await walk(nextAbsolute, nextRelative)
          else out.push(nextRelative)
        }
      }
      await walk(join(root, prefix), prefix.replace(/\/+$/, ''))
      return out
    },
    async close() {},
  }
}

/**
 * Every path an installed desktop Host can live at, most-authoritative first.
 *
 * The old list only knew `app.asar`. Once anything renames that file 鈥?the
 * community purge tool does exactly that, leaving `app.asar.dshpurge-disabled`
 * 鈥?the probe skipped the real Host, fell back to a profile copy of the CLI and
 * reported ten phantom drifts against the wrong package. The unpacked `app/`
 * directory comes first because that is what Electron actually runs whenever
 * app.asar is absent.
 */
function hostCandidates() {
  const resourcesDirs = []
  if (platform() === 'win32') {
    resourcesDirs.push(join(process.env.LOCALAPPDATA ?? '', 'Programs', 'DeepSeek Harness', 'resources'))
    resourcesDirs.push('C:/Users/34332/AppData/Local/Programs/DeepSeek Harness/resources')
  }
  resourcesDirs.push(join(homedir(), 'Applications', 'DeepSeek Harness.app', 'Contents', 'Resources'))
  resourcesDirs.push('/opt/DeepSeek Harness/resources')
  const candidates = []
  for (const resources of resourcesDirs) {
    if (resources === '' || existsSync(resources) !== true) continue
    for (const name of ['app', 'app.asar', 'app.asar.dshpurge-disabled']) {
      const path = join(resources, name)
      if (existsSync(path) === true) candidates.push(resolve(path))
    }
  }
  return candidates
}

/** Open one candidate as a Host reader, or null when it is not a dsh package tree. */
async function probeHost(path) {
  let reader = null
  try {
    reader = statSync(path).isDirectory() ? openDirectory(path) : await openAsar(path)
  } catch {
    return null
  }
  const text = await readHostManifest(reader)
  if (text !== null) return reader
  await reader.close?.()
  return null
}

/**
 * The Host manifest, not just any `package.json` in the selected directory.
 *
 * An npm-installed web Host is a hoisted tree: the install root's own
 * `package.json` is a private profile manifest (`{name:'host034'}`), while the
 * Host package sits at `node_modules/@deepseek-ai/dsh/package.json`. Reading
 * the root file first made the probe announce the dummy name as the Host
 * version and skip the engine check. Only accept a manifest whose package name
 * is actually one of the DSH Host roots.
 */
async function readHostManifest(host) {
  for (const rel of HOST_MANIFEST_CANDIDATES) {
    const text = await host.read(rel)
    if (text !== null && isHostManifest(text)) return text
  }
  return null
}

async function openHost() {
  if (hostArg !== '') {
    if (existsSync(hostArg) !== true) return null
    return probeHost(normalizeHostArg(resolve(hostArg)))
  }
  for (const candidate of hostCandidates()) {
    const reader = await probeHost(candidate)
    if (reader !== null) return reader
  }
  // Last resort, and loudly: a profile copy of `@deepseek-ai/dsh` is usually the
  // CLI, not the desktop runtime this plugin ships against. Silence here is what
  // made the default invocation look like real Host drift.
  const profileRoot = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'profiles', 'node_modules', '@deepseek-ai', 'dsh')
  if (existsSync(profileRoot) === true) {
    console.log(`WARN  no desktop Host tree found; falling back to a profile copy at ${profileRoot}.`)
    console.log('      That is usually the CLI package, not the desktop runtime. Pass --host=<鈥?resources/app> to check the desktop tree.')
    return probeHost(normalizeHostArg(resolve(profileRoot)))
  }
  return null
}

/* ------------------------------------------------------------------ *
 * Assertions
 * ------------------------------------------------------------------ */

/**
 * Resolve a Host package path inside whichever layout was opened. An app.asar
 * nests everything under `dsh/`; an unpacked tree or a package directory does
 * not. Getting this wrong is indistinguishable from real contract drift.
 */
function hostPkg(host, name) {
  const prefix = host?.pkgPrefix ?? 'dsh'
  const inner = `node_modules/@deepseek-ai/${name}`
  return prefix === '' ? inner : `${prefix}/${inner}`
}

/** Compare a version against the plugin's `engines.dsh` without a dependency. */
function satisfiesRange(version, range) {
  // Only the operator the plugin ships is needed: `>=A <B || >=C <D`.
  const alternatives = range.split('||').map((part) => part.trim()).filter(Boolean)
  const parse = (text) => text.split(/[.\-+]/).slice(0, 3).map((piece) => (piece === '' ? 0 : Number.isFinite(Number(piece)) ? Number(piece) : piece))
  const compare = (left, right) => {
    for (let index = 0; index < 3; index += 1) {
      const a = left[index] ?? 0
      const b = right[index] ?? 0
      if (typeof a === 'number' && typeof b === 'number') {
        if (a !== b) return a < b ? -1 : 1
      } else if (String(a) !== String(b)) {
        return String(a) < String(b) ? -1 : 1
      }
    }
    return 0
  }
  for (const alternative of alternatives) {
    const bounds = alternative.match(/(>=|<=|>|<|=)?\s*([0-9][0-9A-Za-z.\-+]*)/g) ?? []
    let holds = true
    for (const bound of bounds) {
      const operator = bound.match(/^(>=|<=|>|<|=)/)?.[0] ?? '='
      const target = parse(bound.replace(/^(>=|<=|>|<|=)/, '').trim())
      const verdict = compare(parse(version), target)
      const ok = operator === '>=' ? verdict >= 0
        : operator === '<=' ? verdict <= 0
          : operator === '>' ? verdict > 0
            : operator === '<' ? verdict < 0
              : verdict === 0
      if (ok !== true) { holds = false; break }
    }
    if (holds) return true
  }
  return false
}

/** Read a committed assertion snapshot, tolerating a missing or malformed file. */
async function readSnapshotQuietly(path) {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'))
    if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.assertions)) return null
    return parsed
  } catch {
    return null
  }
}

/**
 * How a snapshot comparison failed, or null when it holds.
 *
 * Three directions, because each one is a different accident:
 *   missing  — the snapshot names an assertion that no longer runs (deleted).
 *   skipped  — a declared assertion produced no result on this run.
 *   stale    — the snapshot is older than the declaration list, i.e. it would
 *              NOT notice a future deletion. A snapshot that is missing entries
 *              must be refreshed, not silently accepted.
 */
function snapshotProblem(recorded, names) {
  if (recorded === null) return 'the recorded assertion list is not readable'
  const missing = recorded.assertions.filter((name) => !names.includes(name))
  if (missing.length > 0) return `missing: ${missing.join(', ')}`
  const skipped = DECLARED_ASSERTIONS.filter((name) => !names.includes(name))
  if (skipped.length > 0) return `declared but never ran: ${skipped.join(', ')}`
  const stale = DECLARED_ASSERTIONS.filter((name) => !recorded.assertions.includes(name))
  if (stale.length > 0) return `snapshot is stale; it does not record: ${stale.join(', ')}`
  return null
}

/** Host-less variant: compare the snapshot to the fixed declaration list. */
async function checkSnapshotAgainst(names) {
  if (snapshotPath === '') return true
  const recorded = await readSnapshotQuietly(snapshotPath)
  const problem = snapshotProblem(recorded, names)
  console.log(`${problem === null ? 'PASS' : 'FAIL'}  snapshot: every recorded contract assertion still runs — ${problem ?? `${recorded.assertions.length} assertion(s)`}`)
  return problem === null
}

async function main() {
  const host = await openHost()
  if (host === null) {
    if (requireHost === true) {
      console.log('FAIL  --require-host was passed but no dsh installation was found.')
      console.log('      Run this where the desktop app is installed, or set DSH_HOST_DIR.')
      return 2
    }
    if (allowMissingHost === true) {
      // Loud on purpose: a CI run that quietly passes without reading a Host is
      // worse than no gate, because it looks like coverage. Say exactly how much
      // coverage was NOT executed, and against which build it was last proven.
      const recorded = snapshotPath === '' ? null : await readSnapshotQuietly(snapshotPath)
      if (recorded !== null) {
        console.log(`SKIP  no dsh installation found in this runner; ${recorded.assertions.length} host-API assertion(s) were NOT executed.`)
        console.log(`      Last proven on ${recorded.hostVersion}; refresh with:`)
        console.log(`      npm run check:host-api -- --write-snapshot=${snapshotPath}`)
      } else {
        console.log('SKIP  no dsh installation found in this runner; host-API assertions were NOT executed.')
      }
      console.log('      Run this on a machine with the desktop app (or set DSH_HOST_DIR) before releasing.')
      // Deleting an assertion is the one drift a Host-less runner can still
      // detect — which is exactly why it must not sit behind this early return.
      if (await checkSnapshotAgainst(DECLARED_ASSERTIONS) !== true) return 1
      return 0
    }
    console.log('FAIL  host package not found; pass --host=<dir> or set DSH_HOST_DIR')
    return 2
  }

  try {
    const plugin = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
    const hostPkgText = await readHostManifest(host)
    if (hostPkgText === null) {
      record('host package.json is readable', false, 'no DSH Host manifest in the selected tree')
      return 1
    }
    // `hostPackage`, not `hostPkg`: the latter is the path-resolver function.
    const hostPackage = JSON.parse(hostPkgText)
    const hostVersion = String(hostPackage.version ?? '')
    record('host package.json is readable', true, `${hostPackage.name ?? 'unknown'} ${hostVersion} (${host.label})`)

    // `engines.dsh` no longer stops at a minor line: a hard upper bound made the
    // Host REFUSE to load the plugin on an upgrade (a throw, not a warning),
    // which is worse than a build this release was never run against. The trade
    // is that the range now covers untested lines, so say so instead of implying
    // support. The list below is the set of Host lines the release was actually
    // exercised on — 0.2.x through 0.4.x — and a new line has to be added here
    // deliberately, together with the run that justified it.
    const hostLine = hostVersion.split('.').slice(0, 2).join('.')
    if (REGRESSION_TESTED_HOST_LINES.includes(hostLine) !== true) {
      console.log(`WARN  host ${hostVersion} is outside the regression-tested ${REGRESSION_TESTED_HOST_LINES.join(' / ')} line(s): run the full suites and a real delete on this build before shipping.`)
    }

    // 1. The declared engine must still admit the installed build. A wrong
    //    range is silent: the plugin loads and then fails per-request.
    const engine = plugin.engines?.dsh ?? ''
    if (engine === '' || hostVersion === '') {
      skip('plugin engines.dsh admits the installed host', 'no engines.dsh or host version')
    } else {
      record('plugin engines.dsh admits the installed host', satisfiesRange(hostVersion, engine), `${hostVersion} vs ${engine}`)
    }

    // 1b. Cordis 4.2 removed `ctx.root`; an unguarded read THROWS and aborts the
    //     whole Host half before a route exists. This is a runtime API, invisible
    //     to every source-shape assertion below, so check it explicitly. Prefer
    //     the installed package version; fall back to the Host's declared range.
    const cordisPackage = await host.readFirst([`${hostPkg(host, 'cordis')}/package.json`])
    let installedCordis = ''
    try {
      installedCordis = cordisPackage === null ? '' : String(JSON.parse(cordisPackage).version ?? '')
    } catch {
      installedCordis = ''
    }
    const declaredCordis = String(
      hostPackage.dependencies?.['@deepseek-ai/cordis']
        ?? hostPackage.peerDependencies?.['@deepseek-ai/cordis']
        ?? '',
    ).match(/(\d+)\.(\d+)/u)
    const cordisVersion = installedCordis
      || (declaredCordis === null ? '' : `${declaredCordis[1]}.${declaredCordis[2]}.0`)
    const pluginEntry = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
    const rootSelfTest = rootAccessSelfTest()
    const rootProblem = rootAccessProblem(pluginEntry, cordisVersion)
    record(
      'plugin root access matches the Host cordis generation',
      rootSelfTest === null && rootProblem === null,
      rootSelfTest
        ?? `${cordisVersion === '' ? 'cordis version unknown' : `cordis ${cordisVersion}`}${rootProblem ? `: ${rootProblem}` : ''}`,
    )

    // 2. `webServer.register({kind:'prefix'})` 鈥?the whole Host half hangs off
    //    this one call. `handler(req, res)` owns the response lifecycle.
    const webServer = await host.readFirst([`${hostPkg(host, 'dsh-host-webserver')}/src/index.ts`, `${hostPkg(host, 'dsh-host-webserver')}/lib/index.js`])
    if (webServer === null) {
      record('host exposes dsh-host-webserver', false, 'package missing')
    } else {
      record('webServer still supports kind "prefix"', /'exact'\s*\|\s*'prefix'|"exact"\s*\|\s*"prefix"|kind===\"prefix\"|kind:'prefix'/.test(webServer))
      // 0.2.3-alpha.2 passes the admitted Peer as an optional third argument
      // (`handler(req, res, peer?)`), so accepting only the two-argument form
      // turned a healthy alpha Host into a false red. 0.3.0 then added a
      // four-argument `WebUpgradeRoute.handler`, which the whole-file scan read
      // as HTTP drift on a healthy build; scope the scan to `WebRoute` and fall
      // back to the file only when that declaration is written inline.
      const scopedLists = handlerParameterListsInType(webServer, 'WebRoute')
      const handlerLists = scopedLists.length > 0 ? scopedLists : handlerParameterLists(webServer)
      const accepted = handlerLists.filter(isHandlerSignature)
      const widened = handlerLists.filter((params) => params.length >= 4 && isUpgradeSignature(params) !== true)
      const selfTest = handlerSignatureSelfTest() ?? handlerExtractorSelfTest() ?? handlerTypeScopeSelfTest()
      const scope = scopedLists.length > 0 ? 'WebRoute member' : 'whole file'
      record(
        'webServer handler keeps the (req, res, peer?) signature',
        selfTest === null && accepted.length > 0 && widened.length === 0,
        selfTest ?? (handlerLists.length === 0
          ? 'no handler(...) parameter list found'
          : `${scope}: ${handlerLists.map((params) => `(${params.join(', ')})`).join(' | ')}`),
      )
    }

    // 2b. The plugin's admission probe reads `requestRejection` through
    //     0.2.2-rc.5 and `admit` on 0.2.3-alpha.2+. Either one keeps the route
    //     gated; neither means `requireConnection` must refuse every mutation.
    const connection = await host.readFirst([
      `${hostPkg(host, 'dsh-client-connection')}/src/rpc-host.ts`,
      `${hostPkg(host, 'dsh-client-connection')}/lib/types/rpc-host.d.ts`,
      `${hostPkg(host, 'dsh-client-connection')}/lib/index.js`,
    ])
    if (connection === null) {
      record('connection still exposes requestRejection or admit', false, 'package missing')
    } else {
      // `\badmit\b` used to match the word inside prose and comments ("admit the
      // route before invoking the handler"), so a Host that removed the method
      // still passed. Require a member call or a declaration site instead — and
      // accept the METHOD-SHORTHAND declaration `admit(request: X): Y {`, which
      // 0.3.0 uses. The previous pattern put the `(` inside the `[:(]` class and
      // then demanded a second one, so that one shape answered "no admit" and a
      // healthy Host went red (the same defect the handler extractor had).
      const admissionSelfTest = connectionAdmissionSelfTest()
      record(
        'connection still exposes requestRejection or admit',
        admissionSelfTest === null && connectionAdmissionProbe(connection),
        admissionSelfTest ?? undefined,
      )
    }

    // 3. The client-module contract: `load({id, factory})` plus the
    //    `<row.id>/client.js` resource rule the bundle URL depends on.
    const clientModules = await host.readFirst([`${hostPkg(host, 'dsh-client-modules')}/src/client/system.ts`, `${hostPkg(host, 'dsh-client-modules')}/lib/index.js`])
    if (clientModules === null) {
      record('host exposes dsh-client-modules', false, 'package missing')
    } else {
      record('client module system keeps __ModuleLoader__.load', clientModules.includes('__ModuleLoader__'))
      record('client resource stays <id>/client.js', /client\.js/.test(clientModules))
    }

    // 4. Every Slot the Client renders into must still be contributed by some
    //    Host package. A renamed Slot is invisible: nothing errors, the entry
    //    simply never renders. The owner list is scanned by folder rather than
    //    by a fixed filename 鈥?a Slot can be injected from a mount module the
    //    package adds at any point in its life.
    const slots = [
      { slot: 'sidebar.workspaces.session.menu.item', owners: ['dsh-client-ui-workspace'] },
      { slot: 'conversation.session.header.actions', owners: ['dsh-client-ui-agent-preset', 'dsh-client-ui-conversation'] },
      { slot: 'shell.overlay', owners: ['dsh-client-ui-shell', 'dsh-client-ui-agent-team', 'dsh-client-ui-settings'] },
      { slot: 'settings.section', owners: ['dsh-client-ui-settings', 'dsh-client-ui-settings-plugins'] },
    ]
    const TEXT_FILE = /\.(ts|tsx|js|mjs|md|json)$/u
    for (const { slot, owners } of slots) {
      let found = false
      for (const owner of owners) {
        const base = hostPkg(host, owner)
        const paths = [
          ...await host.list(`${base}/src/client`),
          ...await host.list(`${base}/lib`),
          `${base}/README.md`,
        ].filter((path) => TEXT_FILE.test(path))
        for (const path of paths.slice(0, 60)) {
          const text = await host.read(path)
          if (text !== null && text.includes(slot)) { found = true; break }
        }
        if (found) break
      }
      record(`slot ${slot} is still contributed`, found)
    }

    // 5. The Client registers under the package name: the boot graph keys rows
    //    by `package.json#name`, and a mismatch aborts web boot outright.
    const clientSource = await readFile(new URL('../client.js', import.meta.url), 'utf8')
    const declaredId = clientSource.match(/id:\s*'([^']+)'/)?.[1] ?? ''
    record('client bundle registers under the package name', declaredId === plugin.name, `id=${declaredId || 'missing'} name=${plugin.name}`)

    // 6. The archive lifecycle events the "archive 鈫?recycle bin" path hangs off.
    //    `ctx.on` ACCEPTS an event name nobody publishes (Cordis creates the hook
    //    list on demand), so a rename would not throw: the feature would simply
    //    never fire while the UI kept promising a 30-day cleanup. Assert the
    //    publisher, not our own listener.
    const workspaceRegistry = await host.readFirst([
      `${hostPkg(host, 'dsh-workspace')}/src/index.ts`,
      `${hostPkg(host, 'dsh-workspace')}/lib/index.js`,
    ])
    if (workspaceRegistry === null) {
      record('host exposes dsh-workspace (archive events)', false, 'package missing')
    } else {
      // Plain substring checks on purpose: the assertion is "this package still
      // names the events", and a regex here would be one more thing to escape
      // wrong on the two source layouts the probe has to read.
      record(
        'dsh-workspace still publishes workspace/session-archived',
        workspaceRegistry.includes('workspace/session-archived'),
      )
      record(
        'dsh-workspace still publishes workspace/session-unarchiving',
        workspaceRegistry.includes('workspace/session-unarchiving'),
      )
    }

    // 7. Data-layout golden vectors. The plugin reimplements Host-PRIVATE
    //    encodings 鈥?project directory keys, session path segments, the
    //    projection checkpoint shape 鈥?and none of that is a public API. A
    //    silent change there restores a conversation into the wrong directory,
    //    or titles every row blank, with no error anywhere. Assert both sides:
    //    the Host source still contains the rules, and this plugin still
    //    produces the documented output for a fixed input set.
    const format = await host.readFirst([
      `${hostPkg(host, 'dsh-session-persistence-jsonl')}/src/format.ts`,
      `${hostPkg(host, 'dsh-session-persistence-jsonl')}/lib/index.js`,
    ])
    if (format === null) {
      record('host exposes dsh-session-persistence-jsonl', false, 'package missing')
    } else {
      record('host project keys stay bounded at 251 chars', format.includes('251'))
      record('host escapes unsafe code units as ~XXXX', /padStart\(4,\s*'0'\)|~[0-9A-F]{4}/.test(format))
      const projectionCache = await host.readFirst([
        `${hostPkg(host, 'dsh-session-projection-cache')}/src/index.ts`,
        `${hostPkg(host, 'dsh-session-projection-cache')}/lib/index.js`,
      ])
      record(
        'host still ships the projection cache the checkpoint shape belongs to',
        projectionCache !== null,
        projectionCache === null ? 'dsh-session-projection-cache missing' : undefined,
      )
    }
    const { projectKey, encodeSessionSegment } = await import('../lib/host/paths.js')
    const keyVector = projectKey('D:\\Work')
    record('plugin projectKey reproduces the golden vector', keyVector === '--D-Work--', keyVector)
    record('plugin session segment passes a plain id through', encodeSessionSegment('session-1') === 'session-1')
    record('plugin session segment escapes a separator', encodeSessionSegment('a/b') === 'a~002Fb', encodeSessionSegment('a/b'))
    const gatewaySource = await readFile(new URL('../lib/host/gateway.js', import.meta.url), 'utf8')
    const pluginProjection = Number((gatewaySource.match(/PROJECTION_VERSION\s*=\s*(\d+)/) ?? [])[1])
    // The previous version of this assertion only grepped the PLUGIN's own
    // source for `= 7`, so a Host bump to 8 left it green while every row
    // silently lost its title. Compare against the Host's own checkpoint spec.
    const projectionSpec = await host.readFirst([
      `${hostPkg(host, 'dsh-session-projection-cache')}/src/spec.ts`,
      `${hostPkg(host, 'dsh-session-projection-cache')}/lib/index.js`,
    ])
    const hostProjection = projectionSpec === null
      ? null
      : Number(((projectionSpec.match(/version:\s*(\d+)/) ?? [])[1]))
    record(
      'plugin projection version matches the Host checkpoint spec',
      Number.isFinite(pluginProjection) && hostProjection !== null && pluginProjection === hostProjection,
      `host ${hostProjection} vs plugin ${pluginProjection}`,
    )

    if (writeSnapshotPath !== '') {
      const snapshot = { hostVersion, assertions: results.map((item) => item.name) }
      await writeFile(writeSnapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
      if (quiet !== true) console.log(`\nsnapshot written: ${writeSnapshotPath} (${snapshot.assertions.length} assertion(s), host ${hostVersion})`)
    }
    if (snapshotPath !== '') {
      const names = results.map((item) => item.name)
      const recorded = await readSnapshotQuietly(snapshotPath)
      const problem = snapshotProblem(recorded, names)
      record(
        'snapshot: every recorded contract assertion still runs',
        problem === null,
        problem ?? `${recorded.assertions.length} assertion(s)`,
      )
    }

    const failed = results.filter((item) => item.ok !== true)
    if (failed.length > 0) {
      console.log(`\n${failed.length} contract assertion(s) drifted. Re-read the plugin against this host build before releasing.`)
      return 1
    }
    if (quiet !== true) console.log('\nHost API contract holds.')
    return 0
  } finally {
    await host.close()
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error('probe error:', error?.message ?? error)
    process.exit(2)
  })
