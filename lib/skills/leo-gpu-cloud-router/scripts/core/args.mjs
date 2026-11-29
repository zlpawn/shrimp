/**
 * 零依赖参数解析。
 *
 * 支持：`--flag`、`--flag value`、`--key=value`、`--no-<flag>`、位置参数、
 * `--` 之后原样透传。不引入 commander / yargs —— skill 要独立可跑。
 */

export class Command {
  constructor(argv) {
    this.flags = {};
    this.positional = [];
    this.raw = [...argv];

    let i = 0;
    let passthrough = false;
    while (i < argv.length) {
      const token = argv[i];
      if (passthrough) {
        this.positional.push(token);
        i += 1;
        continue;
      }
      if (token === "--") {
        passthrough = true;
        i += 1;
        continue;
      }
      if (token.startsWith("--")) {
        const body = token.slice(2);
        const eq = body.indexOf("=");
        if (eq !== -1) {
          const value = body.slice(eq + 1);
          this.flags[body.slice(0, eq)] = /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value;
          i += 1;
          continue;
        }
        if (body.startsWith("no-")) {
          this.flags[body.slice(3)] = false;
          i += 1;
          continue;
        }
        const next = argv[i + 1];
        // 布尔开关：下一个是另一个选项或以 - 开头，就按 true 处理
        if (next === undefined || next.startsWith("-")) {
          this.flags[body] = true;
          i += 1;
          continue;
        }
        // 数字形态自动转换，便于 --interval 5
        this.flags[body] = /^-?\d+(\.\d+)?$/.test(next) ? Number(next) : next;
        i += 2;
        continue;
      }
      if (token.startsWith("-") && token.length > 1) {
        // 短选项按布尔处理，兼容 -h
        this.flags[token.slice(1)] = true;
        i += 1;
        continue;
      }
      this.positional.push(token);
      i += 1;
    }

    this.commandName = this.positional[0] || null;
    if (this.commandName) this.positional = this.positional.slice(1);
  }

  get json() {
    return Boolean(this.flags.json);
  }

  /** 站点：cn（中国站，默认）或 global（全球站） */
  get site() {
    return this.flags.site === "global" ? "global" : "cn";
  }

  get maxChars() {
    return Number(this.flags["max-chars"] || 8000);
  }

  helpText(routes) {
    const lines = [
      "leo-radeon —— AMD Radeon Cloud 远程 GPU 算力管家（独立运行，不依赖网关）",
      "",
      "用法： leo-radeon <命令> [选项] [位置参数]",
      "",
      "命令：",
    ];
    const docs = {
      init: "检查环境并给出下一步（先跑这个）",
      doctor: "完整体检：执行层、登录、控制台会话、积分",
      "install-cli": "安装官方 rcc：默认 uv tool install（需用户同意；--method uv|pipx|pip；--uninstall 卸载）",
      login: "rcc 浏览器登录（保存 rcc_ 令牌）",
      status: "账号、积分与当前实例（--watch 持续轮询）",
      catalog: "可用镜像/资源池/规格（--kind environment|resource_pool|resource_template）",
      capabilities: "服务端支持哪些 RCC 高级能力",
      cookies: "控制台会话（--refresh 从本机 Chrome 导出）",
      up: "启动 Notebook 实例（--env / --pod-type / --resource-template）",
      down: "销毁实例停止计费（必须 --confirm）",
      ssh: "打印 SSH 连接命令",
      exec: "在实例上执行命令： exec \"rocm-smi\"",
      cp: "本地与实例间拷贝： cp ./x instance:/workspace/",
      "serve-list": "审核目录里可一键部署的模型",
      serve: "部署审核目录模型： serve <model>",
      deploy: "部署任意 HF/ModelScope 权重： deploy Qwen/Qwen3-8B",
      wait: "轮询到实例就绪并落盘端点凭证",
      credentials: "从 rcc 拉取端点凭证（0600 落盘，不打印密钥）",
      probe: "探活端点（列模型 + 一次补全）",
      chat: "调用模型： chat \"你好\" [--stream]",
      models: "列出端点上的模型",
      config: "查看/写入默认参数（--set 配合 --env 等）",
    };
    const width = Math.max(...Object.keys(docs).map((k) => k.length));
    for (const key of Object.keys(docs)) {
      lines.push(`  ${key.padEnd(width)}  ${docs[key]}`);
    }
    lines.push(
      "",
      "全局选项： --json  --site cn|global  --max-chars N  --timeout 秒",
      "",
      "示例：",
      "  leo-radeon init",
      "  leo-radeon up --env 'vLLM · Stable' --use-pvc",
      "  leo-radeon deploy Qwen/Qwen3-8B --source modelscope --dry-run",
      "  leo-radeon wait && leo-radeon chat \"用一句话介绍 ROCm\"",
      "  leo-radeon down --confirm",
    );
    void routes;
    return lines.join("\n");
  }
}
