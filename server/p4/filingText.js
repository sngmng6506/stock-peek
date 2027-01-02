import { reuseOfficial } from './publicCache.js'
// Fetch only the official document identified by a validated filing record.
// Extracted text is normalized for quotation matching; HTML/XML markup is never rendered.

const MAX_DOWNLOAD = 12 * 1024 * 1024
const MAX_EXPANDED = 32 * 1024 * 1024
const MAX_TEXT = 2_000_000
const MAX_FILES = 256
const fail = () => {
  throw new Error('ERR_FILING_TEXT')
}
const safeDecode = (bytes) => {
  const declaration = new TextDecoder('windows-1252').decode(bytes.subarray(0, 1024))
  const enc = declaration.match(/(?:encoding|charset)\s*=\s*["']?([a-zA-Z0-9_-]+)/i)?.[1]
  if (
    enc &&
    !/^(utf-?8|euc-?kr|ks_c_5601-1987|cp949|windows-949|(?:us-)?ascii|iso-8859-1)$/i.test(enc)
  )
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

// Small bounded raw DEFLATE decoder for ZIP members. Kept Web-API-only so the
// same integrity-checked reader runs in Workers and in the local CLI. The ZIP
// central directory supplies the exact output length; never grow a buffer
// based on untrusted compressed data.
function inflateRaw(bytes, size) {
  let bit = 0
  const read = (n) => {
    if (bit + n > bytes.length * 8) return fail()
    let result = 0
    for (let i = 0; i < n; i++, bit++) result |= ((bytes[bit >>> 3] >>> (bit & 7)) & 1) << i
    return result
  }
  const tree = (lengths) => {
    const counts = Array(16).fill(0),
      next = Array(16).fill(0)
    const tables = Array.from({ length: 16 }, () => new Map())
    for (const len of lengths) {
      if (!Number.isInteger(len) || len < 0 || len > 15) return fail()
      if (len) counts[len]++
    }
    let code = 0
    for (let len = 1; len <= 15; len++) {
      code = (code + counts[len - 1]) << 1
      if (code + counts[len] > 1 << len) return fail()
      next[len] = code
    }
    for (let i = 0; i < lengths.length; i++) {
      const len = lengths[i]
      if (len) tables[len].set(next[len]++, i)
    }
    return () => {
      let v = 0
      for (let len = 1; len <= 15; len++) {
        v = (v << 1) | read(1)
        const symbol = tables[len].get(v)
        if (symbol !== undefined) return symbol
      }
      return fail()
    }
  }
  const lengthBase = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258
  ]
  const lengthExtra = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0
  ]
  const distBase = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
    3073, 4097, 6145, 8193, 12289, 16385, 24577
  ]
  const distExtra = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13
  ]
  const out = new Uint8Array(size)
  let written = 0,
    final = 0
  do {
    final = read(1)
    const kind = read(2)
    if (kind === 0) {
      bit = Math.ceil(bit / 8) * 8
      const n = read(16),
        check = read(16)
      if ((n ^ 0xffff) !== check || written + n > size) return fail()
      for (let i = 0; i < n; i++) out[written++] = read(8)
      continue
    }
    let literal, distance
    if (kind === 1) {
      const lengths = Array.from({ length: 288 }, (_, i) =>
        i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8
      )
      literal = tree(lengths)
      distance = tree(Array(32).fill(5))
    } else if (kind === 2) {
      const nl = read(5) + 257,
        nd = read(5) + 1,
        nc = read(4) + 4
      if (nl > 286 || nd > 32) return fail()
      // RFC 1951 code-length alphabet order.
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
      const cl = Array(19).fill(0)
      for (let i = 0; i < nc; i++) cl[order[i]] = read(3)
      const readLength = tree(cl),
        lengths = []
      while (lengths.length < nl + nd) {
        const symbol = readLength()
        if (symbol <= 15) lengths.push(symbol)
        else {
          if (symbol === 16 && !lengths.length) return fail()
          const count = symbol === 16 ? read(2) + 3 : symbol === 17 ? read(3) + 3 : read(7) + 11
          const value = symbol === 16 ? lengths.at(-1) : 0
          if (lengths.length + count > nl + nd) return fail()
          for (let i = 0; i < count; i++) lengths.push(value)
        }
      }
      if (!lengths[256]) return fail()
      literal = tree(lengths.slice(0, nl))
      distance = tree(lengths.slice(nl))
    } else return fail()
    for (;;) {
      const symbol = literal()
      if (symbol < 256) {
        if (written >= size) return fail()
        out[written++] = symbol
      } else if (symbol === 256) break
      else {
        const k = symbol - 257
        if (k >= lengthBase.length) return fail()
        const length = lengthBase[k] + read(lengthExtra[k]),
          d = distance()
        if (d >= distBase.length) return fail()
        const back = distBase[d] + read(distExtra[d])
        if (back > written || written + length > size) return fail()
        for (let i = 0; i < length; i++, written++) out[written] = out[written - back]
      }
    }
  } while (!final)
  if (written !== size || Math.ceil(bit / 8) !== bytes.length) return fail()
  return out
}

