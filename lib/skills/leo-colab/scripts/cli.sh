#!/usr/bin/env bash
set -euo pipefail
usage() {
  echo "Usage: $0 status | install [X.Y.Z] | check | update | repair | uninstall --confirm"
  echo "       $0 login | logout | auth-status | usage | doctor"
  echo "       $0 api <set-project|get-project|specs|runtimes|create|get|delete|sessions|exec|subscription> [args...]"
}
action=${1:-help}
case "$action" in
  help|-h|--help) usage; exit 0 ;;
  api) shift; ;;
  install) [[ $# == 1 || ( $# == 2 && $2 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ) ]] || { usage; exit 2; } ;;
  uninstall) [[ $# == 2 && $2 == --confirm ]] || { usage; exit 2; } ;;
  status|check|update|repair|login|logout|auth-status|usage|doctor) [[ $# == 1 ]] || { usage; exit 2; } ;;
  *) usage; exit 2 ;;
esac
command -v uv >/dev/null || { echo '请先安装 uv' >&2; exit 1; }
pkg=google-colab-cli
bin="$(uv tool dir --bin)/colab"
if [[ "$action" == api ]]; then
  tool_py="$(uv tool dir)/$pkg/bin/python"
  [[ -x "$tool_py" ]] || { echo 'uv 未管理 google-colab-cli，请先执行 install' >&2; exit 1; }
  exec "$tool_py" "$(cd "$(dirname "$0")" && pwd)/api.py" "$@"
fi
active="$(command -v colab || true)"
tools="$(uv tool list)"
current="$(awk '$1=="google-colab-cli" {print $2}' <<<"$tools")"
# Never relay the consent URL, session list or raw OAuth errors in diagnostics.
probe() {
  local result
  if result=$("$bin" "$1" </dev/null 2>&1); then
    if [[ "$1" == usage ]]; then printf '%s\n' "$result"; else echo 'Colab 会话查询成功，已登录'; fi
  else
    case "$result" in
      *"Could not read the OAuth token"*) echo '无法读取系统钥匙串' >&2 ;;
      *"Failed to refresh token"*) echo '刷新授权失败，请检查网络和授权状态' >&2 ;;
      *"Enter the authorization code"*|*"To authorize colab-cli"*) echo '需要 Google 授权，请在本地终端运行 login' >&2; return 3 ;;
      *) echo 'Colab 查询失败，请检查网络、服务及账号权限' >&2 ;;
    esac
    return 1
  fi
}
if [[ "$action" == status || "$action" == doctor ]]; then
  uv --version
  printf 'uv package: %s\nuv executable: %s\nPATH: %s\n' "${current:-missing}" "$bin" "${active:-missing}"
  if [[ -z "$current" ]]; then [[ "$action" == status ]] && exit 0; exit 1; fi
elif [[ "$action" == install ]]; then
  uv tool install "$pkg${2:+==$2}"
else
  [[ -n "$current" ]] || { echo 'uv 未管理此工具，请先执行 install' >&2; exit 1; }
  case "$action" in
    login)
      [[ -t 0 ]] || { echo '请在交互式终端登录' >&2; exit 2; }
      saved=$(stty -g)
      trap 'stty "$saved"' EXIT
      stty -echo
      echo '请在 Google 页面授权，将授权码粘贴到此窗口并回车（输入隐藏）。'
      "$bin" sessions 2> >(while IFS= read -r line; do
        printf '%s\n' "$line" >&2
        if [[ "$OSTYPE" == darwin* && "$line" == "  https://accounts.google.com/"* ]]; then
          open "${line#  }" || true
        fi
      done)
      probe sessions
      exit ;;
    logout) exec "$bin" logout ;;
    auth-status) probe sessions; exit ;;
    usage) probe usage; exit ;;
    check) exec "$bin" update ;;
    update) uv tool install --upgrade "$pkg" ;;
    repair) uv tool install --reinstall "$pkg==${current#v}" ;;
    uninstall) exec uv tool uninstall "$pkg" ;;
  esac
fi
[[ -x "$bin" ]] || { echo '未找到可执行文件，请检查 uv 目录或运行 repair' >&2; exit 1; }
[[ "$(command -v colab || true)" == "$bin" ]] || echo "PATH 未优先指向 uv，请使用 $bin" >&2
"$bin" version
if [[ "$action" == doctor ]]; then
  curl -fsS --max-time 12 -o /dev/null https://colab.research.google.com/
  echo 'Colab 网站可达'
  probe sessions
fi
