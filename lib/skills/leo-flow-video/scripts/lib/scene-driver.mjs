/**
 * Google Flow 场景模块（Scene）驱动
 *
 * 场景 = 多片段拼接的时间线。单次片段 15 秒，可串联成更长的成片。
 *
 * ## 关键路由事实（实测 2026-11-30）
 *
 * | 路由 | 状态 |
 * | :--- | :--- |
 * | 侧栏「场景」 | 同一 URL 的视图切换，空状态「开始创建或拖放媒体」 |
 * | `/project/<id>/scene/new` | ❌ **坏的** —— 标题显示「出了点问题。」，时间线只有 00/01 两格，添加素材后总时长恒为 00:00:00 |
 * | `/project/<id>/scene/<uuid>` | ✅ 正常 —— 正确入口是顶部 `+` → 「新建场景」 |
 *
 * 所以本模块**不驱动 `/scene/new`**，而是走「添加媒体菜单 → 新建场景」。
 *
 * ## 点击方式（与角色模块一致的规律）
 *
 * - 侧栏「场景」、`添加片段`、`新建场景`、素材行、「添加媒体」：**必须原生 `el.click()`**
 * - 素材选择器打开后，点素材行只选中，还需点 `.detail-add-to-prompt-btn` 确认
 */

import { runLantern, runEval, sleep } from "./flow-driver.mjs";

function evalSync(name, code) {
  const res = runEval(code);
  if (!res.ok) {
    throw new Error(`[${name}] 页面求值失败: ${JSON.stringify(res.error)}`);
  }
  return res.evalResult;
}

export class SceneDriver {
  /**
   * @param {object} opts
   * @param {string} opts.projectUrl 项目根地址
   */
  constructor({ projectUrl }) {
    this.projectUrl = (projectUrl || "").replace(/\/+$/, "");
    if (!/^https:\/\/flow\.google\.com\/project\/[^/]+$/.test(this.projectUrl)) {
      throw new Error(`无效的 Flow 项目地址: ${projectUrl}`);
    }
  }

  /** 回到项目页并等待加载完成 */
  async goToProject() {
    runLantern("goto", [this.projectUrl]);
    for (let i = 0; i < 25; i++) {
      await sleep(800);
      const ok = evalSync(
        "waitProject",
        `(() => {
          if (!document.body) return false;
          const t = document.body.innerText || '';
          return !t.includes('正在加载') && t.length > 100;
        })()`
      );
      if (ok) return;
    }
  }

  /**
   * 通过顶部 `+` → 「新建场景」创建一个新场景，返回场景编辑页 URL。
   * 这是唯一可靠的入口 —— `/scene/new` 深链是坏的。
   */
  async createScene() {
    await this.goToProject();

    // 打开「添加媒体菜单」
    const menuOpened = evalSync(
      "openAddMenu",
      `(() => {
        const b = document.querySelector('button[aria-label="添加媒体菜单"]');
        if (!b) return { ok: false, reason: 'button_not_found' };
        b.click();
        return { ok: true };
      })()`
    );
    if (!menuOpened?.ok) {
      throw new Error("未找到「添加媒体菜单」按钮（可能不在项目页）");
    }

    // 等菜单渲染出来
    let menuReady = false;
    for (let i = 0; i < 15; i++) {
      await sleep(600);
      const st = evalSync(
        "waitAddMenu",
        `(() => {
          const t = document.body.innerText || '';
          return { ready: t.includes('新建场景') || t.includes('创建角色') };
        })()`
      );
      if (st?.ready) { menuReady = true; break; }
    }
    if (!menuReady) {
      throw new Error("「添加媒体菜单」点击后未展开");
    }

    // 点「新建场景」
    const clicked = evalSync(
      "clickNewScene",
      `(() => {
        const cands = [...document.querySelectorAll('button, [role="menuitem"], a')];
        const hit = cands.find(e => (e.innerText || '').includes('新建场景'));
        if (!hit) {
          return {
            ok: false,
            candidates: cands.map(e => (e.innerText || '').trim().slice(0, 20)).filter(Boolean).slice(0, 25)
          };
        }
        hit.click();
        return { ok: true };
      })()`
    );
    if (!clicked?.ok) {
      throw new Error(`未找到「新建场景」菜单项。可见项: ${JSON.stringify(clicked?.candidates || [])}`);
    }

    // 等进入 /scene/<uuid>
    for (let i = 0; i < 25; i++) {
      await sleep(800);
      const st = evalSync(
        "waitSceneEditor",
        `(() => ({
          href: location.href,
          hasTimeline: !!document.querySelector('.clip, [class*="timeline"]'),
          title: document.querySelector('input.editable-text-input')?.value || null,
          isBroken: (document.body.innerText || '').includes('出了点问题')
        }))()`
      );
      if (st && /\/scene\/[0-9a-f-]{8,}/i.test(st.href || "")) {
        if (st.isBroken) {
          throw new Error("场景编辑器加载后仍显示「出了点问题」，页面不可用");
        }
        const m = st.href.match(/\/scene\/([0-9a-f-]{8,})/i);
        return { sceneId: m ? m[1] : null, href: st.href, title: st.title };
      }
    }
    throw new Error("新建场景超时：未能进入场景编辑页");
  }

