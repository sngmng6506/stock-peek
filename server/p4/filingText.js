// Fetch only the official document identified by a validated filing record.
// Extracted text is normalized for quotation matching; HTML/XML markup is never rendered.
import { inflateRawSync } from 'node:zlib'

const MAX_DOWNLOAD = 12 * 1024 * 1024
const MAX_EXPANDED = 32 * 1024 * 1024
const MAX_TEXT = 2_000_000
const MAX_FILES = 256
const fail = () => {
  throw new Error('ERR_FILING_TEXT')
}
const safeDecode = (bytes) => {
  const declaration = Buffer.from(bytes.subarray(0, 1024)).toString('latin1')
  const enc = declaration.match(/(?:encoding|charset)\s*=\s*["']?([a-zA-Z0-9_-]+)/i)?.[1]
  if (enc && !/^(utf-?8|euc-?kr|ks_c_5601-1987|cp949|windows-949|us-ascii|iso-8859-1)$/i.test(enc))
    fail()
  const label =
    enc && /^(euc-?kr|ks_c_5601-1987|cp949|windows-949)$/i.test(enc)
      ? 'euc-kr'
      : enc?.toLowerCase() === 'iso-8859-1'
        ? 'windows-1252'
        : 'utf-8'
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes)
  } catch {
    return fail()
  }
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] !== '#') return entities[code.toLowerCase()] ?? whole
    const n = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1))
    return Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
      ? String.fromCodePoint(n)
      : whole
  })
}

// A bounded, non-executing markup-to-text conversion. Only text is returned;
// scripts, styles and hidden inline-XBRL content are omitted. Quotes must be
// matched against this exact normalized string, not against raw HTML.
export function extractFilingText(markup) {
  if (typeof markup !== 'string' || markup.length > MAX_EXPANDED) return fail()
  const parts = []
  const breaks = /^(?:p|div|br|tr|td|th|li|h[1-6]|title|section|table|te|t|para|section-[0-9]+)$/i
  const hidden = /^(?:script|style|noscript|iframe|object|svg|ix:hidden|ix:header)$/i
  let i = 0
  while (i < markup.length) {
    const start = markup.indexOf('<', i)
    if (start < 0) {
      parts.push(markup.slice(i))
      break
    }
    if (start > i) parts.push(markup.slice(i, start))
    if (markup.startsWith('<!--', start)) {
      const end = markup.indexOf('-->', start + 4)
      if (end < 0) return fail()
      i = end + 3
      continue
    }
    if (markup.startsWith('<![CDATA[', start)) {
      const end = markup.indexOf(']]>', start + 9)
      if (end < 0) return fail()
      parts.push(markup.slice(start + 9, end))
      i = end + 3
      continue
    }
    const tag = markup.slice(start + 1, start + 160).match(/^\s*(\/?)\s*([A-Za-z][A-Za-z0-9:._-]*)/)
    if (!tag && !/[!?]/.test(markup[start + 1] || '')) {
      parts.push('<')
      i = start + 1
      continue
    }
    let quote = '',
      end = start + 1
    for (; end < markup.length; end++) {
      const ch = markup[end]
      if (quote) {
        if (ch === quote) quote = ''
      } else if (ch === '"' || ch === "'") quote = ch
      else if (ch === '>') break
      if (end - start > 65536) return fail()
    }
    if (end >= markup.length) return fail()
    const name = tag?.[2]
    if (name && !tag[1] && hidden.test(name) && markup[end - 1] !== '/') {
      const close = new RegExp(
        '</\\s*' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*>',
        'ig'
      )
      close.lastIndex = end + 1
      const match = close.exec(markup)
      if (!match) return fail()
      i = close.lastIndex
      continue
    }
    if (name && breaks.test(name)) parts.push('\n')
    i = end + 1
  }
  // Strip non-printing control characters from untrusted filing text.
  /* eslint-disable no-control-regex */
  const result = decodeEntities(parts.join(''))
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n+ */g, '\n')
    .trim()
  /* eslint-enable no-control-regex */
  if (!result || result.length > MAX_TEXT) return fail()
  return result
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n >>> 0
})
function crc32(bytes) {
  let crc = 0xffffffff
  for (const b of bytes) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

// Read ZIP entries in memory only. No paths from the archive are written to disk.
// Reject ZIP64, encryption, unsupported compression, bad CRC and oversized output.
export function extractDartZip(input) {
  const zip = Buffer.from(input)
  if (zip.length < 22 || zip.length > MAX_DOWNLOAD) return fail()
  let end = -1
  for (let p = zip.length - 22; p >= Math.max(0, zip.length - 65557); p--) {
    if (zip.readUInt32LE(p) === 0x06054b50 && p + 22 + zip.readUInt16LE(p + 20) === zip.length) {
      end = p
      break
    }
  }
  if (end < 0 || zip.readUInt16LE(end + 4) || zip.readUInt16LE(end + 6)) return fail()
  const count = zip.readUInt16LE(end + 10)
  if (!count || count > MAX_FILES || zip.readUInt16LE(end + 8) !== count) return fail()
  const centralSize = zip.readUInt32LE(end + 12),
    central = zip.readUInt32LE(end + 16)
  if (central + centralSize !== end) return fail()
  let pos = central,
    expanded = 0
  const docs = [],
    names = new Set()
  for (let n = 0; n < count; n++) {
    if (pos + 46 > end || zip.readUInt32LE(pos) !== 0x02014b50) return fail()
    const flags = zip.readUInt16LE(pos + 8),
      method = zip.readUInt16LE(pos + 10)
    const crc = zip.readUInt32LE(pos + 16),
      compressed = zip.readUInt32LE(pos + 20)
    const size = zip.readUInt32LE(pos + 24),
      nameLen = zip.readUInt16LE(pos + 28)
    const extraLen = zip.readUInt16LE(pos + 30),
      commentLen = zip.readUInt16LE(pos + 32)
    const disk = zip.readUInt16LE(pos + 34),
      offset = zip.readUInt32LE(pos + 42)
    const next = pos + 46 + nameLen + extraLen + commentLen
    if (next > end || disk || flags & 1 || ![0, 8].includes(method)) return fail()
    const centralName = zip.subarray(pos + 46, pos + 46 + nameLen)
    let name
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(centralName)
    } catch {
      return fail()
    }
    if (
      !name ||
      name.includes('\\') ||
      name.startsWith('/') ||
      name.split('/').includes('..') ||
      names.has(name)
    )
      return fail()
    names.add(name)
    pos = next
    if (!/\.(?:xml|html?|xhtml)$/i.test(name)) continue
    expanded += size
    if (
      !size ||
      expanded > MAX_EXPANDED ||
      offset + 30 > central ||
      zip.readUInt32LE(offset) !== 0x04034b50 ||
      zip.readUInt16LE(offset + 6) !== flags ||
      zip.readUInt16LE(offset + 8) !== method
    )
      return fail()
    const localNameLen = zip.readUInt16LE(offset + 26),
      localExtra = zip.readUInt16LE(offset + 28)
    const data = offset + 30 + localNameLen + localExtra
    if (
      data + compressed > central ||
      !zip.subarray(offset + 30, offset + 30 + localNameLen).equals(centralName)
    )
      return fail()
    let content
    try {
      const raw = zip.subarray(data, data + compressed)
      content = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: size })
    } catch {
      return fail()
    }
    if (content.length !== size || crc32(content) !== crc) return fail()
    docs.push({ name, text: extractFilingText(safeDecode(content)) })
  }
  if (pos !== end || !docs.length) return fail()
  const text = docs
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
    .map((doc) => doc.text)
    .join('\n\n')
  return text.length <= MAX_TEXT ? text : fail()
}

