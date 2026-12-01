import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { clampInt, cutoff, htmlToText, mailLine, sanitizeHeader, toKst, truncate, validateFolder } from '../lib/format.mjs'

test('toKst: UTC를 한국 시간으로 바꾼다', () => {
  assert.equal(toKst(new Date('2026-11-28T23:55:55Z')), '2026-11-29 08:55')
  assert.equal(toKst('2026-12-01T01:26:10Z'), '2026-12-01 10:26')
})

test('toKst: 잘못된 날짜는 "-"', () => {
  assert.equal(toKst('not a date'), '-')
  assert.equal(toKst(undefined), '-')
})

test('clampInt: 범위와 기본값', () => {
  assert.equal(clampInt(500, 1, 100, 30), 100)
  assert.equal(clampInt(-5, 1, 100, 30), 1)
  assert.equal(clampInt('abc', 1, 100, 30), 30)
  assert.equal(clampInt(undefined, 1, 30, 3), 3)
  assert.equal(clampInt(7.9, 1, 30, 3), 7)
})

test('truncate: 잘림 여부를 알려 준다', () => {
  assert.deepEqual(truncate('abc', 5), { text: 'abc', truncated: false })
  assert.deepEqual(truncate('abcdef', 3), { text: 'abc', truncated: true })
  assert.deepEqual(truncate(null, 3), { text: '', truncated: false })
})

test('sanitizeHeader: 제어 문자 제거와 길이 제한', () => {
  assert.equal(sanitizeHeader('a\u0000b\nc\td'), 'a b c d')
  assert.equal(sanitizeHeader('x'.repeat(10), 5), 'xxxxx…')
})

test('htmlToText: 스크립트·스타일 제거, 줄바꿈과 엔티티 처리', () => {
  const html = '<style>p{color:red}</style><p>안녕&nbsp;하세요 &amp; 반갑습니다</p><script>alert(1)</script><div>둘째 줄<br>셋째 줄</div>'
  const text = htmlToText(html)
  assert.ok(!text.includes('alert'))
  assert.ok(!text.includes('color'))
  assert.ok(text.includes('안녕 하세요 & 반갑습니다'))
  assert.ok(text.includes('둘째 줄\n셋째 줄'))
})

test('htmlToText: 숫자 엔티티(10진, 16진)를 글자로 바꾸고 잘못된 값은 그대로 둔다', () => {
  assert.equal(htmlToText('<p>&#44032;&#xB098;&#x110000;&#xD800;</p>'), '가나&#x110000;&#xD800;')
})

test('validateFolder: 기본값과 거부', () => {
  assert.equal(validateFolder(undefined), 'INBOX')
  assert.equal(validateFolder('보낸메일함'), '보낸메일함')
  assert.throws(() => validateFolder('a\nb'))
  assert.throws(() => validateFolder('x'.repeat(101)))
  assert.throws(() => validateFolder(''))
})

test('cutoff: days일 전', () => {
  const now = new Date('2026-12-01T00:00:00Z')
  assert.equal(cutoff(3, now).toISOString(), '2026-11-28T00:00:00.000Z')
})

test('mailLine: 본문 없이 한 줄로', () => {
  const line = mailLine({ uid: 7, date: '2026-11-29T00:00:00Z', from: 'A <a@x.com>', subject: '제목\n줄바꿈', seen: false })
  assert.equal(line, 'uid 7 | 2026-11-29 09:00 | A <a@x.com> | 제목 줄바꿈 | 안 읽음')
})

test('읽기 전용 보장: 서버 코드에 쓰기 동작이 없다', () => {
  const code = ['../server.mjs', '../lib/imap.mjs'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n')
  const forbidden = [
    'messageDelete',
    'messageMove',
    'messageCopy',
    'messageFlagsAdd',
    'messageFlagsSet',
    'messageFlagsRemove',
    'mailboxCreate',
    'mailboxDelete',
    'mailboxRename',
    '.append(',
    'nodemailer',
    'smtp',
    'sendMail',
  ]
  for (const word of forbidden) assert.ok(!code.includes(word), `금지된 동작이 코드에 있음: ${word}`)
  assert.ok(code.includes('readOnly: true'), '폴더를 읽기 전용으로 열어야 한다')
})
