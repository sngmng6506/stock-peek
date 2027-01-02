import test from 'node:test'
import assert from 'node:assert/strict'
import { deflateRawSync } from 'node:zlib'
import {
  createFilingTextProvider,
  extractDartZip,
  extractFilingText
} from '../server/p4/filingText.js'

function crc32(bytes) {
  let crc = 0xffffffff
  for (const b of bytes) {
    crc ^= b
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}

// Small independent ZIP fixture, not downloaded content.
function zipFile(name, text, method = 8) {
  const filename = Buffer.from(name),
    raw = Buffer.from(text)
  const compressed = method === 8 ? deflateRawSync(raw) : raw
  const crc = crc32(raw)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(method, 8)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(compressed.length, 18)
  local.writeUInt32LE(raw.length, 22)
  local.writeUInt16LE(filename.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(method, 10)
  central.writeUInt32LE(crc, 16)
  central.writeUInt32LE(compressed.length, 20)
  central.writeUInt32LE(raw.length, 24)
  central.writeUInt16LE(filename.length, 28)
  const prefix = Buffer.concat([local, filename, compressed])
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + filename.length, 12)
  end.writeUInt32LE(prefix.length, 16)
  return Buffer.concat([prefix, central, filename, end])
}
const sec = {
  id: 'sec:0001234567-26-000001',
  accession: '0001234567-26-000001',
  publisher: 'U.S. SEC EDGAR',
  title: 'Form 10-Q',
  publishedAt: '2026-12-01T00:00:00Z',
  url: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/report.htm'
}
const dart = {
  id: 'dart:20261201000001',
  accession: '20261201000001',
  publisher: 'OpenDART',
  title: '분기보고서',
  publishedAt: '2026-12-01T00:00:00+09:00',
  url: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261201000001'
}
test('normalizes markup without executing scripts or hidden XBRL', () => {
  assert.equal(
    extractFilingText(
      '<p>매출 &amp; 이익</p><script>bad()</script><ix:hidden>secret</ix:hidden><p>1&nbsp;2</p>'
    ),
    '매출 & 이익\n1 2'
  )
  assert.equal(extractFilingText('<p title="a > b">A&#x20;B</p>'), 'A B')
  assert.throws(() => extractFilingText('<script>unterminated'), /ERR_FILING_TEXT/)
})
test('reads and integrity-checks stored and deflated DART documents', () => {
  for (const method of [0, 8])
    assert.equal(extractDartZip(zipFile('doc.xml', '<p>매출 123</p>', method)), '매출 123')
  const bad = zipFile('doc.xml', '<p>data</p>', 0)
  bad[30 + 'doc.xml'.length] ^= 1
  assert.throws(() => extractDartZip(bad), /ERR_FILING_TEXT/)
  assert.throws(() => extractDartZip(zipFile('../doc.xml', '<p>x</p>')), /ERR_FILING_TEXT/)
  assert.throws(
    () => extractDartZip(Buffer.from('<result><status>010</status></result>')),
    /ERR_FILING_TEXT/
  )
})
test('fetches only verified official endpoints; DART key stays out of result', async () => {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, options })
    return new Response(
      url.includes('opendart')
        ? zipFile('doc.xml', '<p>매출 123</p>')
        : "<?xml version='1.0' encoding='ASCII'?><p>Revenue 123</p>"
    )
  }
  const p = createFilingTextProvider({
    fetchImpl,
    dartApiKey: 'private-key',
    secUserAgent: 'Analyst contact@example.com'
  })
  assert.equal((await p.collect(sec)).text, 'Revenue 123')
  const result = await p.collect(dart)
  assert.equal(result.text, '매출 123')
  assert.equal(JSON.stringify(result).includes('private-key'), false)
  assert.equal(calls[0].options.redirect, 'error')
  assert.match(calls[1].url, /^https:\/\/opendart\.fss\.or\.kr\/api\/document\.xml\?/)

  for (const url of [
    'https://www.sec.gov.evil.test/a',
    'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000002/report.htm',
    'http://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/report.htm'
  ])
    await assert.rejects(p.collect({ ...sec, url }), /ERR_FILING_TEXT/)
  await assert.rejects(p.collect({ ...dart, url: dart.url + '&x=y' }), /ERR_FILING_TEXT/)
  assert.equal(calls.length, 2)
})
test('sanitizes network failure, including URL containing a secret', async () => {
  const p = createFilingTextProvider({
    fetchImpl: async () => {
      throw new Error('private-key in url')
    },
    dartApiKey: 'private-key'
  })
  await assert.rejects(p.collect(dart), (err) => err.message === 'ERR_FILING_TEXT')
})
