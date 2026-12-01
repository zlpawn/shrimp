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

  /**
   * 打开已有场景并等待时间线或编辑控件就绪。
   * @param {string} sceneId 场景 UUID
   */
  async openScene(sceneId) {
    const cleanId = String(sceneId || "").trim();
    if (!cleanId) throw new Error("sceneId 不能为空");
    const targetUrl = `${this.projectUrl}/scene/${cleanId}`;
    runLantern("goto", [targetUrl]);
    for (let i = 0; i < 25; i++) {
      await sleep(800);
      const st = evalSync(
        "waitOpenScene",
        `(() => ({
          href: location.href,
          ready: !!(document.querySelector('.clip') || document.querySelector('button.add-clip-button'))
            && !(document.body.innerText || '').includes('正在加载'),
          title: document.querySelector('input.editable-text-input')?.value || null,
          isBroken: (document.body.innerText || '').includes('出了点问题')
        }))()`
      );
      if (st?.isBroken) {
        throw new Error(`场景 ${cleanId} 加载失败（显示「出了点问题」）`);
      }
      if (st?.ready && (st.href || "").includes(cleanId)) {
        return { sceneId: cleanId, href: st.href, title: st.title };
      }
    }
    throw new Error(`打开场景 ${cleanId} 超时`);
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
    // 1. 等待上一个弹层/动画完全退出并稳定
    await sleep(1500);

    // 2. 选中最后一个 clip 激活其轨道控件
    evalSync(
      "selectLastClip",
      `(() => {
        const clips = document.querySelectorAll('.clip');
        if (clips.length) {
          clips[clips.length - 1].click();
          return { ok: true, count: clips.length };
        }
        return { ok: false };
      })()`
    );
    await sleep(1000);

    // 3. 点击时间轴上的「添加片段」按钮
    const clickAddBtn = evalSync(
      "clickAddBtn",
      `(() => {
        const btn = document.querySelector('button.add-clip-button')
          || document.querySelector('button[aria-label="添加片段"]')
          || document.querySelector('.add-clip-button-container button');
        if (!btn) return { ok: false };
        btn.click();
        return { ok: true };
      })()`
    );

    await sleep(800);

    // 4. 关键：点击弹出的二级菜单中的「添加片段」（.add-clip-option）
    const clickMenuItem = evalSync(
      "clickAddClipOption",
      `(() => {
        // A. 专用 class 匹配
        const opt = document.querySelector('.add-clip-option button')
          || document.querySelector('.add-clip-option')
          || document.querySelector('flow-menu-item.add-clip-option');
        if (opt) {
          opt.click();
          return { ok: true, via: 'add-clip-option' };
        }

        // B. 文本匹配弹出菜单项
        const cands = [...document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane flow-menu-item')];
        const hit = cands.find(e => (e.innerText || '').includes('添加片段'));
        if (hit) {
          hit.click();
          return { ok: true, via: 'menuitem_text' };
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
        const btn = document.querySelector('button[aria-label="完成场景编辑"]')
          || Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').trim() === '完成');
        if (!btn) return { ok: false, reason: 'btn_not_found' };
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
    const beforeCount = evalSync(
      "countChipsBefore",
      `(() => document.querySelectorAll('flow-ingredient-chip').length)()`
    ) || 0;

    // 1. 打开「在提示框中添加素材」菜单
    const opened = evalSync(
      "openIngredientMenu",
      `(() => {
        const b = document.querySelector('button.add-menu-trigger')
          || document.querySelector('button[aria-label="在提示框中添加素材"]');
        if (!b) return { ok: false, reason: 'add_trigger_not_found' };
        b.click();
        return { ok: true };
      })()`
    );
    if (!opened?.ok) throw new Error("未找到「在提示框中添加素材」按钮");

    await sleep(900);

    // 2. 切到「角色」分类（确保全部项目角色都在列表里，不只限“最近”）
    evalSync(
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

    // 3. 在展开项中匹配角色名称并点击
    const name = String(characterName || "").trim().toLowerCase();
    const selected = evalSync(
      "selectCharacterItem",
      `(() => {
        const items = Array.from(document.querySelectorAll('.cdk-overlay-pane button.asset-item, .cdk-overlay-pane .asset-item'));
        const hit = items.find(b => (b.innerText || '').trim().toLowerCase().includes(${JSON.stringify(name)}));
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
    evalSync(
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
      const verified = evalSync(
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

  /**
   * 通过时间轴「+ → 延续镜头」在末尾追加一个新的空白生成片段槽位（占位符「接下来呢？」）。
   * 要求场景内至少已有 1 个片段。
   */
  async extendClip() {
    const before = await this.getStableSceneState({ timeoutMs: 4000 });
    if (!before?.clips) {
      throw new Error("当前场景为空（0 片段），无法使用「延续镜头」；请先用 --scene-clips 追加第 1 个视频片段");
    }

    // 1. 选中末尾片段
    evalSync(
      "selectLastClipForExtend",
      `(() => {
        const clips = document.querySelectorAll('.clip');
        if (clips.length) { clips[clips.length - 1].click(); return { ok: true }; }
        return { ok: false };
      })()`
    );
    await sleep(800);

    // 2. 点击时间轴「添加片段」+ 按钮
    const clickedAdd = evalSync(
      "clickAddClipForExtend",
      `(() => {
        const btn = document.querySelector('button.add-clip-button')
          || document.querySelector('button[aria-label="添加片段"]');
        if (!btn) return { ok: false };
        btn.click();
        return { ok: true };
      })()`
    );
    if (!clickedAdd?.ok) {
      throw new Error("未找到时间轴「添加片段」按钮");
    }
    await sleep(700);

    // 3. 点击二级菜单「延续镜头」（.extend-clip-option）
    const clickedExtend = evalSync(
      "clickExtendOption",
      `(() => {
        const opt = document.querySelector('.extend-clip-option button')
          || document.querySelector('.extend-clip-option')
          || Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane flow-menu-item'))
            .find(e => (e.innerText || '').includes('延续镜头'));
        if (!opt) return { ok: false };
        opt.click();
        return { ok: true };
      })()`
    );
    if (!clickedExtend?.ok) {
      throw new Error("未找到「延续镜头」菜单项");
    }

    // 4. 等待新片段槽位出现且 ProseMirror 可编辑
    for (let i = 0; i < 15; i++) {
      await sleep(600);
      const st = evalSync(
        "waitExtendedSlot",
        `(() => {
          const clips = document.querySelectorAll('.clip').length;
          const pm = document.querySelector('div.ProseMirror');
          return {
            clips,
            editable: pm?.getAttribute('contenteditable') === 'true'
          };
        })()`
      );
      if ((st?.clips || 0) > before.clips && st?.editable) {
        return { beforeClips: before.clips, afterClips: st.clips };
      }
    }
    throw new Error("点击「延续镜头」后未见新片段槽位就绪");
  }

  /**
   * 配置场景生成区参数（画幅、清晰度），不传某项则保持当前值。
   */
  async configureSceneSettings({ ratio = null, resolution = null } = {}) {
    if (!ratio && !resolution) {
      return evalSync(
        "readSceneSettings",
        `(() => ({
          settingsText: document.querySelector('button.settings-trigger-button')?.innerText?.trim() || null
        }))()`
      );
    }

    // 若已打开则先关闭
    evalSync(
      "closeExistingOverlay",
      `(() => {
        if (document.querySelectorAll('.cdk-overlay-container mat-button-toggle').length > 0) {
          document.body.click();
        }
      })()`
    );
    await sleep(300);

    const opened = evalSync(
      "openSceneSettings",
      `(() => {
        const btn = document.querySelector('button.settings-trigger-button');
        if (!btn) return { ok: false };
        btn.click();
        return { ok: true };
      })()`
    );
    if (!opened?.ok) throw new Error("未找到场景设置触发器按钮 (button.settings-trigger-button)");
    await sleep(1000);

    evalSync(
      "applySceneSettings",
      `(() => {
        const toggles = Array.from(document.querySelectorAll('.cdk-overlay-container mat-button-toggle'));
        const clickMatch = (val) => {
          if (!val) return;
          const t = toggles.find(x => (x.innerText || '').includes(val));
          const b = t?.querySelector('button');
          if (b) b.click();
        };
        clickMatch(${JSON.stringify(ratio)});
        clickMatch(${JSON.stringify(resolution)});
      })()`
    );
    await sleep(900);

    const summary = evalSync(
      "readSceneSettingsSummary",
      `(() => {
        const txt = document.querySelector('.cdk-overlay-container')?.innerText || '';
        const costMatch = txt.match(/消耗\\s*(\\d+)\\s*个点数/);
        const toggles = Array.from(document.querySelectorAll('.cdk-overlay-container mat-button-toggle')).map(t => ({
          text: (t.innerText || '').trim().replace(/\\s+/g, ' '),
          checked: t.getAttribute('aria-checked') === 'true' || t.classList.contains('mat-button-toggle-checked')
        }));
        return {
          pointsCost: costMatch ? parseInt(costMatch[1], 10) : null,
          toggles
        };
      })()`
    );

    runLantern("press", ["Escape"]);
    await sleep(300);
    return summary;
  }

  /**
   * 在场景时间线内就地生成片段（支持挂载角色库资产 + 注入提示词 + 触发生成/预览截停）。
   *
   * 规则（实测 2026-12-01）：
   * - 0 片段空场景下 `div.ProseMirror` 为只读（"选择要编辑的片段"），必须先有至少 1 个片段；
   * - 指定 `clipIndex` 时会选中对应已有片段（重绘/编辑）；
   * - 未指定 `clipIndex` 且 `extend=true` 时自动走「延续镜头」新建末尾片段槽位再生成。
   */
  async generateClip({
    prompt,
    characters = [],
    extend = true,
    clipIndex = null,
    ratio = null,
    resolution = null,
    dryRun = false,
    timeoutSec = 360
  }) {
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt) throw new Error("场景片段生成必须提供 --prompt 提示词");

    const initState = this.getSceneState();
    if (!initState?.clips) {
      throw new Error(
        "当前场景没有任何片段（0 片段时 Flow 会锁定提示词输入框为只读）。" +
        "请先用 --scene-clips 从素材库追加至少 1 个起始片段，再在场景内延续生成。"
      );
    }

    // 1. 定位目标片段槽位
    if (clipIndex !== null && clipIndex !== undefined) {
      const sel = evalSync(
        "selectClipByIndex",
        `(() => {
          const clips = document.querySelectorAll('.clip');
          const idx = ${Number(clipIndex)};
          if (idx < 0 || idx >= clips.length) {
            return { ok: false, total: clips.length };
          }
          clips[idx].click();
          return { ok: true, total: clips.length, idx };
        })()`
      );
      if (!sel?.ok) {
        throw new Error(`指定的 --clip-index ${clipIndex} 超出范围（当前共 ${sel?.total ?? 0} 个片段）`);
      }
      await sleep(900);
    } else if (extend) {
      await this.extendClip();
    } else {
      evalSync(
        "selectLastClipDefault",
        `(() => {
          const clips = document.querySelectorAll('.clip');
          if (clips.length) clips[clips.length - 1].click();
        })()`
      );
      await sleep(800);
    }

    // 2. 配置可选画幅/清晰度并读取点数消耗
    const settingsInfo = await this.configureSceneSettings({ ratio, resolution });
    const pointsCost = settingsInfo?.pointsCost ?? 60;

    // 3. 挂载角色资产
    const attachedCharacters = [];
    for (const charName of characters) {
      const cleanName = String(charName || "").trim();
      if (!cleanName) continue;
      const attached = await this.attachCharacter(cleanName);
      attachedCharacters.push(attached);
    }

    // 4. 注入分镜提示词并等待「开始生成」按钮激活
    const injectRes = evalSync(
      "injectScenePrompt",
      `(() => {
        const el = document.querySelector('div.ProseMirror');
        if (!el) return { ok: false, reason: 'no_prosemirror' };
        if (el.getAttribute('contenteditable') === 'false') {
          return { ok: false, reason: 'prosemirror_readonly' };
        }
        const txt = ${JSON.stringify(cleanPrompt)};
        el.focus();
        document.execCommand('selectAll', false, null);
        document.execCommand('delete', false, null);
        document.execCommand('insertText', false, txt);
        el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: txt }));
        el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: txt }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, textLength: (el.innerText || '').trim().length };
      })()`
    );
    if (!injectRes?.ok) {
      throw new Error(`场景提示词注入失败: ${JSON.stringify(injectRes)}`);
    }

    let genReady = false;
    for (let i = 0; i < 20; i++) {
      await sleep(200);
      const st = evalSync(
        "checkSceneGenBtn",
        `(() => {
          const b = document.querySelector('button.generate-icon-button')
            || document.querySelector('button[aria-label="开始生成"]');
          return {
            exists: !!b,
            disabled: b ? (b.disabled || b.classList.contains('mat-mdc-button-disabled')) : true
          };
        })()`
      );
      if (st?.exists && !st.disabled) {
        genReady = true;
        break;
      }
    }
    if (!genReady) {
      throw new Error("提示词已注入，但场景「开始生成」按钮仍处于禁用状态");
    }

    const beforeState = this.getSceneState();

    // 5. dry-run 模式在此安全截停
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        prompt: cleanPrompt,
        pointsCost,
        attachedCharacters,
        beforeState,
        settingsTrigger: evalSync("readSettingsTrigger", `(() => document.querySelector('button.settings-trigger-button')?.innerText?.trim() || null)()`)
      };
    }

    // 6. 走 CDP 可信点击触发生成
    const selectors = ["button.generate-icon-button", "button[aria-label='开始生成']"];
    let triggered = false;
    for (const sel of selectors) {
      const clickRes = runLantern("click", [`--sel=${sel}`, "--cdp"]);
      if (clickRes.ok) {
        triggered = true;
        break;
      }
    }
    if (!triggered) {
      throw new Error("CDP 点击场景「开始生成」按钮失败");
    }

    // 7. 轮询等待场景内片段生成结束
    const deadline = Date.now() + timeoutSec * 1000;
    let sawGenerating = false;
    while (Date.now() < deadline) {
      await sleep(3000);
      const st = evalSync(
        "pollSceneClipGeneration",
        `(() => {
          const body = document.body.innerText || '';
          const m = body.match(/总时长[：:]\\s*([\\d:]+)/);
          const hasProgress = !!document.querySelector('.clip mat-progress-bar, .clip mat-spinner, .clip .loading')
            || /正在生成|生成中|\\d{1,3}%/.test(body);
          const dlBtn = document.querySelector('button[aria-label="下载场景"]');
          return {
            clips: document.querySelectorAll('.clip').length,
            duration: m ? m[1] : null,
            hasProgress,
            dlEnabled: dlBtn ? !dlBtn.disabled : false
          };
        })()`
      );
      if (st?.hasProgress) sawGenerating = true;
      const durationChanged = st?.duration && st.duration !== beforeState?.duration && st.duration !== "00:00:00";
      if (!st?.hasProgress && (sawGenerating || durationChanged)) {
        return {
          ok: true,
          dryRun: false,
          prompt: cleanPrompt,
          pointsCost,
          attachedCharacters,
          beforeState,
          afterState: st
        };
      }
    }
    throw new Error(`场景片段生成超时（超过 ${timeoutSec} 秒）`);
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
              const txt = card.innerText || '';
              const m = txt.match(/play_circle\\s+(\\d+)/i);
              if (m) return parseInt(m[1], 10);
              if (/movie_edit/i.test(txt)) return 0;
              return null;
            })(),
            rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
          });
        }
        return out;
      })()`
    ) || [];
  }
}
