#!/bin/sh
set -eu
cd "$(dirname "$0")"
PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.deno/bin:$PATH"
export PATH
if ! command -v deno >/dev/null 2>&1; then
  echo '需要先安装 Deno 2.7 或更新版本。'
  exit 1
fi
exec deno task inbox:herdr
