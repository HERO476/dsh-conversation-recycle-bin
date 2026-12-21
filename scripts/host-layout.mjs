/**
 * Host tree layout resolution shared by `verify-host-api` and its tests.
 *
 * The same DSH release ships in three shapes, and each puts the Host manifest
 * and its sibling packages at a different relative path:
 *
 *   app.asar (Windows desktop)  dsh/package.json + dsh/node_modules/@deepseek-ai/*
 *   unpacked desktop / package  package.json + node_modules/@deepseek-ai/*
 *   npm-installed web Host      node_modules/@deepseek-ai/dsh/package.json
 *                               + node_modules/@deepseek-ai/<sibling>/...
 *     (this is the ordinary hoisted tree `npm i @deepseek-ai/dsh` produces;
 *      the install root's own package.json is a profile/private manifest and
 *      must never be mistaken for the Host package)
 *
 * `--host=` has historically accepted the first two shapes. The npm shape is
 * what a web Host installed with `npm i @deepseek-ai/dsh@0.3.0-rc.4` actually
 * looks like; pointing the probe at it used to read the dummy root manifest
 * (WARN "host host034 is outside the regression-tested ... line(s)" + SKIP
 * engines) or, when pointed at the dsh package directory, fail ten assertions
 * with "package missing" because sibling packages are hoisted to the root.
 */
import { existsSync as fsExistsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/** Package names that identify a Host tree root manifest. */
export const HOST_PACKAGE_NAMES = new Set([
  '@deepseek-ai/dsh',
  '@deepseek-ai/dsh-desktop',
  '@deepseek-ai/dsh-desktop-runtime',
])

/** Where the Host manifest may sit inside an opened tree, most specific first. */
export const HOST_MANIFEST_CANDIDATES = [
  'dsh/package.json',
  'node_modules/@deepseek-ai/dsh/package.json',
  'package.json',
]

export function isDshHostPackageName(name) {
  return typeof name === 'string' && HOST_PACKAGE_NAMES.has(name)
}

export function isHostManifest(text) {
  if (typeof text !== 'string' || text === '') return false
  try {
    return isDshHostPackageName(JSON.parse(text)?.name)
  } catch {
    return false
  }
}

/**
 * Resolve the directory that holds the hoisted `node_modules/@deepseek-ai`
 * tree. Accepts the install root itself, or the `@deepseek-ai` scope directory
 * or `@deepseek-ai/dsh` package directory inside it, and walks up to the root
 * that has the sibling Host packages. A tree without hoisted siblings (asar,
 * unpacked desktop, a standalone package) is returned unchanged.
 */
export function normalizeHostArg(dir, exists = fsExistsSync) {
  const abs = resolve(dir)
  const hasHoistedScope = (candidate) => exists(join(candidate, 'node_modules', '@deepseek-ai', 'dsh-host-webserver'))
  if (hasHoistedScope(abs)) return abs
  let current = abs
  for (let depth = 0; depth < 3; depth += 1) {
    const parent = dirname(current)
    if (parent === current) break
    if (hasHoistedScope(parent)) return parent
    current = parent
  }
  return abs
}
