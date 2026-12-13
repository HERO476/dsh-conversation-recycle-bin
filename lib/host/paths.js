/**
 * Filesystem locations this plugin needs.
 *
 * DSH home precedence mirrors `@deepseek-ai/dsh-home-paths`: an explicit
 * `$DSH_HOME`, then `~/.dsh`. A blank override counts as unset and must never
 * resolve to the current working directory (the historical bug that made a
 * plugin's data "disappear" when the Host was started from another directory).
 *
 * Session directories are discovered by scanning `<DSH_HOME>/sessions/<slug>/`
 * instead of re-implementing the slug encoding: the slug is a Host implementation
 * detail, while the session id directory name is part of the durable identity.
 * The same encoding is reconstructed only by crash recovery (`recoverSessionLog`
 * in `host/api.js`), where the moved log header is the sole remaining source of
 * its original cwd and there is no directory left to scan.
 */
import { createReadStream } from 'node:fs'
import { cp, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

/**
 * Resolve the harness home exactly like `@deepseek-ai/dsh-home-paths`:
 * explicit `$DSH_HOME` (with `~` expansion) wins over `~/.dsh`, and the result
 * is absolute. A blank override counts as unset and must never resolve to the
 * current working directory.
 */
export function resolveDshHome(env = process.env, home = homedir()) {
  const configured = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (configured === '') return join(home, '.dsh')
  if (configured === '~') return resolve(home)
  if (configured.startsWith('~/') || configured.startsWith('~\\')) {
    return resolve(join(home, configured.slice(2)))
  }
  return resolve(configured)
}

/**
 * Durable data uses the historical `delete-conversation` namespace on purpose:
 * the package was renamed to `dsh-conversation-recycle-bin`, but reusing the old
 * directory keeps an existing recycle bin and audit trail visible. Do not change
 * `pluginId` without a migration.
 *
 * @param {string} dshHome
 * @param {{ pluginId?: string }} [options]
 */
export function resolveDataPaths(dshHome, { pluginId = 'delete-conversation' } = {}) {
  const dataDir = join(dshHome, pluginId)
  return {
    dshHome,
    dataDir,
    trashDir: join(dataDir, 'trash'),
    auditFile: join(dataDir, 'audit.jsonl'),
    // The "archive → recycle bin" opt-in. Plugin-owned state, not config: the
    // row config is read-only at runtime, so a Settings-page decision needs its
    // own durable file. Kept inside the same historical `delete-conversation`
    // namespace as the bin, so uninstall/reinstall does not re-ask the question.
    autoArchiveFile: join(dataDir, 'auto-archive.json'),
    sessionsRoot: join(dshHome, 'sessions'),
    storagesDir: join(dshHome, 'storages'),
    workspaceFile: join(dshHome, 'storages', 'workspace.json'),
    projectionCacheFile: join(dshHome, 'storages', 'session_projcache.json'),
  }
}

/**
 * Inverse of the Host's `encodeSegment`: unsafe UTF-16 units become `~XXXX`.
 * Session ids are normally `session-<uuid>` or a bare UUID and therefore stay
 * literal; decoding is a compatibility fallback, not the primary lookup.
 */
export function decodeSessionSegment(name) {
  return String(name).replace(/~([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
}

/**
 * The Host's project-directory key for a session cwd.
 *
 * Recovery needs the exact directory a moved log came from, and the log itself
 * is the only place its cwd still exists. This mirrors
 * `@deepseek-ai/dsh-session-persistence-jsonl`'s `projectKey` (separators and
 * drive colons become `-`, unsafe code units escape as `~XXXX`, bounded to
 * 251 chars) so a reconstructed path is byte-identical to the original one.
 */
export function projectKey(cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i += 1) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

/** The Host's path encoding for one session id; ids normally need no escaping. */
export function encodeSessionSegment(sessionId) {
  const raw = String(sessionId ?? '')
  if (raw.length === 0) throw new Error('cannot encode an empty session id')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
  }
  return out
}

const SESSION_HEADER_BYTE_LIMIT = 256 * 1024

/** Read the first line of a plain `.jsonl` log without loading the whole file. */
async function readFirstLine(file) {
  let handle
  try {
    handle = await open(file, 'r')
    // Same budget the zstd reader enforces: a header that does not fit is not a
    // header. Returning a truncated line only made JSON.parse fail one call
    // later, so both readers now agree on what "unreadable" means.
    const buffer = Buffer.alloc(SESSION_HEADER_BYTE_LIMIT)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const text = buffer.subarray(0, bytesRead).toString('utf8')
    const newline = text.indexOf('\n')
    if (newline !== -1) return text.slice(0, newline)
    if (bytesRead === buffer.length) throw new Error('session header is too large')
    return text
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * Read the first line of a zstd-compressed log, stopping after the header.
 *
 * `node:zlib` only gained zstd in Node 22.15, which is this package's floor,
 * so the codec is loaded lazily and an older runtime simply fails recovery
 * (the caller keeps refusing) instead of failing to import the plugin.
 */
async function readZstdFirstLine(file) {
  const zlib = await import('node:zlib')
  const createDecoder = zlib.createZstdDecompress
  if (typeof createDecoder !== 'function') throw new Error('zstd decompression is unavailable on this Node runtime')
  return new Promise((resolve, reject) => {
    const decoder = createDecoder()
    const input = createReadStream(file)
    let text = ''
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      input.destroy()
      decoder.destroy()
      if (error !== undefined) reject(error)
      else resolve(value)
    }
    input.on('error', (error) => finish(error))
    decoder.on('error', (error) => finish(error))
    decoder.on('data', (chunk) => {
      text += chunk.toString('utf8')
      const newline = text.indexOf('\n')
      if (newline !== -1) finish(undefined, text.slice(0, newline))
      else if (text.length > SESSION_HEADER_BYTE_LIMIT) finish(new Error('session header is too large'))
    })
    decoder.on('end', () => finish(undefined, text.split('\n')[0]))
    input.pipe(decoder)
  })
}

/**
 * The `cwd` recorded in a session log's first header line, or null when the
 * directory has no readable log. Used only to reconstruct the original path of
 * a log a crashed hard delete already moved into the recycle bin.
 */
/** Error codes that mean "ask again later", never "this will never work". */
const TRANSIENT_FS_CODES = new Set(['EACCES', 'EPERM', 'EBUSY', 'EMFILE', 'ENFILE', 'EAGAIN'])

export async function readSessionLogCwd(sessionDir) {
  let names = []
  try {
    names = (await readdir(sessionDir)).filter((name) => /\.jsonl(?:\.zstd)?$/u.test(name))
  } catch (error) {
    // Only "not there" is a definitive answer. A locked or forbidden directory
    // says nothing about the header, so it must not become "unrecoverable".
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    throw error
  }
  // Highest format generation first, then the compressed artifact of that
  // generation before a plaintext one. The previous rank hard-coded `v4`
  // (`name.includes('v4') ? 0 : …`), which read correctly only while 0.3.x was
  // the newest generation: a later `.v5` log would have sorted BELOW the stale
  // `.v4` one left behind by the migration, and a crashed-delete recovery would
  // have restored the conversation into the old `cwd`. Generations are numeric,
  // so compare the number the Host actually wrote.
  const generationOf = (name) => {
    const match = /\.v([0-9]+)\.jsonl(?:\.zstd)?$/u.exec(name)
    return match === null ? 0 : Number(match[1])
  }
  const ranked = names.sort((left, right) => {
    const byGeneration = generationOf(right) - generationOf(left)
    if (byGeneration !== 0) return byGeneration
    const leftCompressed = left.endsWith('.zstd') ? 0 : 1
    const rightCompressed = right.endsWith('.zstd') ? 0 : 1
    return leftCompressed - rightCompressed
  })
  for (const name of ranked) {
    try {
      const file = join(sessionDir, name)
      const line = name.endsWith('.zstd') ? await readZstdFirstLine(file) : await readFirstLine(file)
      const parsed = JSON.parse(line)
      if (parsed !== null && typeof parsed === 'object' && typeof parsed.cwd === 'string' && parsed.cwd !== '') {
        return parsed.cwd
      }
    } catch (error) {
      // A corrupt header is worth skipping; a transient lock is not, because
      // the caller would report the log as permanently unreadable.
      if (TRANSIENT_FS_CODES.has(error?.code) || TRANSIENT_FS_CODES.has(error?.cause?.code)) throw error
    }
  }
  return null
}

/** Find `<sessionsRoot>/<slug>/<sessionId>`; null when the session has no log. */
export async function findSessionDir(sessionsRoot, sessionId) {
  let dirents
  try {
    dirents = await readdir(sessionsRoot, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  const candidates = []
  for (const dirent of dirents) {
    if (dirent.isDirectory()) candidates.push(join(sessionsRoot, dirent.name, sessionId))
  }
  for (const candidate of candidates) {
    try {
      const info = await stat(candidate)
      if (info.isDirectory()) return candidate
    } catch {
      // Not in this slug; fall through to the encoded-name pass.
    }
  }
  // Encoded id fallback (only needed for ids containing unsafe characters).
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue
    const slugDir = join(sessionsRoot, dirent.name)
    let entries
    try {
      entries = await readdir(slugDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isDirectory() && decodeSessionSegment(entry.name) === sessionId) {
        return join(slugDir, entry.name)
      }
    }
  }
  return null
}

/**
 * Best-effort removal of the per-session projection checkpoint. The checkpoint
 * is derived state and self-heals, so a failure here is reported nowhere and
 * never blocks the deletion transaction.
 */
export async function removeProjectionCheckpoint(storagesDir, sessionId) {
  await rm(join(storagesDir, 'session_projcache', 'sessions', `${sessionId}.json`), { force: true }).catch(() => {})
}

/** Rename across volumes safely (the recycle bin normally shares the volume). */
export async function moveDirectory(from, to) {
  await mkdir(dirname(to), { recursive: true })
  try {
    await rename(from, to)
    return
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
  }
  // Cross-volume: copy beside the destination and rename it into place, so a
  // crash can never leave a half-written `to` that a later restore would treat
  // as a complete log. The source is removed only after that rename succeeds.
  const partial = `${to}.partial-${process.pid}-${Date.now()}`
  try {
    await cp(from, partial, { recursive: true, errorOnExist: true, force: false })
    await rename(partial, to)
  } catch (error) {
    await rm(partial, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  await rm(from, { recursive: true, force: true })
}

/** Read one JSON file; `undefined` for ENOENT, throws for malformed content. */
export async function readJsonFile(filePath) {
  let raw
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
  try {
    return JSON.parse(raw)
  } catch (error) {
    throw new Error(`malformed JSON at ${filePath}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
