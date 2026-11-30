/**
 * Google Flow 角色库（Character）驱动
 *
 * 背景：`/project/<id>/character/new` 页自带的生成链路服务端不可用
 * （生成 RPC 恒返回空 payload），因此本模块**不驱动该页的生成按钮**，
 * 改为走已验证可用的两步：
 *
 *   1. 由 `--mode image` 在项目素材库里产出定妆图（Nano Banana 2.1，0 点数）
 *   2. 进入 `/character` 创建页 → 「从项目中添加」→ 选图 → 填名称/人设 → 「完成」入库
 *
 * 所有点击必须走 CDP（`--cdp`），flow.google.com 的 Angular 表单会校验
 * `event.isTrusted`，合成事件被静默丢弃且不报错。
 */

import { runLantern, runEval, sleep } from "./flow-driver.mjs";

/** 页面评价辅助：把同步 IIFE 作为临时文件交给 CDP 求值 */
function evalSync(name, code) {
  const res = runEval(code);
  if (!res.ok) {
    throw new Error(`[${name}] 页面求值失败: ${JSON.stringify(res.error)}`);
  }
  return res.evalResult;
}

export class CharacterDriver {
  /**
   * @param {object} opts
   * @param {string} opts.projectUrl  项目根地址，如 https://flow.google.com/project/<id>
   */
  constructor({ projectUrl }) {
    this.projectUrl = (projectUrl || "").replace(/\/+$/, "");
    if (!/^https:\/\/flow\.google\.com\/project\/[^/]+$/.test(this.projectUrl)) {
      throw new Error(`无效的 Flow 项目地址: ${projectUrl}`);
    }
  }

  get characterUrl() {
    return `${this.projectUrl}/character`;
  }

  /** 打开角色创建页（侧栏点「角色」不改变 URL，必须走深链） */
  async openCharacterPage() {
    // 先回项目根页，确保标签页上下文正确（避免上一次停在 /character 或编辑页时
    // 求值读到旧文档），再进入角色页。
    runLantern("goto", [this.projectUrl]);
    await sleep(2500);

    const res = runLantern("goto", [this.characterUrl]);
    if (!res.ok) {
      throw new Error(`打开角色页失败: ${JSON.stringify(res.error)}`);
    }
    // 等待「从项目中添加」按钮就绪，而不是盲等固定时长
    for (let i = 0; i < 25; i++) {
      await sleep(700);
      const state = evalSync(
        "waitCharacterPage",
        `(() => {
          const btns = [...document.querySelectorAll('button.create-character-footer-mode-button')];
          const hasPicker = btns.some(b => (b.innerText || '').includes('从项目中添加'));
          return { ready: btns.length >= 2 && hasPicker, href: location.href };
        })()`
      );
      if (state?.ready) return state.href;
    }
    throw new Error("角色创建页加载超时（未找到「上传 / 从项目中添加」按钮）");
  }

  /**
   * 打开「从项目中添加」媒体选择器。
   *
   * ⚠️ 与生成按钮相反：这个按钮**必须用原生 `el.click()`**（合成事件），
   * CDP 真实点击反而不会触发（实测 CDP 点击后零 overlay，JS click 立即打开）。
   * 弹窗挂在 `.cdk-overlay-pane` 下，选择器类是 `.flow-media-picker-dialog-panel`。
   */
  async openMediaPicker() {
    for (let attempt = 0; attempt < 6; attempt++) {
      const click = evalSync(
        "clickAddFromProject",
        `(() => {
          const btn = [...document.querySelectorAll('button.create-character-footer-mode-button')]
            .find(b => (b.innerText || '').includes('从项目中添加'));
          if (!btn) return { clicked: false, reason: 'button_not_found' };
          btn.click();
          return { clicked: true };
        })()`
      );
      if (!click?.clicked) {
        throw new Error(`未找到「从项目中添加」按钮: ${JSON.stringify(click)}`);
      }

      for (let i = 0; i < 4; i++) {
        await sleep(700);
        const state = evalSync(
          "waitMediaPicker",
          `(() => {
            const pane = document.querySelector('.flow-media-picker-dialog-panel');
            if (!pane) return { ready: false };
            const items = [...pane.querySelectorAll('button.asset-item')];
            return { ready: items.length > 0, itemCount: items.length };
          })()`
        );
        if (state?.ready) return state.itemCount;
      }
    }
    throw new Error("媒体选择器未打开，或项目素材库中没有图片素材");
  }

