/**
 * 本 skill 专属的 SSH 密钥管理。
 *
 * 为什么不复用 ~/.ssh/id_ed25519：那把通常是给 GitHub、服务器等用的全局身份，
 * 让本 skill 的代管实例去授权它，一旦泄露，爆炸半径是整个开发机身份。
 * 专属密钥的爆炸半径只有：本 skill 管理的 Radeon 实例。
 *
 * 位置固定在状态目录下 —— 每个用户/每台机器各自生成各自的密钥：
 *   <状态目录>/providers/radeon/ssh/id_ed25519
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { providerPath } from "../../core/paths.mjs";

/** 专属密钥路径。刻意不提供指向任意私钥的开关，避免误把全局身份上传到云端。 */
export function sshKeyPaths() {
  const priv = providerPath("radeon", "ssh", "id_ed25519");
  return {
    privateKey: priv,
    publicKey: `${priv}.pub`,
    // 用专属 known_hosts，避免污染用户的 ~/.ssh/known_hosts
    knownHosts: providerPath("radeon", "ssh", "known_hosts"),
  };
}

/** 私钥是否存在 */
export function hasSshKey() {
  const { privateKey, publicKey } = sshKeyPaths();
  return fs.existsSync(privateKey) && fs.existsSync(publicKey);
}

function run(cmd, args, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`${cmd} 失败：${String(stderr || err.message).slice(-400)}`));
        return;
      }
      resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

/**
 * 确保专属密钥存在；不存在就生成一把 ed25519。
 *
 * 默认无 passphrase —— 本 skill 要能自动化执行 exec/cp。
 * 想给密钥加密码保护，请自行运行 `ssh-keygen -p -f <私钥路径>`，再用 ssh-agent。
 */
export async function ensureSshKey({ force = false, comment = "leo-gpu-cloud-router" } = {}) {
  const paths = sshKeyPaths();
  if (!force && hasSshKey()) return { ...paths, created: false };

  fs.mkdirSync(path.dirname(paths.privateKey), { recursive: true });
  fs.mkdirSync(path.dirname(paths.knownHosts), { recursive: true });

  if (force && fs.existsSync(paths.privateKey)) {
    fs.unlinkSync(paths.privateKey);
  }
  if (fs.existsSync(paths.publicKey)) {
    fs.unlinkSync(paths.publicKey);
  }

  await run("ssh-keygen", ["-t", "ed25519", "-N", "", "-C", comment, "-f", paths.privateKey]);

  // 私钥只给自己读
  try {
    fs.chmodSync(paths.privateKey, 0o600);
    fs.chmodSync(paths.publicKey, 0o644);
  } catch {
    /* Windows 上 chmod 语义不同，忽略 */
  }

  return {
    ...paths,
    created: true,
    publicKeyContent: fs.readFileSync(paths.publicKey, "utf8").trim(),
  };
}

/** 读取公钥内容 */
export function readPublicKey() {
  const { publicKey } = sshKeyPaths();
  if (!fs.existsSync(publicKey)) return null;
  return fs.readFileSync(publicKey, "utf8").trim();
}

/** 计算本地公钥指纹，便于和平台上已登记的比对 */
export async function localFingerprint() {
  const { publicKey } = sshKeyPaths();
  if (!fs.existsSync(publicKey)) return null;
  const { stdout } = await run("ssh-keygen", ["-lf", publicKey]);
  // 输出形如 "256 SHA256:xxxx comment (ED25519)"
  const match = stdout.match(/SHA256:[A-Za-z0-9+/=]+/);
  return match ? match[0] : stdout.trim();
}