// Read ZIP entries in memory only. No paths from the archive are written to disk.
function dartZipEntries(input) {
  const zip = input instanceof Uint8Array ? input : new Uint8Array(input)
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  const u16 = (offset) => view.getUint16(offset, true)
  const u32 = (offset) => view.getUint32(offset, true)
  if (zip.length < 22 || zip.length > MAX_DOWNLOAD) return fail()
  let end = -1
  for (let p = zip.length - 22; p >= Math.max(0, zip.length - 65557); p--) {
    if (u32(p) === 0x06054b50 && p + 22 + u16(p + 20) === zip.length) {
      end = p
      break
    }
  }
  if (end < 0 || u16(end + 4) || u16(end + 6)) return fail()
  const count = u16(end + 10)
  if (!count || count > MAX_FILES || u16(end + 8) !== count) return fail()
  const centralSize = u32(end + 12),
    central = u32(end + 16)
  if (central + centralSize !== end) return fail()
  let pos = central,
    expanded = 0
  const entries = [],
    names = new Set()
  for (let n = 0; n < count; n++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50) return fail()
    const flags = u16(pos + 8),
      method = u16(pos + 10)
    const crc = u32(pos + 16),
      compressed = u32(pos + 20)
    const size = u32(pos + 24),
      nameLen = u16(pos + 28)
    const extraLen = u16(pos + 30),
      commentLen = u16(pos + 32)
    const disk = u16(pos + 34),
      offset = u32(pos + 42)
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
      u32(offset) !== 0x04034b50 ||
      u16(offset + 6) !== flags ||
      u16(offset + 8) !== method
    )
      return fail()
    const localNameLen = u16(offset + 26),
      localExtra = u16(offset + 28)
    const data = offset + 30 + localNameLen + localExtra
    if (
      data + compressed > central ||
      localNameLen !== centralName.length ||
      !zip
        .subarray(offset + 30, offset + 30 + localNameLen)
        .every((byte, i) => byte === centralName[i])
    )
      return fail()
    entries.push({ name, raw: zip.subarray(data, data + compressed), size, crc, method })
  }
  if (pos !== end || !entries.length) return fail()
  return entries
}
function uncompressEntry(entry) {
  const content = entry.method === 0 ? entry.raw : inflateRaw(entry.raw, entry.size)
  if (content.length !== entry.size || crc32(content) !== entry.crc) return fail()
  return content
}
// Prefer the platform's native decompressor in production. The synchronous
// decoder above is retained for environments without Compression Streams and
// for deterministic unit tests. Size and CRC are checked in both paths.
async function uncompressEntryAsync(entry) {
  if (entry.method === 0 || typeof DecompressionStream !== 'function') return uncompressEntry(entry)
  let stream
  try {
    stream = new Blob([entry.raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  } catch {
    return uncompressEntry(entry)
  }
  const reader = stream.getReader(),
    content = new Uint8Array(entry.size)
  let written = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (written + value.byteLength > content.length) {
        await reader.cancel()
        return fail()
      }
      content.set(value, written)
      written += value.byteLength
    }
  } catch {
    return fail()
  }
  if (written !== entry.size || crc32(content) !== entry.crc) return fail()
  return content
}
export function extractDartZip(input) {
  const docs = dartZipEntries(input).map((entry) => ({
    name: entry.name,
    text: extractFilingText(safeDecode(uncompressEntry(entry)))
  }))
  const text = docs
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
    .map((doc) => doc.text)
    .join('\n\n')
  return text.length <= MAX_TEXT ? text : fail()
}
async function extractDartZipAsync(input) {
  const entries = dartZipEntries(input).sort((a, b) => a.name.localeCompare(b.name, 'en'))
  const docs = []
  let length = 0
  for (const entry of entries) {
    const text = extractFilingText(safeDecode(await uncompressEntryAsync(entry)))
    length += text.length + 2
    if (length > MAX_TEXT) return fail()
    docs.push(text)
  }
  return docs.join('\n\n')
}
function parseDartCorpCodes(xml) {
  if (!/<result[>\s]/i.test(xml) || /<!DOCTYPE|<!ENTITY/i.test(xml)) return fail()
  const map = new Map(),
    ambiguous = new Set()
  for (const match of xml.matchAll(/<list>[^]*?<\/list>/gi)) {
    const entry = match[0]
    const stock = entry.match(/<stock_code>\s*([0-9A-Z]{6})\s*<\/stock_code>/i)?.[1]
    const corp = entry.match(/<corp_code>\s*(\d{8})\s*<\/corp_code>/i)?.[1]
    if (!stock || !corp) continue
    if (map.has(stock) && map.get(stock) !== corp) {
      ambiguous.add(stock)
      map.delete(stock)
    }
    if (!ambiguous.has(stock)) map.set(stock, corp)
    if (map.size > 200000) return fail()
  }
  if (!map.size) return fail()
  return map
}
function corpEntry(input) {
  const matches = dartZipEntries(input).filter((e) => /(?:^|\/)corpcode\.xml$/i.test(e.name))
  if (matches.length !== 1) return fail()
  return matches[0]
}
// Official OpenDART corpCode.xml contains ticker/corp-code pairs. Only exact
// six-character stock codes and eight-digit corporation codes are accepted;
// ambiguous tickers are removed rather than guessed.
export function extractDartCorpCodes(input) {
  return parseDartCorpCodes(safeDecode(uncompressEntry(corpEntry(input))))
}
async function extractDartCorpCodesAsync(input) {
  return parseDartCorpCodes(safeDecode(await uncompressEntryAsync(corpEntry(input))))
}