  /**
   * 在媒体选择器里按标题关键词选中素材，再点「添加媒体」确认。
   *
   * 实测得到的两条硬约束：
   * 1. **必须用原生 `el.click()`**：CDP 信任点击在这个按钮上不触发 Angular
   *    （与「开始生成」相反）；
   * 2. 点素材行只改变选中态，**必须再点一次 `.detail-add-to-prompt-btn`**
   *    才会把图片挂到角色上并关闭面板。只点行 → 面板关闭但角色仍为空。
   *
   * 素材列表按时间正序（最老在前），所以用**标题匹配**而不是下标定位。
   *
   * @param {string} keyword 标题关键词（不区分大小写）
   */
  async pickMediaByKeyword(keyword) {
    const kw = String(keyword || "").toLowerCase();

    // 第 1 步：选中素材行（原生 click）
    const picked = evalSync(
      "pickMediaRow",
      `(() => {
        const pane = document.querySelector('.flow-media-picker-dialog-panel');
        if (!pane) return { ok: false, reason: 'no_pane' };
        const items = [...pane.querySelectorAll('button.asset-item')];
        const hit = items.find(b => (b.innerText || '').toLowerCase().includes(${JSON.stringify(kw)}));
        if (!hit) {
          return {
            ok: false,
            reason: 'no_match',
            available: items.map(b => (b.innerText || '').trim().slice(0, 60))
          };
        }
        const title = (hit.innerText || '').trim().slice(0, 80);
        hit.click();
        return { ok: true, title, paneWasOpen: true };
      })()`
    );
    if (!picked?.ok) {
      throw new Error(
        `媒体选择器里找不到标题含「${keyword}」的素材。可用素材: ${JSON.stringify(picked?.available || [])}`
      );
    }

    await sleep(900);

    // 第 2 步：点「添加媒体」确认。若面板已被上一步关掉，说明是单击即添加，直接继续。
    const confirm = evalSync(
      "confirmAddMedia",
      `(() => {
        const pane = document.querySelector('.flow-media-picker-dialog-panel');
        if (!pane) return { alreadyClosed: true };
        const btn = pane.querySelector('button.detail-add-to-prompt-btn');
        if (!btn) {
          return {
            alreadyClosed: false,
            addBtn: false,
            buttons: [...pane.querySelectorAll('button')].map(b => (b.innerText || '').trim().slice(0, 30)).filter(Boolean)
          };
        }
        btn.click();
        return { alreadyClosed: false, addBtn: true };
      })()`
    );
    if (!confirm?.alreadyClosed && !confirm?.addBtn) {
      throw new Error(`素材面板里没有「添加媒体」按钮: ${JSON.stringify(confirm?.buttons || [])}`);
    }

    // 第 3 步：等待图片真正挂到角色上（出现角色编辑视图的名称输入框）
    for (let i = 0; i < 15; i++) {
      await sleep(700);
      const state = evalSync(
        "verifyMediaAttached",
        `(() => {
          const pane = document.querySelector('.flow-media-picker-dialog-panel');
          const nameInput = !!document.querySelector('input.name-input');
          return { paneClosed: !pane, nameInput };
        })()`
      );
      if (state?.paneClosed && state?.nameInput) return picked.title;
    }

    // 兜底：名称框用更宽松的选择器再找一次
    const loose = evalSync(
      "verifyMediaAttachedLoose",
      `(() => {
        const el = document.querySelector('input.editable-text-input, input.name-input, input[placeholder="角色名称"]');
        return { found: !!el, href: location.href };
      })()`
    );
    if (loose?.found) return picked.title;

    throw new Error(
      `素材「${picked.title}」已选中但未成功挂到角色上（页面: ${loose?.href || "unknown"}，未找到角色名称输入框）`
    );
  }

