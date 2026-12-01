#!/usr/bin/env bash
# PostToolUse 훅 (Write|Edit): portfolio/ 안의 소스를 고치면 npm run lint를 실행한다.
# 린트가 실패하면 종료 코드 2로 끝내서, 오류 내용을 Claude에게 돌려준다.
# 입력은 표준 입력의 JSON(tool_input.file_path)이다.

file=$(jq -r '.tool_response.filePath // .tool_input.file_path // empty')

case "$file" in
  */portfolio/node_modules/* | */portfolio/dist/*) exit 0 ;;
  */portfolio/src/* | */portfolio/index.html | */portfolio/vite.config.ts | */portfolio/package.json | */portfolio/tsconfig*.json) ;;
  *) exit 0 ;;
esac

cd "${CLAUDE_PROJECT_DIR:-.}/portfolio" || exit 0

# oxlint는 경고(warning)만 있으면 성공(0)으로 끝나므로, 경고도 Claude에게 알리려고 --deny-warnings를 준다.
if ! out=$(npm run lint -- --deny-warnings 2>&1); then
  {
    echo "portfolio 린트가 실패했습니다. 방금 고친 파일: $file"
    echo "$out"
  } >&2
  exit 2
fi
exit 0
