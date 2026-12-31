import {
  closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { ensurePrivateDirectory, PRIVATE_FILE_MODE } from './private-file.js'
import { DATA_DIRECTORY } from './paths.js'

// Windows children inherit the scope directory's (OI)(CI) owner grant. Seal
// the directory once per identity, including after deletion and recreation.
const secured = new Map<string, bigint>()

export function secureDirectory(path: string): void {
  checkDirectory(path)
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (info && process.platform === 'win32' && secured.get(path) === info.ino) return
  ensurePrivateDirectory(path)
  if (process.platform === 'win32') {
    if (secured.size >= 128) secured.clear()
    secured.set(path, lstatSync(path, { bigint: true }).ino)
  }
}

export function checkDirectory(path: string): void {
  // Reject junctions and symlinks all the way up to the private data root.
  const parent = dirname(path)
  if (parent !== path && basename(path) !== DATA_DIRECTORY) checkDirectory(parent)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && !stat.isDirectory()) throw new Error('invalid memory directory')
}

export function readBounded(file: string, limit: number): string | undefined {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return undefined
  if (!stat.isFile() || stat.size > limit || stat.nlink !== 1) throw new Error('invalid memory file')
  try {
    const bytes = readFileSync(file)
    if (bytes.length > limit) throw new Error('oversized memory file')
    // Preserve U+FEFF for byte-for-byte migration backups and integrity checks.
    // Each parser handles its own optional leading marker.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch (error) {
    // An owner may release a lock, or a writer retire an old generation,
    // between the metadata check and opening the file.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

// Only called inside a secured directory. Unlike a check-then-write, wx
// never follows an existing link and can also serve as the writer lock.
export function exclusive(file: string, content: string): void {
  const fd = openSync(file, 'wx', PRIVATE_FILE_MODE)
  try {
    try {
      writeFileSync(fd, content)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    rmSync(file, { force: true })
    throw error
  }
}

export function syncDirectory(path: string): void {
  if (process.platform === 'win32') return
  const fd = openSync(path, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function publishIndex(file: string, text: string, writer?: (path: string, content: string) => void): void {
  const temp = join(dirname(file), 'MEMORY.md.' + randomUUID() + '.tmp')
  exclusive(temp, writer ? '' : text)
  try {
    if (writer) {
      writer(temp, text)
      if (readBounded(temp, Buffer.byteLength(text)) !== text) throw new Error('incomplete index')
    }
    const deadline = performance.now() + 1000
    for (;;) {
      try {
        renameSync(temp, file)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '') ||
            performance.now() >= deadline) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15)
      }
    }
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}
