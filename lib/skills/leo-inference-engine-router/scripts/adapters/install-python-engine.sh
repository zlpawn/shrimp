#!/usr/bin/env bash
# Unified Python engine installer/updater for vLLM & SGLang.
# Supports both:
#   - WSL2 root bootstrap (--wsl-root): creates user, writes /etc/wsl.conf, installs gcc/python3-dev, then installs engine as user
#   - Native Linux / macOS user-space (default): zero root/sudo required, respects custom VENV_DIR and WORKSPACE_DIR
#
# Usage:
#   bash install-python-engine.sh [--wsl-root] <engine:vllm|sglang> <mode:install|update> <venv_dir> <user> <proxy_or_empty> <mirror:cn|global>
set -euo pipefail

WSL_ROOT=0
if [ "${1:-}" = "--wsl-root" ]; then
  WSL_ROOT=1
  shift
fi

ENGINE="${1:-vllm}"
MODE="${2:-install}"
VENV_DIR="${3:-$HOME/${ENGINE}-env}"
TARGET_USER="${4:-$(id -un)}"
PROXY="${5:-}"
MIRROR="${6:-cn}"

install_as_user() {
  local venv_path="$1"
  local env_file="$2"
  mkdir -p "$(dirname "$env_file")" "$(dirname "$venv_path")"

  {
    if [ -n "$PROXY" ]; then
      echo "export http_proxy=$PROXY https_proxy=$PROXY"
      if [ "$MIRROR" = "cn" ]; then
        echo "export no_proxy=localhost,127.0.0.1,127.0.1.1,tsinghua.edu.cn,.tsinghua.edu.cn,modelscope.cn,.modelscope.cn,aliyuncs.com,.aliyuncs.com,hf-mirror.com,.hf-mirror.com"
      else
        echo "export no_proxy=localhost,127.0.0.1,127.0.1.1"
      fi
      echo 'export NO_PROXY="$no_proxy"'
    fi
    if [ "$MIRROR" = "cn" ]; then
      echo 'export UV_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple'
      echo 'export VLLM_USE_MODELSCOPE=True'
      echo 'export SGLANG_USE_MODELSCOPE=true'
      echo 'export HF_ENDPOINT=https://hf-mirror.com'
    fi
    echo 'export UV_HTTP_TIMEOUT=300'
    echo 'export PATH=$HOME/.local/bin:$PATH'
  } > "$env_file"

  if [ -f "$HOME/.bashrc" ]; then
    grep -q "$(basename "$env_file")" "$HOME/.bashrc" || echo ". \"$env_file\"" >> "$HOME/.bashrc"
  fi
  # shellcheck disable=SC1090
  . "$env_file"

  if ! command -v uv >/dev/null 2>&1; then
    curl -LsSf https://astral.sh/uv/install.sh | sh
    # shellcheck disable=SC1090
    . "$env_file"
  fi

  [ -d "$venv_path" ] || uv venv "$venv_path" --python 3.12
  # shellcheck disable=SC1091
  . "$venv_path/bin/activate"

  if [ "$ENGINE" = "sglang" ]; then
    if [ "$MODE" = "update" ]; then
      uv pip install -U --prerelease=allow "sglang[all]" modelscope
    else
      uv pip install --prerelease=allow "sglang[all]" modelscope
    fi
    # SGLang JIT links against $VIRTUAL_ENV/lib64/libcudart.so; expose wheel-bundled libcudart if present
    CUDART=$(find "$venv_path/lib" -name 'libcudart.so*' 2>/dev/null | sort | head -1 || true)
    if [ -n "$CUDART" ]; then
      mkdir -p "$venv_path/lib64"
      ln -sf "$CUDART" "$venv_path/lib64/libcudart.so"
    fi
    python -c "import sglang, torch; print('sglang', sglang.__version__, 'torch', torch.__version__, 'cuda_ok', torch.cuda.is_available())"
  else
    if [ "$MODE" = "update" ]; then
      uv pip install -U vllm modelscope
    else
      uv pip install vllm modelscope
    fi
    python -c "import vllm, torch; print('vllm', vllm.__version__, 'torch', torch.__version__, 'cuda_ok', torch.cuda.is_available())"
  fi
}

if [ "$WSL_ROOT" = "1" ]; then
  id "$TARGET_USER" >/dev/null 2>&1 || useradd -m -s /bin/bash -G sudo "$TARGET_USER"
  echo "$TARGET_USER ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/$TARGET_USER"
  printf '[boot]\nsystemd=true\n\n[user]\ndefault=%s\n\n[interop]\nappendWindowsPath=false\n' "$TARGET_USER" > /etc/wsl.conf

  if ! command -v gcc >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
    if command -v apt-get >/dev/null 2>&1; then
      if [ "$MIRROR" = "cn" ] && [ -f /etc/apt/sources.list.d/ubuntu.sources ]; then
        sed -i 's#http://archive.ubuntu.com#https://mirrors.tuna.tsinghua.edu.cn#g; s#http://security.ubuntu.com#https://mirrors.tuna.tsinghua.edu.cn#g' /etc/apt/sources.list.d/ubuntu.sources 2>/dev/null || true
      fi
      apt-get update -qq
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq build-essential python3-dev python3-venv curl >/dev/null
    fi
  fi

  USER_HOME=$(getent passwd "$TARGET_USER" | cut -d: -f6)
  [ -n "$USER_HOME" ] || USER_HOME="/home/$TARGET_USER"
  RESOLVED_VENV="${VENV_DIR/#\~/$USER_HOME}"
  ENV_FILE="$USER_HOME/.leo-inference.env"

  sudo -u "$TARGET_USER" -H env ENGINE="$ENGINE" MODE="$MODE" PROXY="$PROXY" MIRROR="$MIRROR" \
    bash -c "$(declare -f install_as_user); install_as_user \"\$1\" \"\$2\"" _ "$RESOLVED_VENV" "$ENV_FILE"
else
  RESOLVED_VENV="${VENV_DIR/#\~/$HOME}"
  ENV_FILE="$HOME/.leo-inference.env"
  install_as_user "$RESOLVED_VENV" "$ENV_FILE"
fi

echo "SETUP-OK:$ENGINE:$MODE"
