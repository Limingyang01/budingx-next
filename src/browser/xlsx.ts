import { crc32 } from 'node:zlib'
import { posix } from 'node:path'
import { SaxesParser } from 'saxes'
import yauzl, { type Entry, type ZipFile } from 'yauzl'
import { BrowserError } from './errors.js'

export const excelMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

// yauzl 3 includes lazy promise APIs not yet in the DefinitelyTyped declarations.
type Archive = ZipFile & {
  eachEntry(): AsyncIterable<Entry>
  openReadStreamPromise(entry: Entry): Promise<NodeJS.ReadableStream>
}
const { fromBufferPromise } = yauzl as unknown as {
  fromBufferPromise(bytes: Buffer, options: { strictFileNames: boolean }): Promise<Archive>
}

function reject(): never {
  throw new BrowserError('BROWSER_DOWNLOAD_DENIED', 'Invalid or unsupported XLSX workbook')
}

// Inspect OOXML in memory. No archive member is ever extracted to disk.
export async function validateWorkbook(bytes: Buffer, signal: AbortSignal) {
  let zip: Archive | undefined
  try {
    if (bytes.readUInt32LE() !== 0x04034b50) reject()
    zip = await fromBufferPromise(bytes, { strictFileNames: true })
    if (zip.entryCount > 4096) reject()
    const names = new Set<string>()
    const sheets = new Set<string>()
    const sheetIds = new Set<string>()
    const targets = new Map<string, string>()
    let main = false, office = false, workbook = false, total = 0
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted()
      const name = entry.fileName
      const lower = name.toLowerCase()
      total += entry.uncompressedSize
      if (total > 256 * 1024 * 1024 || entry.isEncrypted() || names.has(lower) ||
          ![0, 8].includes(entry.compressionMethod) || /[\\:\x00-\x1f]/.test(name) ||
          posix.normalize(name) !== name || /(?:^|\/)(?:activex|embeddings|macrosheets|externallinks)\//.test(lower) ||
          /vbaproject|\.bin$|\.exe$|\.js$|\.html?$/.test(lower) ||
          (entry.externalFileAttributes >>> 16 & 0xf000) === 0xa000) reject()
      names.add(lower)
      if (name.endsWith('/')) { if (entry.uncompressedSize) reject(); continue }
      const xml = lower.endsWith('.xml') || lower.endsWith('.rels')
      const parser = xml ? new SaxesParser({ xmlns: true }) : undefined
      parser?.on('doctype', reject)
      parser?.on('opentag', tag => {
        const a = (key: string) => tag.attributes[key]?.value ?? ''
        if (/macroEnabled|vbaProject|oleObject|activeX/i.test(a('ContentType'))) reject()
        if (name === '[Content_Types].xml' && tag.local === 'Override' &&
            a('PartName') === '/xl/workbook.xml' && a('ContentType') === excelMime + '.main+xml') main = true
        if (name === '_rels/.rels' && tag.local === 'Relationship' &&
            a('Type').endsWith('/officeDocument') && a('Target').replace(/^\//, '') === 'xl/workbook.xml') office = true
        if (name === 'xl/workbook.xml') {
          if (tag.local === 'workbook' && tag.uri.endsWith('/spreadsheetml/2006/main')) workbook = true
          if (tag.local === 'sheet') {
            const id = Object.values(tag.attributes).find(attr => attr.local === 'id' && attr.uri.endsWith('/relationships'))
            if (!id?.value) reject()
            sheetIds.add(id.value)
          }
        }
        if (name === 'xl/_rels/workbook.xml.rels' && tag.local === 'Relationship' && a('Type').endsWith('/worksheet')) {
          const path = a('Target')
          if (a('TargetMode') === 'External' || targets.has(a('Id'))) reject()
          targets.set(a('Id'), path.startsWith('/') ? path.slice(1) : 'xl/' + path)
        }
        if (/^xl\/worksheets\/[^/]+\.xml$/.test(name) && tag.local === 'worksheet' &&
            tag.uri.endsWith('/spreadsheetml/2006/main')) sheets.add(name)
      })
      const decoder = new TextDecoder('utf-8', { fatal: true })
      const stream = await zip.openReadStreamPromise(entry)
      let crc = 0
      for await (const chunk of stream) {
        signal.throwIfAborted()
        if (typeof chunk === 'string') reject()
        crc = crc32(chunk, crc)
        if (parser) parser.write(decoder.decode(chunk, { stream: true }))
      }
      parser?.write(decoder.decode()).close()
      if (crc !== entry.crc32) reject()
    }
    if (!main || !office || !workbook || !sheetIds.size ||
        [...sheetIds].some(id => !sheets.has(targets.get(id) ?? ''))) reject()
  } catch {
    signal.throwIfAborted()
    reject()
  } finally {
    zip?.close()
  }
}
