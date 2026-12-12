#!/usr/bin/env bash
# 在 WSL Ubuntu 内以 root 运行：安装 vLLM 运行环境
# 用法（Windows 侧）：wsl -d Ubuntu-24.04 -u root -- bash /path/to/setup-ubuntu.sh <user> <proxy-or-empty>
# 例：bash setup-ubuntu.sh vllm http://127.0.0.1:7897
set -euo pipefail
U="${1:-vllm}"
PROXY="${2:-}"

# 1) 普通用户 + 免密 sudo + 默认登录用户
id "$U" >/dev/null 2>&1 || useradd -m -s /bin/bash -G sudo "$U"
echo "$U ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/$U"
printf '[boot]\nsystemd=true\n\n[user]\ndefault=%s\n\n[interop]\nappendWindowsPath=false\n' "$U" > /etc/wsl.conf

# 2) apt 换清华源 + 编译工具链（Triton 运行时 JIT 需要 gcc，否则报 "Failed to find C compiler"）
sed -i 's#http://archive.ubuntu.com#https://mirrors.tuna.tsinghua.edu.cn#g; s#http://security.ubuntu.com#https://mirrors.tuna.tsinghua.edu.cn#g' /etc/apt/sources.list.d/ubuntu.sources || true
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq build-essential python3.12-dev python3.12-venv curl >/dev/null

# 3) 环境变量文件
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
  echo 'export HF_ENDPOINT=https://hf-mirror.com'
  echo 'export PATH=$HOME/.local/bin:$PATH'
} > "$H/.vllm-lab.env"
grep -q vllm-lab.env "$H/.bashrc" || echo '. ~/.vllm-lab.env' >> "$H/.bashrc"
chown "$U:$U" "$H/.vllm-lab.env"

# 4) uv + venv + vllm（以普通用户身份）
sudo -u "$U" -H bash -lc '
  set -e
  . ~/.vllm-lab.env
  command -v uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | sh
  . ~/.vllm-lab.env
  [ -d ~/vllm-env ] || uv venv ~/vllm-env --python 3.12
  . ~/vllm-env/bin/activate
  uv pip install vllm modelscope
  python -c "import vllm, torch; print(\"vllm\", vllm.__version__, \"torch\", torch.__version__, \"cuda_ok\", torch.cuda.is_available())"
'
echo "SETUP-OK"
