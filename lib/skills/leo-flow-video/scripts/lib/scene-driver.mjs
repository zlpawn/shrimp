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
        const m = (document.body.innerText || '').match(/总时长[：:]\\s*(\\d+:\\d+:\\d+)/);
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

    // 1) 打开「添加片段」：优先右侧弹出菜单里的项，其次按钮 aria-label
    const opened = await this._clickAddClip();
    if (!opened) {
      throw new Error("未找到「添加片段」入口");
    }

    // 2) 等素材选择器
    let paneReady = false;
    for (let i = 0; i < 20; i++) {
      await sleep(700);
      const st = evalSync(
        "waitPicker",
        `(() => {
          const p = document.querySelector('.flow-media-picker-dialog-panel');
          if (!p) return { open: false };
          return { open: true, items: [...p.querySelectorAll('button.asset-item')].map(b => (b.innerText || '').trim().slice(0, 60)) };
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
        const p = document.querySelector('.flow-media-picker-dialog-panel');
        if (!p) return { ok: false, reason: 'no_pane' };
        const items = [...p.querySelectorAll('button.asset-item')];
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

    // 4) 点「添加媒体」确认
    await sleep(900);
    const confirmed = evalSync(
      "confirmAdd",
      `(() => {
        const p = document.querySelector('.flow-media-picker-dialog-panel');
        if (!p) return { alreadyClosed: true };
        const b = p.querySelector('button.detail-add-to-prompt-btn');
        if (!b) return { alreadyClosed: false, addBtn: false };
        b.click();
        return { alreadyClosed: false, addBtn: true };
      })()`
    );
    if (!confirmed?.alreadyClosed && !confirmed?.addBtn) {
      throw new Error("素材面板里没有「添加媒体」按钮");
    }

    // 5) 等片段数增加
    for (let i = 0; i < 20; i++) {
      await sleep(700);
      const now = this.getSceneState();
      if ((now?.clips || 0) > (before?.clips || 0)) {
        return { title: selected.title, before, after: now };
      }
    }
    throw new Error(`素材「${selected.title}」已选中但片段数没有增加`);
  }

  /** 点击「添加片段」：先选中已有片段（否则按钮不出现），再找入口 */
  async _clickAddClip() {
    // 关键：已有片段时必须先点选它，下方才会出现「添加片段」入口
    evalSync(
      "selectFirstClip",
      `(() => {
        const clip = document.querySelector('.clip');
        if (clip) { clip.click(); return { ok: true }; }
        return { ok: false };
      })()`
    );
    await sleep(1200);

    // 方案 A：右侧弹出菜单里的「添加片段」文字
    const viaMenu = evalSync(
      "clickAddClipMenu",
      `(() => {
        const cands = [...document.querySelectorAll('*')].filter(e => {
          if (e.children.length > 2) return false;
          if ((e.innerText || '').trim() !== '添加片段') return false;
          return e.getBoundingClientRect().width > 0;
        });
        if (!cands.length) return { ok: false };
        let el = cands[cands.length - 1];
        for (let i = 0; i < 5 && el; i++) {
          if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'menuitem') break;
          el = el.parentElement;
        }
        (el || cands[0]).click();
        return { ok: true };
      })()`
    );
    if (viaMenu?.ok) return true;

    // 方案 B：aria-label 按钮（原生 click）
    const viaBtn = evalSync(
      "clickAddClipBtn",
      `(() => {
        const b = document.querySelector('button[aria-label="添加片段"]');
        if (!b) return { ok: false };
        b.click();
        return { ok: true };
      })()`
    );
    return !!viaBtn?.ok;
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
