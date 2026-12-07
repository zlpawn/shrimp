import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync, execSync } from "node:child_process";

/**
 * 动态发现与定位 leo-lantern CLI 入口（零固定写死目录）
 *
 * 查找顺序：
 *   1. PATH 里的 leo-lantern 可执行文件
 *   2. 用户全局 skills 安装目录
 *   3. 扫描各 skills 根目录，找带 scripts/cli/index.mjs 的 leo-lantern 目录
 *
 * 只查用户安装位置，不查源码仓库里的相对路径 —— 其他用户不会下载源码。
 *
 * 全都找不到时返回 null，由调用方决定如何引导用户。
 */
export function findLanternCli() {
  try {
    const whichCmd = process.platform === "win32" ? "where leo-lantern" : "which leo-lantern";
    const binPath = execSync(whichCmd, { encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }).trim().split("\n")[0];
    if (binPath && fs.existsSync(binPath)) {
      return binPath;
    }
  } catch {}

  const candidateDirs = [
    path.join(os.homedir(), ".agents", "skills", "leo-lantern"),
    path.join(os.homedir(), ".claude", "skills", "leo-lantern"),
    path.join(os.homedir(), ".shrimp", "skills", "leo-lantern"),
    path.join(os.homedir(), ".gemini", "config", "skills", "leo-lantern")
  ];

  for (const dir of candidateDirs) {
    const cliFile = path.join(dir, "scripts", "cli", "index.mjs");
    if (fs.existsSync(cliFile)) {
      return cliFile;
    }
  }

  // 兜底：扫描 skills 根目录，容忍用户改了安装位置或目录名
  const skillsRoots = [
    path.join(os.homedir(), ".agents", "skills"),
    path.join(os.homedir(), ".claude", "skills"),
    path.join(os.homedir(), ".shrimp", "skills"),
    path.join(os.homedir(), ".gemini", "config", "skills")
  ];
  for (const root of skillsRoots) {
    try {
      if (!fs.existsSync(root)) continue;
      for (const entry of fs.readdirSync(root)) {
        if (!/lantern/i.test(entry)) continue;
        const cliFile = path.join(root, entry, "scripts", "cli", "index.mjs");
        if (fs.existsSync(cliFile)) return cliFile;
      }
    } catch {}
  }

  return null;
}

/**
 * 定位 leo-lantern CLI，找不到就抛出带安装引导的错误。
 */
export function resolveLanternCli() {
  const found = findLanternCli();
  if (found) return found;

  const err = new Error(
    "未找到 leo-lantern，无法驱动浏览器。\n\n" +
    "leo-flow-video 依赖 leo-lantern 提供的 Chrome CDP 自动化通道。\n" +
    "已尝试：PATH、以及 ~/.agents、~/.claude、~/.shrimp、~/.gemini 下的 skills 目录。\n\n" +
    "【请向用户确认】是否安装 leo-lantern 技能？\n" +
    "  - 选定安装后，确保其 CLI 位于 <skill>/scripts/cli/index.mjs 即可被自动发现；\n" +
    "  - 若已安装但位置特殊，可用环境变量 LEO_LANTERN_CLI 指向其入口文件。"
  );
  err.code = "LEO_LANTERN_NOT_FOUND";
  throw err;
}

export function runLantern(cmd, args = []) {
  const cliPath = resolveLanternCli();
  const isDirectBin = !cliPath.endsWith(".mjs") && !cliPath.endsWith(".js");
  const spawnBin = isDirectBin ? cliPath : "node";
  const spawnArgs = isDirectBin ? [cmd, ...args] : [cliPath, cmd, ...args];

  const res = spawnSync(spawnBin, spawnArgs, { encoding: "utf8" });
  if (res.status !== 0) {
    try {
      return { ok: false, error: JSON.parse(res.stderr || res.stdout || "{}").error };
    } catch {
      return { ok: false, error: res.stderr || res.stdout };
    }
  }
  try {
    return JSON.parse(res.stdout || "{}");
  } catch {
    return { ok: true, output: res.stdout };
  }
}

// flow.google.com 启用了 Trusted Types，注入式 eval() 会被浏览器拦截；
// 首次命中后自动降级为 CDP Runtime.evaluate 通道，并缓存该状态避免反复重试。
let forceCdpEval = false;

