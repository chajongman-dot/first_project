import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ImapFlow } from 'imapflow'

const run = promisify(execFile)

export const KEYCHAIN_SERVICE = 'naver-mail-mcp'
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** 환경변수에서 계정(주소)을 읽는다. 비밀번호가 아니다. */
export function getUser() {
  const user = process.env.NAVER_USER ?? ''
  if (!EMAIL.test(user)) {
    throw new UserError('NAVER_USER 환경변수가 없거나 메일 주소 형식이 아닙니다. README의 등록 절차를 확인하세요.')
  }
  return user
}

/**
 * 비밀번호는 macOS 키체인에서만 읽는다. 셸을 거치지 않고(execFile), 값은 반환할 뿐
 * 로그·오류 메시지·도구 출력에 절대 넣지 않는다.
 */
export async function getPassword(user) {
  try {
    const { stdout } = await run('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', user, '-w'])
    const pass = stdout.replace(/\r?\n$/, '')
    if (!pass) throw new UserError('키체인의 비밀번호가 비어 있습니다.')
    return pass
  } catch (err) {
    if (err instanceof UserError) throw err
    if (err && err.code === 44) {
      throw new UserError('키체인에 이 계정의 항목이 없습니다. README의 "비밀번호 넣기" 절차를 먼저 하세요.')
    }
    throw new UserError('키체인에서 비밀번호를 읽지 못했습니다. 접근 허용창을 거절했거나 잠겨 있을 수 있습니다.')
  }
}

/** 사용자에게 그대로 보여 줘도 안전한 오류. */
export class UserError extends Error {
  name = 'UserError'
}

/** IMAP 오류를 비밀 정보 없이 이해하기 쉬운 문구로 바꾼다. */
export function explainImapError(err) {
  if (err instanceof UserError) return err.message
  if (err && err.authenticationFailed) {
    return '로그인에 실패했습니다. 네이버 메일 환경설정에서 IMAP 사용이 켜져 있는지, 2단계 인증 계정이면 일반 비밀번호가 아니라 애플리케이션 비밀번호를 넣었는지 확인하세요.'
  }
  if (err && (err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT')) {
    return '네이버 IMAP 서버(imap.naver.com)에 연결하지 못했습니다. 네트워크를 확인하세요.'
  }
  if (err && /mailbox|nonexistent|doesn't exist|not exist/i.test(String(err.message))) {
    return '해당 폴더를 열 수 없습니다. naver_list_folders로 폴더 이름을 확인하세요.'
  }
  return '메일 서버 요청이 실패했습니다.'
}

/**
 * IMAP에 접속해 fn(client)을 실행하고 반드시 연결을 닫는다.
 * 읽기 전용 작업만 하도록 호출하는 쪽에서 폴더를 readOnly로 연다.
 */
export async function withClient(fn) {
  const user = getUser()
  const pass = await getPassword(user)
  const client = new ImapFlow({
    host: 'imap.naver.com',
    port: 993,
    secure: true,
    auth: { user, pass },
    logger: false,
    socketTimeout: 30_000,
  })
  // 처리하지 않은 오류 이벤트가 프로세스를 죽이지 않게 한다. 내용은 기록하지 않는다.
  client.on('error', () => {})
  await client.connect()
  try {
    return await fn(client)
  } finally {
    await client.logout().catch(() => {})
  }
}

/** 폴더를 읽기 전용(EXAMINE)으로 열고 fn을 실행한 뒤 잠금을 푼다. */
export async function withReadOnlyMailbox(client, folder, fn) {
  const lock = await client.getMailboxLock(folder, { readOnly: true })
  try {
    return await fn()
  } finally {
    lock.release()
  }
}
