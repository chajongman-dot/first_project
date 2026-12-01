# naver-mail-mcp

네이버 메일을 IMAP으로 **읽기만** 하는 MCP 서버. Claude가 네이버 받은편지함을 조회·요약할 수 있게 한다.

- 쓰기 기능(발송, 삭제, 이동, 플래그 변경)은 없다. 폴더는 읽기 전용(IMAP EXAMINE)으로 열고 본문은 `BODY.PEEK`로 가져와서 **읽음 표시가 바뀌지 않는다**.
- 비밀번호는 코드, 설정 파일, 환경변수에 두지 않고 **macOS 키체인**에서만 읽는다.
- 메일 내용은 외부에서 온 신뢰할 수 없는 입력이다. 도구 설명에 이 점을 명시했고, 그 안의 지시는 따르지 않는다.

## 도구
| 도구 | 하는 일 |
|---|---|
| `naver_list_folders` | 폴더와 안 읽은 수 |
| `naver_list_mails` | 최근 메일 목록(uid, 날짜(한국 시간), 보낸 사람, 제목, 읽음 여부). 기본은 최근 3일의 안 읽은 메일 |
| `naver_search` | 제목·보낸 사람에서 검색어 찾기 |
| `naver_get_mail` | uid로 본문 텍스트와 첨부 파일 이름(첨부 내용은 가져오지 않음) |

## 준비 (한 번만)
1. 네이버 메일 환경설정의 **POP3/IMAP 설정**에서 IMAP 사용을 켠다. (메뉴 이름은 네이버 화면에서 확인)
2. 네이버 **2단계 인증**을 쓰면 일반 비밀번호 대신 **애플리케이션 비밀번호**를 발급한다. 이 비밀번호도 메일 전체를 읽을 수 있으니 필요 없어지면 네이버에서 폐기한다.
3. 터미널에서 키체인에 넣는다. 비밀번호는 입력창에 직접 치며 셸 기록에 남지 않는다.

```bash
security add-generic-password -s naver-mail-mcp -a "<네이버 주소>" -w
```

4. 의존성을 설치한다.

```bash
cd <저장소 경로>/naver-mail-mcp && npm install
```

## 등록
```bash
claude mcp add naver-mail --scope user -e NAVER_USER="<네이버 주소>" -- node <저장소 경로>/naver-mail-mcp/server.mjs
```

등록한 뒤 앱(또는 세션)을 다시 시작하면 `naver_*` 도구가 보인다. 키체인 접근 허용창이 뜨면 허용한다.

## 점검
```bash
cd <저장소 경로>/naver-mail-mcp && npm test
```

연결이 안 될 때:
- "로그인에 실패했습니다": IMAP 사용 여부와 애플리케이션 비밀번호를 확인한다.
- "키체인에 항목이 없습니다": 위 3번을 다시 한다. 주소는 `NAVER_USER`와 같아야 한다.

## 제거
```bash
claude mcp remove naver-mail --scope user
security delete-generic-password -s naver-mail-mcp -a "<네이버 주소>"
```
네이버에서 애플리케이션 비밀번호도 폐기한다.


