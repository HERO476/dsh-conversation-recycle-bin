/**
 * `readSessionLogCwd` picks the NEWEST format generation.
 *
 * This exists because the previous rank was `name.includes('v4') ? 0 : …`: it
 * encoded one release's generation number into the reader. A conversation
 * directory that keeps a superseded `.vN` log beside the current one is a
 * normal outcome of the Host's format migration, and the crash-recovery path
 * uses this header to decide which directory a moved log came from — reading
 * the stale generation restores the conversation into the wrong `cwd` with no
 * error anywhere.
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readSessionLogCwd } from '../lib/host/paths.js'

async function makeSessionDir(files) {
  const dir = await mkdtemp(join(tmpdir(), 'crb-generation-'))
  for (const [name, cwd] of Object.entries(files)) {
    await writeFile(join(dir, name), `${JSON.stringify({ type: 'header', version: 4, cwd })}\n`)
  }
  return dir
}

test('session log: the highest generation wins over an older one', async () => {
  const dir = await makeSessionDir({
    'session.v4.jsonl': 'D:\\stale',
    'session.v5.jsonl': 'D:\\current',
  })
  try {
    assert.equal(await readSessionLogCwd(dir), 'D:\\current')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('session log: generation outranks the compression suffix', async () => {
  // Same generation in two encodings, and a LOWER generation that is compressed:
  // the compressed older log must not shadow the newer plaintext one.
  const dir = await makeSessionDir({
    'session.v2.jsonl': 'D:\\older',
    'session.v3.jsonl': 'D:\\newer',
  })
  try {
    assert.equal(await readSessionLogCwd(dir), 'D:\\newer')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('session log: an unversioned log ranks below every versioned one', async () => {
  const dir = await makeSessionDir({
    'session.jsonl': 'D:\\v0',
    'session.v3.jsonl': 'D:\\v3',
  })
  try {
    assert.equal(await readSessionLogCwd(dir), 'D:\\v3')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('session log: a header without cwd is skipped, not returned as empty', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crb-generation-'))
  try {
    await writeFile(join(dir, 'session.v4.jsonl'), `${JSON.stringify({ type: 'header', version: 4 })}\n`)
    await writeFile(join(dir, 'session.v3.jsonl'), `${JSON.stringify({ type: 'header', version: 3, cwd: 'D:\\known' })}\n`)
    assert.equal(await readSessionLogCwd(dir), 'D:\\known')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
