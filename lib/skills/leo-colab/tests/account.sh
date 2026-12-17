#!/usr/bin/env bash
# Use only fake binaries, including for logout.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export PATH="$tmp:$PATH"
cat > "$tmp/uv" <<'UV'
#!/bin/bash
case "$*" in
  'tool dir --bin') dirname "$0" ;;
  'tool list') echo 'google-colab-cli v0.8.1' ;;
  '--version') echo 'uv test' ;;
  *) exit 2 ;;
esac
UV
cat > "$tmp/colab" <<'CLI'
#!/bin/bash
case "$1" in
  version|logout|usage) echo "$1" ;;
  sessions)
    case "$MODE" in
      success) echo private-session ;;
      consent) echo 'Enter the authorization code: private-url' >&2; exit 1 ;;
      network) echo 'network failure' >&2; exit 1 ;;
    esac ;;
  *) exit 2 ;;
esac
CLI
printf '#!/bin/bash\nexit 0\n' > "$tmp/curl"
chmod +x "$tmp"/*
run() {
  local rc=0 output
  output=$(MODE="$1" bash scripts/cli.sh "$2" </dev/null 2>&1) || rc=$?
  [[ $rc == "$3" && "$output" == *"$4"* && "$output" != *private-* ]] || exit 1
}
run success auth-status 0 已登录
run success usage 0 usage
run success logout 0 logout
run success doctor 0 已登录
run consent auth-status 3 授权
run network auth-status 1 网络
run consent login 2 交互式终端
echo PASS