async function readLimited(response) {
  const length = Number(response.headers?.get?.('content-length') || 0)
  if (!response.ok || length > MAX_DOWNLOAD || !response.body?.getReader) return fail()
  const reader = response.body.getReader(),
    chunks = []
  let total = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_DOWNLOAD) {
        await reader.cancel()
        return fail()
      }
      chunks.push(Buffer.from(value))
    }
  } catch {
    return fail()
  }
  return Buffer.concat(chunks, total)
}

export function createFilingTextProvider({ fetchImpl, dartApiKey, secUserAgent }) {
  if (typeof fetchImpl !== 'function') return fail()
  return {
    async collect(filing) {
      if (
        !filing ||
        typeof filing.title !== 'string' ||
        !filing.title.trim() ||
        filing.title.length > 250 ||
        !Number.isFinite(Date.parse(filing.publishedAt))
      )
        return fail()
      let url,
        endpoint,
        headers = {}
      try {
        url = new URL(filing.url)
      } catch {
        return fail()
      }
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) return fail()
      if (filing.publisher === 'U.S. SEC EDGAR') {
        const m = url.pathname.match(
          /^\/Archives\/edgar\/data\/(\d{1,10})\/(\d{18})\/([A-Za-z0-9][A-Za-z0-9._-]*\.(?:htm|html|txt))$/i
        )
        if (
          url.hostname !== 'www.sec.gov' ||
          url.port ||
          url.search ||
          !m ||
          !/^\d{10}-\d{2}-\d{6}$/.test(filing.accession || '') ||
          m[2] !== filing.accession.replaceAll('-', '') ||
          filing.id !== 'sec:' + filing.accession ||
          typeof secUserAgent !== 'string' ||
          !secUserAgent.includes('@')
        )
          return fail()
        endpoint = url.href
        headers = { 'User-Agent': secUserAgent, Accept: 'text/html,text/plain' }
      } else if (filing.publisher === 'OpenDART') {
        if (
          url.hostname !== 'dart.fss.or.kr' ||
          url.port ||
          url.pathname !== '/dsaf001/main.do' ||
          [...url.searchParams.keys()].join(',') !== 'rcpNo' ||
          !/^\d{14}$/.test(filing.accession || '') ||
          url.searchParams.get('rcpNo') !== filing.accession ||
          filing.id !== 'dart:' + filing.accession ||
          typeof dartApiKey !== 'string' ||
          !dartApiKey.trim()
        )
          return fail()
        const u = new URL('https://opendart.fss.or.kr/api/document.xml')
        u.searchParams.set('crtfc_key', dartApiKey)
        u.searchParams.set('rcept_no', filing.accession)
        endpoint = u.href
      } else return fail()
      try {
        const response = await fetchImpl(endpoint, {
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(20_000)
        })
        const bytes = await readLimited(response)
        const text =
          filing.publisher === 'OpenDART'
            ? extractDartZip(bytes)
            : extractFilingText(safeDecode(bytes))
        if (!text || text.length > MAX_TEXT) return fail()
        return {
          id: filing.id,
          title: filing.title,
          url: filing.url,
          publishedAt: filing.publishedAt,
          text
        }
      } catch {
        return fail()
      } // Never expose a URL containing the DART key.
    }
  }
}