  /** 填写角色名称与人设（必须用原生 setter + CDP 输入，直接赋值不触发变更检测） */
  /**
   * 填写角色名称与人设。
   *
   * ⚠️ 两个坑：
   * 1. 页面上有两个 input，必须用 `input.name-input[placeholder="角色名称"]` 精确定位；
   * 2. `leo-lantern fill --sel` 传带引号属性选择器时，引号会被 shell 转义吃掉，
   *    导致选错元素或静默失败。所以这里统一走 eval + 原生 setter，
   *    再派发 input/change/blur 三件套触发 Angular 变更检测。
   */
  async fillCharacterProfile({ name, personality }) {
    if (name) {
      const r = evalSync(
        "fillName",
        `(() => {
          const el = document.querySelector('input.name-input[placeholder="角色名称"]');
          if (!el) return { ok: false, reason: 'not_found' };
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          el.focus();
          setter.call(el, ${JSON.stringify(name)});
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.blur();
          return { ok: true, value: el.value };
        })()`
      );
      if (!r?.ok || r.value !== name) {
        throw new Error(`角色名称写入失败: ${JSON.stringify(r)}`);
      }
    }
    if (personality) {
      const r = evalSync(
        "fillPersonality",
        `(() => {
          const el = document.querySelector('textarea.personality-textarea');
          if (!el) return { ok: false, reason: 'not_found' };
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
          el.focus();
          setter.call(el, ${JSON.stringify(personality)});
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.blur();
          return { ok: true, value: el.value };
        })()`
      );
      if (!r?.ok || r.value !== personality) {
        throw new Error(`角色人设写入失败: ${JSON.stringify(r)}`);
      }
    }
  }

  /**
   * 点「完成」落库。
   *
   * 实测：在「新角色」页点「完成」会先给角色建一个临时 ID 并跳到
   * `/character/<uuid>` 编辑页（此时名字已写入）。所以判定成功的标准是
   * **离开创建页**（不再有 name-input），而不是侧栏立刻出现该名字。
   */
  async saveCharacter({ name }) {
    // 用精确选择器定位「完成」：--text=完成 会模糊匹配到其他元素
    const click = evalSync(
      "clickDone",
      `(() => {
        const btn = [...document.querySelectorAll('button')]
          .find(b => (b.innerText || '').trim() === '完成' && !b.disabled);
        if (!btn) return { clicked: false };
        btn.click();
        return { clicked: true };
      })()`
    );
    if (!click?.clicked) {
      // 左上角「返回」旁的完成按钮可能需要 CDP
      const cdp = runLantern("click", ["--sel=button.mat-tonal-button", "--cdp"]);
      if (!cdp.ok) {
        throw new Error(`点击「完成」失败: ${JSON.stringify(cdp.error)}`);
      }
    }

    for (let i = 0; i < 25; i++) {
      await sleep(800);
      const state = evalSync(
        "verifyCharacterSaved",
        `(() => {
          const href = location.href;
          const nameInput = !!document.querySelector('input.name-input[placeholder="角色名称"]');
          const names = [...document.querySelectorAll('.character-tile-name')]
            .map(e => (e.innerText || '').trim());
          return { href, nameInput, names };
        })()`
      );
      if (!state?.nameInput) {
        const matched = (state?.names || []).includes(name);
        return {
          saved: true,
          href: state?.href || "",
          namedCorrectly: matched,
          foundNames: state?.names || []
        };
      }
    }
    throw new Error("角色保存超时：页面仍停留在创建页");
  }

  /** 回到项目根，读出侧栏角色列表中是否存在该名称 */
  async verifyInCharacterList({ name }) {
    runLantern("goto", [this.projectUrl]);
    for (let i = 0; i < 20; i++) {
      await sleep(800);
      let state = null;
      try {
        state = evalSync(
          "verifyCharacterList",
          `(() => {
            if (!document.body) return { loading: true, found: false };
            const text = document.body.innerText || '';
            return { loading: text.includes('正在加载') || text.length < 50, found: text.includes(${JSON.stringify(name || "")}) };
          })()`
        );
      } catch {
        // 导航过程中文档可能处于半加载状态，忽略本轮继续等
        continue;
      }
      if (state && !state.loading && state.found) {
        return { found: true };
      }
    }
    return { found: false };
  }
}