export async function readLimited(response) {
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
      chunks.push(value)
    }
  } catch {
    return fail()
  }
  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result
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
            ? await extractDartZipAsync(bytes)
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

// Cache only completed public mapping data, never the DART key or a pending
// request-bound I/O promise (which cannot safely cross Worker requests).
// One isolate-wide public cache: callers may wrap fetch in a new function per request.
let corpCache = null
export function createDartCorpCodeResolver({
  fetchImpl,
  fetchJson,
  dartApiKey,
  dartCorpMap = {},
  cache = null
}) {
  // Share a download only within this request. Across isolates, keep just
  // verified issuer pairs, with the original expiration carried through.
  let loading
  const loadCodes = async () => {
    const data = await reuseOfficial(
      cache,
      ['dart-corporations'],
      86400,
      async () => {
        const u = new URL('https://opendart.fss.or.kr/api/corpCode.xml')
        u.searchParams.set('crtfc_key', dartApiKey)
        const response = await fetchImpl(u.href, {
          redirect: 'error',
          signal: AbortSignal.timeout(20000)
        })
        const map = await extractDartCorpCodesAsync(await readLimited(response))
        return { entries: [...map], expires: Date.now() + 86400000 }
      },
      (d) =>
        Number.isSafeInteger(d?.expires) &&
        d.expires > Date.now() &&
        d.expires <= Date.now() + 86400000 &&
        Array.isArray(d.entries) &&
        d.entries.length > 0 &&
        d.entries.length <= 200000 &&
        d.entries.every(
          (pair) =>
            Array.isArray(pair) &&
            pair.length === 2 &&
            /^[0-9A-Z]{6}$/.test(pair[0]) &&
            /^\d{8}$/.test(pair[1])
        ) &&
        new Set(d.entries.map((row) => row[0])).size === d.entries.length
    )
    corpCache = { codes: new Map(data.entries), expires: data.expires }
    return corpCache.codes
  }
  const directory = () => {
    if (corpCache && corpCache.expires > Date.now()) return Promise.resolve(corpCache.codes)
    return (loading ||= loadCodes().finally(() => {
      loading = null
    }))
  }
  async function resolveDartCorpCode(symbol) {
    if (
      typeof symbol !== 'string' ||
      !/^[0-9A-Z]{6}$/.test(symbol) ||
      typeof fetchImpl !== 'function' ||
      typeof dartApiKey !== 'string' ||
      !dartApiKey.trim()
    )
      return fail()
    const configured = dartCorpMap[symbol]
    if (configured != null) {
      if (typeof configured !== 'string' || !/^\d{8}$/.test(configured)) return fail()
      // Even operator-provided mappings must be verified against the official
      // company response before any filing can be attributed to a ticker.
      const u = new URL('https://opendart.fss.or.kr/api/company.json')
      u.searchParams.set('crtfc_key', dartApiKey)
      u.searchParams.set('corp_code', configured)
      try {
        const options = { redirect: 'error', signal: AbortSignal.timeout(20000) }
        const data =
          typeof fetchJson === 'function'
            ? await fetchJson(u.href, options)
            : JSON.parse(
                new TextDecoder().decode(await readLimited(await fetchImpl(u.href, options)))
              )
        if (data.status !== '000' || data.stock_code !== symbol) return fail()
        return configured
      } catch {
        return fail()
      }
    }
    const codes = await directory().catch(() => null)
    const code = codes?.get(symbol)
    if (!code) return fail()
    return code
  }
  resolveDartCorpCode.preload = () => directory().catch(() => null)
  return resolveDartCorpCode
}