export function runEval(code) {
  const tmpFile = path.join(os.tmpdir(), `flow_eval_${Date.now()}_${Math.random().toString(36).slice(2)}.js`);
  try {
    fs.writeFileSync(tmpFile, code, "utf8");
    if (forceCdpEval) {
      return runLantern("eval", ["--file", tmpFile, "--cdp"]);
    }
    const primary = runLantern("eval", ["--file", tmpFile]);
    if (primary.ok) return primary;

    const errText = JSON.stringify(primary.error || "");
    if (/Trusted Type|trusted type|unsafe-eval|Content Security Policy/i.test(errText)) {
      forceCdpEval = true;
      console.log("ℹ️ 检测到页面 Trusted Types 限制，自动切换至 CDP 求值通道");
      return runLantern("eval", ["--file", tmpFile, "--cdp"]);
    }
    return primary;
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 共享辅助：在当前页面（项目首页或场景编辑器）的 `flow-base-prompt-box` 中
 * 打开「在提示框中添加素材」菜单，切到「角色」分类并挂载指定角色为 `<flow-ingredient-chip>`。
 */
export async function attachCharacterToPromptBox(characterName) {
  const evalOrThrow = (stepName, code) => {
    const res = runEval(code);
    if (!res.ok) {
      throw new Error(`[${stepName}] 页面求值失败: ${JSON.stringify(res.error)}`);
    }
    return res.evalResult;
  };

  const beforeCount = evalOrThrow(
    "countChipsBefore",
    `(() => document.querySelectorAll('flow-ingredient-chip').length)()`
  ) || 0;

  // 1. 打开「在提示框中添加素材」菜单（兼容项目页与场景页触发器）
  const opened = evalOrThrow(
    "openIngredientMenu",
    `(() => {
      const b = document.querySelector('button.add-menu-trigger')
        || document.querySelector('button.add-ingredient-button')
        || document.querySelector('button[aria-label="在提示框中添加素材"]');
      if (!b) return { ok: false, reason: 'add_trigger_not_found' };
      b.click();
      return { ok: true };
    })()`
  );
  if (!opened?.ok) throw new Error("未找到「在提示框中添加素材」按钮");

  await sleep(900);

  // 2. 切到「角色」分类（确保全部项目角色都在列表里，不只限“最近”）
  evalOrThrow(
    "switchCharacterTab",
    `(() => {
      const btns = Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane *'));
      const charTab = btns.find(e => e.children.length <= 2
        && (e.innerText || '').trim().includes('角色')
        && !e.classList.contains('asset-item')
        && !e.closest('button.asset-item'));
      if (charTab) {
        let target = charTab;
        for (let i = 0; i < 4 && target; i++) {
          if (target.tagName === 'BUTTON' || target.getAttribute('role') === 'menuitem') break;
          target = target.parentElement;
        }
        (target || charTab).click();
        return { clicked: true };
      }
      return { clicked: false };
    })()`
  );
  await sleep(900);

  // 3. 在展开项中匹配角色名称并点击（优先精确匹配首行名称，其次子串匹配）
  const name = String(characterName || "").trim().toLowerCase();
  const selected = evalOrThrow(
    "selectCharacterItem",
    `(() => {
      let items = Array.from(document.querySelectorAll('.cdk-overlay-pane button.asset-item, .cdk-overlay-pane .asset-item'));
      if (!items.length) {
        items = Array.from(document.querySelectorAll('.cdk-overlay-pane button'))
          .filter(b => (b.innerText || '').includes('角色'));
      }
      const normFirstLine = (el) => ((el.innerText || '').trim().split(/\\n/)[0] || '').trim().toLowerCase();
      const hit = items.find(b => normFirstLine(b) === ${JSON.stringify(name)})
        || items.find(b => (b.innerText || '').trim().toLowerCase().includes(${JSON.stringify(name)}));
      if (!hit) {
        return {
          ok: false,
          reason: 'not_found',
          available: items.map(e => (e.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 40))
        };
      }
      hit.click();
      return { ok: true, matchedText: (hit.innerText || '').trim().replace(/\\s+/g, ' ') };
    })()`
  );
  if (!selected?.ok) {
    throw new Error(`未在角色库菜单中找到角色「${characterName}」。可用角色: ${JSON.stringify(selected?.available || [])}`);
  }

  await sleep(600);

  // 4. 若弹出详情区「添加到提示」按钮，点击确认（有的视图单击即添加，有的需二次确认）
  evalOrThrow(
    "confirmAddIngredient",
    `(() => {
      const btn = document.querySelector('.cdk-overlay-pane button.detail-add-to-prompt-btn')
        || Array.from(document.querySelectorAll('.cdk-overlay-pane button')).find(b => (b.innerText || '').includes('添加到提示'));
      if (btn && !btn.disabled && !btn.classList.contains('mat-mdc-button-disabled')) {
        btn.click();
        return { clicked: true };
      }
      return { clicked: false };
    })()`
  );

  // 5. 轮询断言 <flow-ingredient-chip> 数量增加
  for (let i = 0; i < 10; i++) {
    await sleep(500);
    const verified = evalOrThrow(
      "verifyIngredientChip",
      `(() => {
        const chips = Array.from(document.querySelectorAll('flow-ingredient-chip'));
        return {
          count: chips.length,
          chipTexts: chips.map(c => (c.innerText || '').trim())
        };
      })()`
    );
    if ((verified?.count || 0) > beforeCount) {
      return {
        ok: true,
        characterName,
        matchedText: selected.matchedText,
        totalChips: verified.count,
        chipTexts: verified.chipTexts
      };
    }
  }

  throw new Error(`角色「${characterName}」点击后未见原料胶囊标签新增`);
}

export class FlowDriver {
  constructor(options = {}) {
    this.options = options;
    this.claimedTabId = null;
    this.projectUrl = null;
  }

  async ensureBridge() {
    const health = runLantern("health");
    if (health.ok && health.result?.extensionOnline) {
      return true;
    }
    console.log("ℹ️ 正在启动 Leo Lantern 桥接服务并连接 Chrome 扩展...");
    const start = runLantern("start");
    if (!start.ok) {
      const hint = start.error?.code === "bridge_port_occupied"
        ? "\n提示：Bridge 端口被占用，请在 Chrome 扩展「高级设置 → Bridge 地址」里改用推荐端口后重试。"
        : "";
      throw new Error(
        `Leo Lantern 启动失败: ${JSON.stringify(start.error)}${hint}\n` +
        "如果 Chrome 扩展尚未加载，请先在 chrome://extensions 中启用 leo-lantern 扩展。"
      );
    }
    return true;
  }

  /**
   * 只接管已有 Flow 标签页并解析出项目根 URL，**不做任何导航**。
   *
   * 角色流程必须用这个方法：`prepareProject` 会把 URL 归一化到项目根页，
   * 而角色创建/编辑页一旦被导航掉，页面上的角色名称输入框就消失了
   * （只剩媒体库视图的 editable-text-input），导致名称写不进去。
   *
   * @param {string} [projectInput] 项目 URL 或 ID；缺省复用当前打开的 Flow 标签页
   */
  async attachProject(projectInput) {
    let targetUrl = null;
    if (projectInput) {
      targetUrl = projectInput.startsWith("http")
        ? projectInput
        : `https://flow.google.com/project/${projectInput}`;
    }

    const tabsRes = runLantern("tabs");
    if (tabsRes.ok && Array.isArray(tabsRes.result)) {
      const isFlowProjectUrl = (url) => /^https:\/\/flow\.google\.com\/project\//.test(url || "");
      const match = tabsRes.result.find((t) => {
        if (projectInput) {
          return projectInput.startsWith("http")
            ? t.url === projectInput || (t.url || "").startsWith(projectInput)
            : isFlowProjectUrl(t.url) && (t.url || "").includes(projectInput);
        }
        return isFlowProjectUrl(t.url);
      });

      if (match) {
        runLantern("start-task", ["--title=Google Flow Character"]);
        runLantern("claim", ["--tabId", String(match.id)]);
        this.claimedTabId = match.id;

        // 从标签页 URL 推导项目根（去掉 /character/xxx 等子路径）
        const m = (match.url || "").match(/^(https:\/\/flow\.google\.com\/project\/[^/?#]+)/);
        if (m) targetUrl = m[1];
      }
    }

    if (!targetUrl) {
      throw new Error(
        "未找到已打开的 Google Flow 项目标签页。请先在 Chrome 打开目标项目，或显式传 --project <url|id>。"
      );
    }

    this.projectUrl = targetUrl.replace(/\/+$/, "");
    return this.projectUrl;
  }

  async prepareProject(projectInput) {
    let targetUrl = "https://flow.google.com/";
    if (projectInput) {
      if (projectInput.startsWith("http://") || projectInput.startsWith("https://")) {
        targetUrl = projectInput;
      } else {
        targetUrl = `https://flow.google.com/project/${projectInput}`;
      }
    }

    const tabsRes = runLantern("tabs");
    let existingTabId = null;
    if (tabsRes.ok && Array.isArray(tabsRes.result)) {
      // 必须以 flow.google.com 的 /project/ 路径开头，
      // 避免 accounts.google.com/SignOutOptions?...continue=<项目URL> 这类跳转链接被误判
      const isFlowProjectUrl = (url) =>
        /^https:\/\/flow\.google\.com\/project\//.test(url || "");

      const match = tabsRes.result.find(t => {
        if (projectInput) {
          return projectInput.startsWith("http")
            ? t.url === projectInput
            : isFlowProjectUrl(t.url) && t.url.includes(projectInput);
        }
        return isFlowProjectUrl(t.url);
      });
      if (match) {
        existingTabId = match.id;
        // 归一化到项目根页：/edit/<id>、/character、/scene/new 等子页面
        // 都没有「模式/画幅」设置浮层，复用它们会导致参数配置失败。
        const m = (match.url || "").match(/^(https:\/\/flow\.google\.com\/project\/[^/?#]+)/);
        targetUrl = m ? m[1] : match.url;
        if (targetUrl !== match.url) {
          console.log(`↩️ 当前标签页在子页面，将回到项目根页: ${targetUrl}`);
        }
      }
    }

    // 未指定项目且无已打开的工程页：优先接入首页最近使用的项目，避免停在项目列表页
    if (!projectInput && !existingTabId) {
      const probe = runEval(`(() => {
        const links = Array.from(document.querySelectorAll('a[href*="/project/"]'))
          .filter(a => (a.getAttribute('href') || '').startsWith('/project/'));
        return links.length ? { href: new URL(links[0].getAttribute('href'), location.origin).href } : null;
      })()`);
      if (probe.ok && probe.evalResult?.href) {
        targetUrl = probe.evalResult.href;
        console.log(`📂 复用最近项目: ${targetUrl}`);
      }
    }

    console.log(`🌐 任务目标页面: ${targetUrl}`);
    runLantern("start-task", ["--title=Google Flow Video Generator"]);

    if (existingTabId) {
      console.log(`🔄 接入已有 Flow 标签页 (TabId: ${existingTabId})`);
      runLantern("claim", ["--tabId", String(existingTabId)]);
      this.claimedTabId = existingTabId;

      // 若接管到的标签页停在子页面（/edit/、/character、/scene/…），
      // 导航回项目根页，否则没有模式/画幅设置浮层。
      const cur = runEval(`(() => ({ href: location.href }))()`);
      const curHref = cur.ok ? cur.evalResult?.href || "" : "";
      if (curHref && curHref !== targetUrl) {
        console.log(`🧭 从子页面翻回项目根页: ${targetUrl}`);
        runLantern("goto", [targetUrl]);
        await sleep(3500);
      }
    } else {
      console.log(`🧭 正在导航至: ${targetUrl}`);
      runLantern("goto", [targetUrl]);
      await sleep(3000);
    }

    // 若落在项目列表/首页：等待渲染后进入最近使用的项目
    if (!projectInput) {
      for (let i = 0; i < 10; i++) {
        const page = runEval(`(() => {
          const input = document.querySelector('div.ProseMirror');
          const links = Array.from(document.querySelectorAll('a[href*="/project/"]'))
            .filter(a => (a.getAttribute('href') || '').startsWith('/project/'));
          return {
            hasEditor: !!input,
            projectHref: links.length ? new URL(links[0].getAttribute('href'), location.origin).href : null
          };
        })()`);
        const info = page.ok ? page.evalResult : null;
        if (info?.hasEditor) break;
        if (info?.projectHref) {
          console.log(`📂 进入最近项目: ${info.projectHref}`);
          runLantern("goto", [info.projectHref]);
          this.projectUrl = info.projectHref;
          targetUrl = info.projectHref;
          await sleep(3000);
          break;
        }
        await sleep(1500);
      }
    }

    this.projectUrl = targetUrl;

    console.log("⏳ 等待 Google Flow 编辑器就绪...");
    let ready = false;
    for (let i = 0; i < 25; i++) {
      const check = runEval(`(() => {
        const input = document.querySelector('div.ProseMirror');
        const settingsBtn = document.querySelector('button.settings-trigger-button');
        return {
          ready: !!input && !!settingsBtn,
          title: document.title,
          url: location.href
        };
      })()`);
      if (check.ok && check.evalResult?.ready) {
        ready = true;
        break;
      }
      await sleep(1500);
    }

    if (!ready) {
      throw new Error("Google Flow 页面加载超时或未能在页面上找到 Prompt 编辑框与设置按钮");
    }
    console.log("✅ Google Flow 编辑器已成功加载并就绪");
    return targetUrl;
  }

  async configureSettings({ ratio = "16:9", resolution = "720p", count = 1, mode = "video" }) {
    const modeLabel = mode === "image" ? "图片" : "视频";
    console.log(`⚙️ 正在配置生成参数 (模式: ${modeLabel}, 画幅: ${ratio}, ${mode === "image" ? "" : `分辨率: ${resolution}, `}批次: x${count})...`);

    const readStateCode = `(async () => {
      const toggles = Array.from(document.querySelectorAll('.cdk-overlay-container mat-button-toggle'));
      // Angular Material MDC 把选中态放在 mat-button-toggle 自身（aria-checked + mat-button-toggle-checked），
      // 不在内部 <button> 上 —— 这点必须读对，否则校验永远失败。
      const readToggle = (t) => {
        const btn = t.querySelector('button');
        const cls = (t.className || "").toString();
        return {
          text: t.innerText.trim().replace(/\\s+/g, " "),
          checked: t.getAttribute('aria-checked') === 'true'
            || btn?.getAttribute('aria-checked') === 'true'
            || /mat-button-toggle-checked/.test(cls),
          classes: cls
        };
      };
      const states = toggles.map(readToggle);
      const overlayText = document.querySelector('.cdk-overlay-container')?.innerText || "";
      const costMatch = overlayText.match(/消耗\\s*(\\d+)\\s*个点数/);
      // 新版 Flow 把画幅改成了下拉按钮（aria-label="宽高比：9:16"），不再是 toggle
      const aspectBtn = document.querySelector('.cdk-overlay-container button[aria-label^="宽高比"]');
      const aspectLabel = aspectBtn ? (aspectBtn.getAttribute('aria-label') || aspectBtn.innerText || '') : null;
      return { states, overlayText, aspectLabel, pointsCost: costMatch ? parseInt(costMatch[1], 10) : null };
    })()`;

    let result = { ok: false };
    for (let attempt = 1; attempt <= 3; attempt++) {
      // 电脑上设置浮层是一次 toggle：若已打开则先关闭，保证每次从"关"开始
      runEval(`(() => {
        if (document.querySelectorAll('.cdk-overlay-container mat-button-toggle').length > 0) {
          document.body.click();
        }
      })()`);
      await sleep(300);

      const openRes = runEval(`(() => {
        const btn = document.querySelector('button.settings-trigger-button');
        if (btn) btn.click();
        return !!btn;
      })()`);
      if (!openRes.ok || !openRes.evalResult) {
        throw new Error("无法点击设置触发器按钮 (button.settings-trigger-button)");
      }
      await sleep(1200);

      // 校验浮层确实打开且包含开关
      const opened = runEval(`(() => document.querySelectorAll('.cdk-overlay-container mat-button-toggle').length)`);
      if (!opened.ok || !opened.evalResult) {
        console.warn(`⚠️ 第 ${attempt} 次：设置浮层未展开，重试中...`);
        runLantern("press", ["Escape"]);
        await sleep(600);
        continue;
      }

      // 直接调用原生 click()，Angular Material MDC 开关需要可信点击才会更新选中态
      runEval(`(() => {
        const toggles = Array.from(document.querySelectorAll('.cdk-overlay-container mat-button-toggle'));
        const clickText = (pred) => {
          const t = toggles.find(x => pred(x.innerText.trim().replace(/\\s+/g, " ")));
          const btn = t && t.querySelector('button');
          if (btn) { btn.click(); return true; }
          return false;
        };
        clickText(t => t.includes(${JSON.stringify(modeLabel)}));
        clickText(t => t.includes(${JSON.stringify(ratio)}));
        ${mode === "image" ? "" : `clickText(t => t.includes(${JSON.stringify(resolution)}));`}
        ${mode === "image" ? "" : `clickText(t => t.startsWith(${JSON.stringify("x" + count)}));`}
      })()`);
      await sleep(1200);

      // 新版画幅下拉：当前值不是目标画幅时，展开菜单并点选目标项
      const aspectOpen = runEval(`(() => {
        const b = document.querySelector('.cdk-overlay-container button[aria-label^="宽高比"]');
        if (!b) return "none";
        if ((b.getAttribute('aria-label') || '').includes(${JSON.stringify(ratio)})) return "already";
        b.click();
        return "opened";
      })()`);
      if (aspectOpen.ok && aspectOpen.evalResult === "opened") {
        await sleep(800);
        runEval(`(() => {
          const items = Array.from(document.querySelectorAll('.cdk-overlay-container [role=menuitem], .cdk-overlay-container [role=menuitemradio], .cdk-overlay-container [role=option], .cdk-overlay-container mat-option'));
          const it = items.find(e => (e.innerText || '').replace(/\\s+/g, '').includes(${JSON.stringify(ratio)}));
          if (it) it.click();
          return !!it;
        })()`);
        await sleep(1000);
      }

      const stateRes = runEval(readStateCode);
      const states = stateRes.ok ? (stateRes.evalResult?.states || []) : [];
      const pointsCost = stateRes.ok ? stateRes.evalResult?.pointsCost : null;

      const modeOk = states.some(s => s.checked && s.text.includes(modeLabel));
      const aspectLabel = stateRes.ok ? stateRes.evalResult?.aspectLabel : null;
      const aspectOk = states.some(s => s.checked && s.text.includes(ratio))
        || (typeof aspectLabel === "string" && aspectLabel.includes(ratio));
      // 图片模式下浮层没有"分辨率"和"批次"两组开关，不做校验
      const resOk = mode === "image" || states.some(s => s.checked && s.text.includes(resolution));
      const countOk = mode === "image" || states.some(s => s.checked && s.text.replace(/\s/g, "").startsWith("x" + count));
      // 切换模式后浮层内容会重建，需确认仍然是打开状态
      const stillOpen = states.length > 0;

      result = { ok: stillOpen && modeOk && aspectOk && resOk && countOk, modeOk, aspectOk, resOk, countOk, pointsCost, states };

      if (result.ok) {
        const costNote = mode === "image" ? "图片生成，0 点数" : `单次消耗点数: ${pointsCost ?? 60}`;
        console.log(
          `✅ 参数配置完毕 [模式: ${modeLabel}, 画幅: ${ratio}` +
          `${mode === "image" ? "" : `, 分辨率: ${resolution}, 批次: x${count}`}]，${costNote}`
        );
        break;
      }
      console.warn(
        `⚠️ 第 ${attempt} 次参数校验未完全通过 (浮层:${stillOpen ? "✓" : "✗"} 模式:${modeOk ? "✓" : "✗"} 画幅:${aspectOk ? "✓" : "✗"} ` +
        `分辨率:${resOk ? "✓" : "✗"} 批次:${countOk ? "✓" : "✗"})，重试中...`
      );
      runLantern("press", ["Escape"]);
      await sleep(600);
    }

    runLantern("press", ["Escape"]);
    await sleep(300);

    if (!result.ok) {
      const detail = (result.states || []).filter(s => s.checked).map(s => s.text).join(", ") || "无";
      throw new Error(
        `生成参数未能按预期设置 (期望 画幅:${ratio} 分辨率:${resolution} 批次:x${count})，` +
        `当前已选中项: ${detail}。为避免误扣点数，已中止任务。`
      );
    }

    return result.pointsCost ?? 60;
  }

  async attachCharacters(characters = []) {
    const attached = [];
    for (const ch of characters) {
      console.log(`🦁 正在挂载角色资产到提示框: ${ch}...`);
      const res = await attachCharacterToPromptBox(ch);
      console.log(`✅ 已挂载角色「${res.matchedText}」(当前共 ${res.totalChips} 个原料胶囊)`);
      attached.push(res);
    }
    return attached;
  }

  async injectPrompt(promptText) {
    console.log(`✍️ 正在输入提示词: "${promptText.slice(0, 80)}${promptText.length > 80 ? "..." : ""}"`);

    const injectRes = runEval(`(async () => {
      const el = document.querySelector('div.ProseMirror');
      if (!el) return { ok: false, error: "未找到 div.ProseMirror 输入框" };

      const prompt = ${JSON.stringify(promptText)};
      el.focus();
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
      document.execCommand('insertText', false, prompt);

      el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: prompt }));
      el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: prompt }));
      el.dispatchEvent(new Event('change', { bubbles: true }));

      let isGenBtnEnabled = false;
      for (let i = 0; i < 15; i++) {
        await new Promise(r => setTimeout(r, 100));
        const genBtn = document.querySelector('button.generate-icon-button')
          || Array.from(document.querySelectorAll('button')).find(b => (b.getAttribute('aria-label') || '').includes('开始生成'));
        if (genBtn && !genBtn.hasAttribute('disabled') && !genBtn.classList.contains('mat-mdc-button-disabled')) {
          isGenBtnEnabled = true;
          break;
        }
      }

      return {
        ok: true,
        textLength: el.innerText.trim().length,
        isGenBtnEnabled
      };
    })()`);

    if (!injectRes.ok || !injectRes.evalResult?.ok) {
      throw new Error(`提示词注入失败: ${injectRes.error || "未知异常"}`);
    }

    if (!injectRes.evalResult.isGenBtnEnabled) {
      throw new Error("提示词注入后，生成按钮仍处于禁用状态，请核查输入内容与当前项目状态");
    }

    console.log("✅ 提示词已成功注入，生成按钮已处于激活状态");
  }

  async getMediaState() {
    const res = runEval(`(() => {
      // 与 waitForVideoGeneration 的计数口径保持一致（视频 + 图片素材格）
      const tiles = Array.from(document.querySelectorAll('flow-video-tile, flow-image-tile'));
      const completedTiles = tiles.filter(t => {
        const img = t.querySelector('img.thumbnail') || t.querySelector('img');
        const hasSpinner = t.querySelector('mat-progress-bar, mat-spinner, .loading');
        return img && img.src && !hasSpinner;
      });

      return {
        tilesCount: completedTiles.length,
        totalTiles: tiles.length
      };
    })()`);

    return res.ok && res.evalResult ? res.evalResult : { tilesCount: 0, totalTiles: 0 };
  }

  async triggerGeneration() {
    console.log("🚀 正在点击生成按钮...");
    // 必须走 CDP 可信点击：Flow 的 Angular 表单会丢弃合成事件，且静默不报错。
    // 这是 2026-11-30 实测确认的硬约束（详见 references/flow-modules.md 第 6.5 节）。
    const selectors = [
      "button.generate-icon-button",
      "button[aria-label='开始生成']",
      "button[aria-label='Generate']",
    ];
    let clickRes = null;
    for (const sel of selectors) {
      clickRes = runLantern("click", [`--sel=${sel}`, "--cdp"]);
      if (clickRes.ok) {
        console.log(`   点击方式: CDP 可信点击 (${sel})`);
        break;
      }
      // 2026-12-07 实测：CDP 点击已生效、但扩展回执超时（command_timeout）。
      // 此时绝不能换选择器再点一次，否则视频模式会重复扣点；交给后续进度监听确认。
      if (clickRes?.error?.code === "command_timeout") {
        console.warn(`⚠ 点击回执超时 (${sel})，不再重复点击，改由进度监听确认生成是否已开始`);
        clickRes = { ok: true, timedOut: true };
        break;
      }
    }
    if (!clickRes?.ok) {
      throw new Error(`点击生成按钮失败: ${JSON.stringify(clickRes?.error)}`);
    }
    console.log("✅ 生成任务已触发，开始监听渲染进度...");
  }

  async waitForVideoGeneration({ beforeState = { tilesCount: 0 }, timeoutSec = 360, pollIntervalMs = 3000, mode = "video" } = {}) {
    const startTime = Date.now();
    const maxWaitMs = timeoutSec * 1000;
    let lastProgressLog = 0;
    let sawProgress = false;
    const label = mode === "image" ? "图片" : "视频";

    console.log(`⏱️ 正在轮询${label}生成结果 (最长等待 ${timeoutSec} 秒)...`);

    while (Date.now() - startTime < maxWaitMs) {
      await sleep(pollIntervalMs);

      const check = runEval(`(() => {
        const bodyText = document.body.innerText || "";
        const pctMatch = bodyText.match(/(?:image|video|图片|视频)\\s*(\\d{1,3})%/i);
        const percent = pctMatch ? parseInt(pctMatch[1], 10) : null;

        const tiles = Array.from(document.querySelectorAll('flow-video-tile, flow-image-tile'));
        const completedTiles = tiles.filter(t => {
          const img = t.querySelector('img.thumbnail') || t.querySelector('img');
          const hasSpinner = t.querySelector('mat-progress-bar, mat-spinner, .loading');
          return img && img.src && !hasSpinner;
        });

        const isGenerating = tiles.some(t => {
          return t.querySelector('mat-progress-bar, mat-spinner, .loading')
            || (t.innerText && (t.innerText.includes('正在生成') || t.innerText.includes('生成中')));
        }) || percent !== null;

        const isEditPage = location.href.includes('/edit/');
        const editHeaderDl = document.querySelector('button[aria-label="下载媒体内容"]');

        return {
          totalTiles: tiles.length,
          completedCount: completedTiles.length,
          isGenerating,
          percent,
          isEditPage,
          hasHeaderDl: !!editHeaderDl
        };
      })()`);

      const elapsedSec = Math.round((Date.now() - startTime) / 1000);

      if (check.ok && check.evalResult) {
        const { completedCount, hasHeaderDl, isEditPage, percent, isGenerating } = check.evalResult;

        if (percent !== null && percent < 100) {
          sawProgress = true;
          if (elapsedSec - lastProgressLog >= 5) {
            console.log(`⏳ ${label}生成中... ${percent}% (已等待 ${elapsedSec} 秒)`);
            lastProgressLog = elapsedSec;
          }
        } else if (elapsedSec - lastProgressLog >= 10) {
          console.log(`⏳ ${label}渲染中... 已等待 ${elapsedSec} 秒`);
          lastProgressLog = elapsedSec;
        }

        // 完成判定：出现新 tile / 进入编辑页可下载 / 进度条已消失且此前见过进度
        if (
          completedCount > beforeState.tilesCount ||
          (isEditPage && hasHeaderDl) ||
          (sawProgress && percent === null && !isGenerating)
        ) {
          console.log(`🎉 ${label}已完成渲染！`);
          return true;
        }
      }
    }

    throw new Error(`${label}生成超时：在 ${timeoutSec} 秒内未能检测到新${label}生成完毕。请核查浏览器当前界面是否有错误提示。`);
  }

  async downloadFromEditor({ mode = "video" } = {}) {
    const isImage = mode === "image";
    const ext = isImage ? [".png", ".jpg", ".jpeg", ".webp"] : [".mp4"];
    const label = isImage ? "图片" : "视频";
    console.log(`📥 正在通过项目素材格下载${label}...`);

    const downloadsDir = path.join(os.homedir(), "Downloads");
    const beforeFiles = new Set(fs.existsSync(downloadsDir) ? fs.readdirSync(downloadsDir) : []);

    // 回到项目根页（素材格所在处），避免停在编辑页
    const rootUrl = (this.projectUrl || "").replace(/\/(edit|character|scene|tool|trash).*$/, "");
    const cur = runEval(`(() => location.href)()`);
    const curHref = cur.ok ? cur.evalResult || "" : "";
    if (rootUrl && !curHref.startsWith(rootUrl.replace(/\/$/, "") + "/") && curHref !== rootUrl) {
      console.log(`   回到项目根页: ${rootUrl}`);
      runLantern("goto", [rootUrl]);
      await sleep(4000);
    }

    // 等素材格渲染
    const tileSel = isImage ? "flow-image-tile" : "flow-video-tile";
    let tileCount = 0;
    for (let i = 0; i < 15; i++) {
      const r = runEval(`(() => document.querySelectorAll(${JSON.stringify(tileSel)}).length)`);
      tileCount = r.ok ? (r.evalResult || 0) : 0;
      if (tileCount > 0) break;
      await sleep(1000);
    }
    if (!tileCount) {
      throw new Error(`未在项目素材格中找到任何${label}素材`);
    }

    // 点最新一张的「更多选项」→「下载」（2026-12-07 起栅格倒序，最新在左上角）
    // 菜单必须用 CDP 可信点击打开，合成 click 会被 Angular 丢弃
    // 「更多选项」按钮是 visibility:hidden，只有真实鼠标悬停才显形。
    // 合成 mouseenter 无效 —— 必须用 CDP 把鼠标真正移到 tile 上。
    const hoverRes = runEval(`(() => {
      const tiles = Array.from(document.querySelectorAll(${JSON.stringify(tileSel)}));
      // 新版 Flow 素材格按时间倒序（最新在左上角），按页面位置取最靠前的一张
      const last = tiles.slice().sort((a, b) => {
        const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        return (ra.top - rb.top) || (ra.left - rb.left);
      })[0];
      if (!last) return { ok: false };
      last.scrollIntoView({ block: 'center' });
      last.setAttribute('data-flow-target', '1');
      const r = last.getBoundingClientRect();
      return { ok: true, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`);
    const point = hoverRes.ok ? hoverRes.evalResult : null;
    if (!point?.ok) throw new Error("定位最新素材失败");
    //「更多选项」是 visibility:hidden（仅真实 hover 显形），且 Angular Material 菜单
    // 只响应完整的真实鼠标事件序列。两步都必须照做，否则菜单静默不出现。
    // 同步派发（不要用 async，CDP 求值对 async 返回值处理不可靠）：
    // 「更多选项」是 visibility:hidden，需先强制显形；Angular Material 菜单
    // 只认完整真实鼠标事件序列，缺任一步菜单都不出现。
    const openRes = runEval(`(() => {
      const tiles = Array.from(document.querySelectorAll(${JSON.stringify(tileSel)}));
      // 新版 Flow 素材格按时间倒序（最新在左上角），按页面位置取最靠前的一张
      const last = tiles.slice().sort((a, b) => {
        const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        return (ra.top - rb.top) || (ra.left - rb.left);
      })[0];
      if (!last) return { ok: false, error: 'no tile' };
      last.scrollIntoView({ block: 'center' });
      last.setAttribute('data-flow-target', '1');

      let st = document.getElementById('flow-force-visible');
      if (!st) { st = document.createElement('style'); st.id = 'flow-force-visible'; document.head.appendChild(st); }
      st.textContent = "[data-flow-target='1'] button[aria-label='更多选项']{visibility:visible!important;opacity:1!important;display:flex!important;}";

      const more = last.querySelector("button[aria-label='更多选项']")
        || last.querySelector("button[aria-label*='更多']");
      if (!more) return { ok: false, error: 'no more-btn' };

      const rect = more.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      const fire = (t) => more.dispatchEvent(new MouseEvent(t, {
        bubbles: true, cancelable: true, composed: true, view: window,
        clientX: x, clientY: y, button: 0, buttons: t === 'mouseup' ? 0 : 1
      }));
      ['pointerover','mouseover','pointerenter','mouseenter','pointerdown','mousedown','pointerup','mouseup','click']
        .forEach(fire);
      return { ok: true, tileCount: tiles.length };
    })()`);

    if (!openRes.ok || !openRes.evalResult?.ok) {
      throw new Error(`无法打开最新素材的「更多选项」菜单: ${JSON.stringify(openRes.evalResult || openRes.error)}`);
    }

    // 刚生成完时素材格仍在重排，菜单首开可能只挂出空壳，需轮询并重试
    let menuReady = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      await sleep(1200);
      const mc = runEval(`(() => {
        const t = document.querySelector('.cdk-overlay-container')?.innerText || '';
        return { opened: /下载/.test(t), menu: t.replace(/\\s+/g, ' ').slice(0, 120) };
      })()`);
      if (mc.ok && mc.evalResult?.opened) { menuReady = true; break; }
      // 菜单没挂全，重新派发一次点击序列
      runEval(`(() => {
        const more = document.querySelector("[data-flow-target='1'] button[aria-label='更多选项']");
        if (!more) return { ok: false };
        const r = more.getBoundingClientRect();
        const x = r.x + r.width / 2, y = r.y + r.height / 2;
        const fire = (t) => more.dispatchEvent(new MouseEvent(t, {
          bubbles: true, cancelable: true, composed: true, view: window,
          clientX: x, clientY: y, button: 0, buttons: t === 'mouseup' ? 0 : 1
        }));
        document.body.click();
        ['pointerover','mouseover','pointerdown','mousedown','pointerup','mouseup','click'].forEach(fire);
        return { ok: true };
      })()`);
    }
    if (!menuReady) {
      throw new Error("素材「更多选项」菜单未能加载出内容");
    }
    console.log(`   已打开最新${label}的更多选项 (共 ${tileCount} 个素材)`);
    await sleep(1500);

    // 点菜单里的「下载」
    const dlMenu = runEval(`(() => {
      const items = Array.from(document.querySelectorAll('.cdk-overlay-container [role="menuitem"], .cdk-overlay-container button'));
      const dl = items.find(t => /下载/.test((t.innerText || '').trim()));
      if (!dl) {
        return { ok: false, error: 'no download item',
                 menu: (document.querySelector('.cdk-overlay-container')?.innerText || '').slice(0, 200) };
      }
      const r = dl.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const fire = (t) => dl.dispatchEvent(new MouseEvent(t, {
        bubbles: true, cancelable: true, composed: true, view: window,
        clientX: x, clientY: y, button: 0, buttons: t === 'mouseup' ? 0 : 1
      }));
      ['pointerover','mouseover','pointerdown','mousedown','pointerup','mouseup','click'].forEach(fire);
      return { ok: true, picked: (dl.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 20) };
    })()`);
    if (!dlMenu.ok || !dlMenu.evalResult?.ok) {
      throw new Error(`素材菜单中未找到「下载」项: ${JSON.stringify(dlMenu.evalResult || dlMenu.error)}`);
    }
    console.log(`   已点击菜单项: ${dlMenu.evalResult.picked}`);
    await sleep(1500);

    // 若弹出尺寸档位子菜单（图片：1K/2K/4K；视频：原始尺寸/720p），选第一档
    // 同步 IIFE：CDP 求值对 async 返回值处理不可靠（实测可能返回 null）
    const submenu = runEval(`(() => {
      const ov = document.querySelector('.cdk-overlay-container');
      const txt = (ov?.innerText || '');
      if (!/原始尺寸|已高清重塑|1K|2K|4K/.test(txt)) return { skipped: true };
      const items = Array.from(document.querySelectorAll('.cdk-overlay-container [role="menuitem"], .cdk-overlay-container button'));
      const pick = items.find(t => /原始尺寸|1K/.test((t.innerText || '').trim()));
      if (!pick) return { skipped: true };
      pick.click();
      return { picked: (pick.innerText || '').trim().slice(0, 20) };
    })()`);
    const subPicked = submenu.ok && submenu.evalResult && !submenu.evalResult.skipped
      ? submenu.evalResult.picked
      : null;
    if (subPicked) console.log(`   已选择尺寸档位: ${subPicked}`);

    // 等待下载落盘
    console.log("⏳ 正在等待 Chrome 下载完成并捕获文件...");
    let downloadedFile = null;
    const startDl = Date.now();
    let lastDiag = 0;
    while (Date.now() - startDl < 60000) {
      await sleep(1500);
      if (!fs.existsSync(downloadsDir)) continue;
      const currentFiles = fs.readdirSync(downloadsDir);
      const newFiles = currentFiles.filter(f => !beforeFiles.has(f));
      if (Date.now() - lastDiag >= 10000) {
        console.log(`   [诊断] 新增文件: ${newFiles.join(", ") || "无"}`);
        lastDiag = Date.now();
      }

      const hasPartial = newFiles.some(f => f.endsWith('.crdownload') || f.endsWith('.tmp'));
      if (hasPartial) continue;

      const matched = newFiles.find(f => ext.some(e => f.toLowerCase().endsWith(e)));
      if (matched) {
        const fullPath = path.join(downloadsDir, matched);
        const stat = fs.statSync(fullPath);
        // 图片通常 < 1MB，视频必须 > 1MB 才算完整
        const minSize = isImage ? 50 * 1024 : 1024 * 1024;
        if (stat.size > minSize) {
          downloadedFile = fullPath;
          break;
        }
      }
    }

    if (!downloadedFile) {
      throw new Error(
        isImage
          ? "未能成功从 Chrome 下载捕获到新生成的图片文件"
          : "未能成功从 Chrome 下载捕获到新生成的 MP4 视频文件"
      );
    }

    const buffer = fs.readFileSync(downloadedFile);
    try {
      fs.unlinkSync(downloadedFile);
    } catch {}

    return {
      buffer,
      originalName: path.basename(downloadedFile)
    };
  }

  async resetPrompt() {
    runEval(`(() => {
      const el = document.querySelector('div.ProseMirror');
      if (el) {
        el.focus();
        document.execCommand('selectAll', false, null);
        document.execCommand('delete', false, null);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    })()`);
  }

  endTask() {
    runLantern("end-task");
  }
}
