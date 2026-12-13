#!/usr/bin/env bash
# 在 WSL2 Ubuntu 内以 root 运行：为指定引擎（vllm 或 sglang）准备或更新独立 uv 虚拟环境
# 用法：bash setup-wsl-engine.sh <engine:vllm|sglang> <user> <proxy-or-empty> <mode:install|update>
set -euo pipefail
ENGINE="${1:-vllm}"
U="${2:-vllm}"
PROXY="${3:-}"
MODE="${4:-install}"

# 1) 普通用户 + 免密 sudo + wsl.conf
id "$U" >/dev/null 2>&1 || useradd -m -s /bin/bash -G sudo "$U"
echo "$U ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/$U"
printf '[boot]\nsystemd=true\n\n[user]\ndefault=%s\n\n[interop]\nappendWindowsPath=false\n' "$U" > /etc/wsl.conf

# 2) apt 清华源 + gcc 编译工具链（Triton / FlashInfer JIT 需要）
if ! command -v gcc >/dev/null 2>&1 || ! dpkg -s python3.12-dev >/dev/null 2>&1; then
  sed -i 's#http://archive.ubuntu.com#https://mirrors.tuna.tsinghua.edu.cn#g; s#http://security.ubuntu.com#https://mirrors.tuna.tsinghua.edu.cn#g' /etc/apt/sources.list.d/ubuntu.sources 2>/dev/null || true
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq build-essential python3.12-dev python3.12-venv curl >/dev/null
fi

# 3) 写入用户环境变量（保留裸域名与前导点，避免 Python httplib/httpx 走代理导致 SSL 抖动）
H="/home/$U"
{
  if [ -n "$PROXY" ]; then
    echo "export http_proxy=$PROXY https_proxy=$PROXY"
    echo "export no_proxy=localhost,127.0.0.1,127.0.1.1,tsinghua.edu.cn,.tsinghua.edu.cn,modelscope.cn,.modelscope.cn,aliyuncs.com,.aliyuncs.com,hf-mirror.com,.hf-mirror.com"
    echo 'export NO_PROXY="$no_proxy"'
  fi
  echo 'export UV_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple'
  echo 'export UV_HTTP_TIMEOUT=300'
  echo 'export VLLM_USE_MODELSCOPE=True'
  echo 'export SGLANG_USE_MODELSCOPE=true'
  echo 'export HF_ENDPOINT=https://hf-mirror.com'
  echo 'export PATH=$HOME/.local/bin:$PATH'
} > "$H/.leo-inference.env"
grep -q leo-inference.env "$H/.bashrc" || echo '. ~/.leo-inference.env' >> "$H/.bashrc"
chown "$U:$U" "$H/.leo-inference.env"

# 4) 以普通用户身份在独立虚拟环境安装或更新引擎
sudo -u "$U" -H bash -lc "
  set -e
  . ~/.leo-inference.env
  command -v uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | sh
  . ~/.leo-inference.env
  if [ '$ENGINE' = 'sglang' ]; then
    [ -d ~/sglang-env ] || uv venv ~/sglang-env --python 3.12
    . ~/sglang-env/bin/activate
    if [ '$MODE' = 'update' ]; then
      uv pip install -U --prerelease=allow 'sglang[all]' modelscope
    else
      uv pip install --prerelease=allow 'sglang[all]' modelscope
    fi
    # SGLang JIT links against \$VIRTUAL_ENV/lib64/libcudart.so; expose wheel-bundled libcudart there
    CUDART=\$(find ~/sglang-env/lib -name 'libcudart.so*' | sort | head -1 || true)
    if [ -n \"\$CUDART\" ]; then
      mkdir -p ~/sglang-env/lib64
      ln -sf \"\$CUDART\" ~/sglang-env/lib64/libcudart.so
    fi
    python -c \"import sglang, torch; print('sglang', sglang.__version__, 'torch', torch.__version__, 'cuda_ok', torch.cuda.is_available())\"
  else
    [ -d ~/vllm-env ] || uv venv ~/vllm-env --python 3.12
    . ~/vllm-env/bin/activate
    if [ '$MODE' = 'update' ]; then
      uv pip install -U vllm modelscope
    else
      uv pip install vllm modelscope
    fi
    python -c \"import vllm, torch; print('vllm', vllm.__version__, 'torch', torch.__version__, 'cuda_ok', torch.cuda.is_available())\"
  fi
"
echo "SETUP-OK:$ENGINE:$MODE"
