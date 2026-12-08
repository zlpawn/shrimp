// 联网请求统一走 curl：它会读 https_proxy 等环境变量，node 自带的 fetch 默认不会
import { spawnSync } from "node:child_process";

export class HttpError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function httpGetJson(url, { timeoutSec = 20 } = {}) {
  const r = spawnSync("curl", ["-sL", "--max-time", String(timeoutSec), "-H", "Accept: application/json", url], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (r.error) throw new HttpError("curl_missing", `无法运行 curl：${r.error.message}`);
  if (r.status !== 0) throw new HttpError("network", `请求失败（curl 退出码 ${r.status}），检查网络 / 代理：${url}`);
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new HttpError("bad_response", `返回的不是 JSON：${r.stdout.slice(0, 120)}`);
  }
}
