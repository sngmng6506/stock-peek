// Page counting for locally generated Chromium PDFs. Both ordinary PDF
// objects and Flate-compressed object streams occur in current PDF writers.
// Reject unknown/encrypted structures instead of treating them as one page.
import { inflateSync } from 'node:zlib'

export function countPdfPages(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 20 || bytes.length > 32 * 1024 * 1024)
    return null
  const buffer = Buffer.from(bytes)
  const raw = buffer.toString('latin1')
  if (!raw.startsWith('%PDF-') || /\/Encrypt\b/.test(raw)) return null
  const decoded = [raw]
  const streams = /(?:^|[\r\n])\d+\s+\d+\s+obj\s*(<<[\s\S]{0,2048}?>>)\s*stream\r?\n/g
  let m,
    total = 0,
    n = 0
  try {
    while ((m = streams.exec(raw))) {
      const dict = m[1]
      if (!/\/Type\s*\/ObjStm\b/.test(dict)) continue
      const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict)
      if (!len || !/\/Filter\s*\/FlateDecode\b/.test(dict) || ++n > 64) return null
      const size = Number(len[1])
      if (!Number.isSafeInteger(size) || size < 1 || size > buffer.length - streams.lastIndex)
        return null
      const data = inflateSync(buffer.subarray(streams.lastIndex, streams.lastIndex + size), {
        maxOutputLength: 8 * 1024 * 1024
      })
      total += data.length
      if (total > 16 * 1024 * 1024) return null
      decoded.push(data.toString('latin1'))
      streams.lastIndex += size
    }
  } catch {
    return null
  }
  const objects = decoded.join('\n')
  const pages = [...objects.matchAll(/\/Type\s*\/Page\b/g)].length
  const counts = [
    ...objects.matchAll(
      /\/Type\s*\/Pages\b[\s\S]{0,240}?\/Count\s+(\d+)|\/Count\s+(\d+)[\s\S]{0,240}?\/Type\s*\/Pages\b/g
    )
  ].map((match) => Number(match[1] || match[2]))
  // The root page tree must agree with the number of leaf pages. Complex
  // trees may also contain subtrees with smaller counts.
  return pages > 0 && counts.includes(pages) ? pages : null
}
