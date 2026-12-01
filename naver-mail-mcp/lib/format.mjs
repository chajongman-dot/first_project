// 순수 함수 모음: 네트워크나 키체인을 쓰지 않아 단위 시험이 쉽다.

const KST = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

/** Date를 한국 시간 "YYYY-MM-DD HH:MM"으로. 날짜가 아니면 "-". */
export function toKst(value) {
  const d = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(d.getTime())) return '-'
  return KST.format(d).replace('T', ' ')
}

/** 정수 입력을 [min, max]로 제한한다. 숫자가 아니면 기본값. */
export function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

/** 길이를 제한하고 잘렸는지 알려 준다. */
export function truncate(text, max) {
  const s = String(text ?? '')
  if (s.length <= max) return { text: s, truncated: false }
  return { text: s.slice(0, max), truncated: true }
}

/** 제목·보낸 사람 같은 헤더 값에서 제어 문자를 없애고 길이를 제한한다. */
export function sanitizeHeader(value, max = 300) {
  const s = String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}

const ENTITIES = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'" }

/** HTML을 읽을 수 있는 일반 텍스트로. 스크립트·스타일은 버리고 링크 주소는 따로 열지 않는다. */
export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h[1-6])\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/g, (m) => ENTITIES[m] ?? m)
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (m, code) => {
      const n = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : parseInt(code, 10)
      return Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m
    })
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 폴더 이름 검증. 길이와 제어 문자만 막고 나머지는 서버가 판단한다. */
export function validateFolder(name) {
  const s = String(name ?? 'INBOX')
  // eslint-disable-next-line no-control-regex
  if (s.length === 0 || s.length > 100 || /[\u0000-\u001f\u007f]/.test(s)) {
    throw new Error('폴더 이름이 올바르지 않습니다.')
  }
  return s
}

/** 오늘로부터 days일 전 시각. */
export function cutoff(days, now = new Date()) {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
}

/** 메일 한 줄 요약(목록용). 본문은 포함하지 않는다. */
export function mailLine(m) {
  const seen = m.seen ? '읽음' : '안 읽음'
  return `uid ${m.uid} | ${toKst(m.date)} | ${sanitizeHeader(m.from, 120)} | ${sanitizeHeader(m.subject)} | ${seen}`
}