  /** 当前场景的片段数与总时长（等待 UI 稳定后读取） */
  getSceneState() {
    return evalSync(
      "getSceneState",
      `(() => {
        const m = (document.body.innerText || '').match(/总时长[：:]\\s*([\\d:]+)/);
        return {
          clips: document.querySelectorAll('.clip').length,
          duration: m ? m[1] : null,
          href: location.href
        };
      })()`
    );
  }

  /** 反复采样直到片段数稳定，避免读到中间态（如选中片段时 .clip 短暂消失） */
  async getStableSceneState({ timeoutMs = 8000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let prev = null;
    let stable = 0;
    while (Date.now() < deadline) {
      const st = this.getSceneState();
      const key = `${st?.clips}|${st?.duration}`;
      if (prev === key && st.clips > 0) {
        stable++;
        if (stable >= 2) return st;
      } else {
        stable = 0;
      }
      prev = key;
      await sleep(800);
    }
    return this.getSceneState();
  }

  /**
   * 往场景追加一个片段。会打开素材选择器、选中素材、点「添加媒体」确认。
   *
   * @param {string} keyword 素材标题关键词
   */
  async addClipByKeyword(keyword) {
    const before = await this.getStableSceneState({ timeoutMs: 5000 });

    // 1) 打开「添加片段」：触发时间轴 + 按钮并点击二级菜单「添加片段」
    const opened = await this._clickAddClip();
    if (!opened) {
      throw new Error("未找到「添加片段」入口");
    }

    // 2) 等素材选择器展开（在 .flow-media-picker-dialog-panel 或 .cdk-overlay-pane 内）
    let paneReady = false;
    for (let i = 0; i < 20; i++) {
      await sleep(700);
      const st = evalSync(
        "waitPicker",
        `(() => {
          const p = document.querySelector('.flow-media-picker-dialog-panel')
            || document.querySelector('.cdk-overlay-pane:has(button.asset-item)')
            || document.querySelector('.cdk-overlay-pane');
          if (!p) return { open: false };
          const items = [...p.querySelectorAll('button.asset-item, .asset-item')].map(b => (b.innerText || '').trim().slice(0, 60));
          return { open: items.length > 0, items };
        })()`
      );
      if (st?.open) {
        paneReady = st.items || [];
        break;
      }
    }
    if (!paneReady) {
      throw new Error("素材选择器未打开（场景里可能还没有可用视频素材）");
    }

    // 3) 选中素材行（原生 click）
    const kw = String(keyword || "").toLowerCase();
    const selected = evalSync(
      "selectAsset",
      `(() => {
        const p = document.querySelector('.flow-media-picker-dialog-panel')
          || document.querySelector('.cdk-overlay-pane:has(button.asset-item)')
          || document.querySelector('.cdk-overlay-pane');
        if (!p) return { ok: false, reason: 'no_pane' };
        const items = [...p.querySelectorAll('button.asset-item, .asset-item')];
        const hit = items.find(b => (b.innerText || '').toLowerCase().includes(${JSON.stringify(kw)}));
        if (!hit) {
          return { ok: false, reason: 'no_match', available: items.map(b => (b.innerText || '').trim().slice(0, 60)) };
        }
        hit.click();
        return { ok: true, title: (hit.innerText || '').trim().slice(0, 80) };
      })()`
    );
    if (!selected?.ok) {
      throw new Error(
        `找不到标题含「${keyword}」的素材。可用: ${JSON.stringify(selected?.available || [])}`
      );
    }

    // 4) 点「添加媒体」确认（button.detail-add-to-prompt-btn）
    await sleep(900);
    const confirmed = evalSync(
      "confirmAdd",
      `(() => {
        const p = document.querySelector('.flow-media-picker-dialog-panel')
          || document.querySelector('.cdk-overlay-pane:has(button.detail-add-to-prompt-btn)')
          || document.querySelector('.cdk-overlay-pane');
        if (!p) return { alreadyClosed: true };
        const b = p.querySelector('button.detail-add-to-prompt-btn')
          || Array.from(p.querySelectorAll('button')).find(btn => (btn.innerText || '').includes('添加媒体'));
        if (!b) return { alreadyClosed: false, addBtn: false };
        b.click();
        return { alreadyClosed: false, addBtn: true };
      })()`
    );
    if (!confirmed?.alreadyClosed && !confirmed?.addBtn) {
      throw new Error("素材面板里没有「添加媒体」按钮");
    }

    // 5) 等片段数或总时长增加
    for (let i = 0; i < 20; i++) {
      await sleep(700);
      const now = this.getSceneState();
      const clipsIncreased = (now?.clips || 0) > (before?.clips || 0);
      const durationIncreased = now?.duration && now.duration !== before?.duration && now.duration !== '00:00:00';
      if (clipsIncreased || durationIncreased) {
        return { title: selected.title, before, after: now };
      }
    }
    throw new Error(`素材「${selected.title}」已选中但片段未成功保存至时间线`);
  }

  /**
   * 点击「添加片段」：
   * 1. 选中末尾片段激活轨道操作区；
   * 2. 点击时间轴上的「添加片段」按钮（button.add-clip-button）；
   * 3. 关键：点击弹出的悬浮菜单项「添加片段」（.add-clip-option）。
   */
  async _clickAddClip() {
    // 方案 0：若素材选择器已展开，直接返回
    const alreadyOpen = evalSync(
      "checkPickerOpen",
      `(() => {
        const p = document.querySelector(".flow-media-picker-dialog-panel, .cdk-overlay-pane");
        return !!p && !!p.querySelector("button.asset-item, button.detail-add-to-prompt-btn");
      })()`
    );
    if (alreadyOpen) return true;

    // 方案 1：选中最后一个 clip
    evalSync(
      "selectLastClip",
      `(() => {
        const clips = document.querySelectorAll(".clip");
        if (clips.length) {
          clips[clips.length - 1].click();
          return { ok: true, count: clips.length };
        }
        return { ok: false };
      })()`
    );
    await sleep(800);

    // 方案 2：点击时间轴上的「添加片段」按钮
    const clickAddBtn = evalSync(
      "clickAddBtn",
      `(() => {
        const btn = document.querySelector("button.add-clip-button")
          || document.querySelector("button[aria-label=\"添加片段\"]")
          || document.querySelector(".add-clip-button-container button");
        if (!btn) return { ok: false };
        btn.click();
        return { ok: true };
      })()`
    );

    await sleep(700);

    // 方案 3：关键！点击弹出的二级菜单中的「添加片段」（.add-clip-option）
    const clickMenuItem = evalSync(
      "clickAddClipOption",
      `(() => {
        // A. 专用 class 匹配
        const opt = document.querySelector(".add-clip-option button")
          || document.querySelector(".add-clip-option")
          || document.querySelector("flow-menu-item.add-clip-option");
        if (opt) {
          opt.click();
          return { ok: true, via: "add-clip-option" };
        }

        // B. 文本匹配弹出菜单项
        const cands = [...document.querySelectorAll(".cdk-overlay-pane button, .cdk-overlay-pane [role=\"menuitem\"], .cdk-overlay-pane flow-menu-item")];
        const hit = cands.find(e => (e.innerText || "").includes("添加片段"));
        if (hit) {
          hit.click();
          return { ok: true, via: "menuitem_text" };
        }

        return { ok: false };
      })()`
    );

    return !!clickMenuItem?.ok || !!clickAddBtn?.ok;
  }

  /**
   * 保存并完成场景编辑（点击顶栏「完成」，触发 Flow 服务端持久化）
   * 必须在离开场景编辑页前调用，否则未保存的时间线草稿将被丢弃。
   */
  async saveScene() {
    const clicked = evalSync(
      "clickDone",
      `(() => {
        const btn = document.querySelector("button[aria-label=\"完成场景编辑\"]")
          || Array.from(document.querySelectorAll("button")).find(b => (b.innerText || "").trim() === "完成");
        if (!btn) return { ok: false, reason: "btn_not_found" };
        btn.click();
        return { ok: true };
      })()`
    );
    await sleep(2500);
    return clicked;
  }

  /**
   * 为当前场景片段挂载角色库资产（<flow-ingredient-chip>）
   * @param {string} characterName 角色名称
   */
  async attachCharacter(characterName) {
    // 1. 打开「在提示框中添加素材」菜单
    const opened = evalSync(
      "openIngredientMenu",
      `(() => {
        const b = document.querySelector("button.add-menu-trigger")
          || document.querySelector("button[aria-label=\"在提示框中添加素材\"]");
        if (!b) return { ok: false, reason: "add_trigger_not_found" };
        b.click();
        return { ok: true };
      })()`
    );
    if (!opened?.ok) throw new Error("未找到「在提示框中添加素材」按钮");

    await sleep(1000);

    // 2. 在展开项中匹配角色名称并点击
    const name = String(characterName || "").trim().toLowerCase();
    const selected = evalSync(
      "selectCharacterItem",
      `(() => {
        const items = Array.from(document.querySelectorAll(".cdk-overlay-pane *")).filter(e => {
          return e.children.length === 0 && (e.innerText || "").trim().toLowerCase().includes(${JSON.stringify(name)});
        });
        if (!items.length) {
          const all = Array.from(document.querySelectorAll(".cdk-overlay-pane button.asset-item")).map(e => (e.innerText || "").trim().slice(0, 40));
          return { ok: false, reason: "not_found", available: all };
        }
        let target = items[0];
        for (let i = 0; i < 5 && target; i++) {
          if (target.tagName === "BUTTON" || target.getAttribute("role") === "menuitem" || target.classList.contains("asset-item")) break;
          target = target.parentElement;
        }
        target.click();
        return { ok: true, matchedText: (target.innerText || "").trim() };
      })()`
    );
    if (!selected?.ok) {
      throw new Error(`未在素材库菜单中找到角色「${characterName}」。可用项: ${JSON.stringify(selected?.available || [])}`);
    }

    await sleep(1000);

    // 3. 断言 <flow-ingredient-chip> 已成功装载
    const verified = evalSync(
      "verifyIngredientChip",
      `(() => {
        const chip = document.querySelector("flow-ingredient-chip");
        return { ok: !!chip, chipText: (chip?.innerText || "").trim() };
      })()`
    );
    if (!verified?.ok) {
      throw new Error(`角色「${characterName}」点击后未见原料胶囊标签生成`);
    }

    return verified;
  }

  /** 导出当前场景（点「下载场景」并等待完成） */
  async exportScene({ timeoutSec = 180 } = {}) {
    const clicked = evalSync(
      "clickExport",
      `(() => {
        const b = document.querySelector('button[aria-label="下载场景"]');
        if (!b || b.disabled) return { ok: false, disabled: b ? b.disabled : null };
        b.click();
        return { ok: true };
      })()`
    );
    if (!clicked?.ok) {
      throw new Error(`无法点击「下载场景」: ${JSON.stringify(clicked)}`);
    }

    const deadline = Date.now() + timeoutSec * 1000;
    let sawProgress = false;

    while (Date.now() < deadline) {
      await sleep(2500);
      const st = evalSync(
        "watchExport",
        `(() => {
          const panes = [...document.querySelectorAll('.cdk-overlay-pane')];
          const text = panes.map(p => p.innerText || '').join(' | ');
          const done = [...document.querySelectorAll('*')]
            .some(e => e.children.length === 0 && /场景已下载/.test(e.innerText || ''));
          return { text: text.slice(0, 200), done };
        })()`
      );
      if (st?.text?.includes('正在导出')) sawProgress = true;
      if (st?.done) return { ok: true, sawProgress };
      // 弹层消失也算结束
      if (sawProgress && !st?.text) return { ok: true, sawProgress };
    }
    return { ok: false, sawProgress, reason: 'timeout' };
  }

  /** 列出项目里的场景卡片 */
  async listScenes() {
    await this.goToProject();
    // 切到场景视图
    evalSync(
      "switchToSceneView",
      `(() => {
        const spans = [...document.querySelectorAll('.mdc-list-item__content')];
        const t = spans.find(s => (s.innerText || '').trim() === '场景');
        if (!t) return { ok: false };
        let el = t;
        for (let i = 0; i < 8 && el; i++) {
          if (el.tagName === 'BUTTON' || el.tagName === 'MAT-MDC-LIST-ITEM') break;
          el = el.parentElement;
        }
        (el || t).click();
        return { ok: true };
      })()`
    );
    await sleep(3000);

    return evalSync(
      "listScenes",
      `(() => {
        const out = [];
        const seen = new Set();
        for (const e of document.querySelectorAll('*')) {
          if (e.children.length !== 0) continue;
          const t = (e.innerText || '').trim();
          if (!/Scene/i.test(t)) continue;
          let card = e;
          for (let i = 0; i < 12 && card; i++) {
            if ((card.className || '').toString() === 'tile-container') break;
            card = card.parentElement;
          }
          if (!card || seen.has(card)) continue;
          seen.add(card);
          const r = card.getBoundingClientRect();
          out.push({
            title: t,
            clipCount: (() => {
              const m = (card.innerText || '').match(/\\b(\\d+)\\b(?=\\s*$)/);
              return m ? parseInt(m[1], 10) : null;
            })(),
            rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
          });
        }
        return out;
      })()`
    ) || [];
  }
}
