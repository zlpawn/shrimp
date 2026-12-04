/**
 * Google Flow 角色库（Character）驱动
 *
 * 路由与交互真相（2026-12-03 源码 + 实测确认）：
 * - Flow 并没有 `/character/new` 路由；`/character/:characterId` 会把 `"new"`
 *   当成角色 ID 挂载编辑页，因此该路径下查询/生成会因找不到 `"new"` 实体而返回空/错误 `[5]`。
 * - 「生成人像 / 生成全身像」是预览槽位切换 Tab（`flow-slot-chip-button`），不是生成按钮；
 *   真正的生成触发器是底栏 `button.generate-icon-button`（`aria-label="开始生成"`）。
 * - 原生角色创建页是 `/project/<id>/character`（`flow-character-page`）：
 *   1. **一步原生生成**（`createAndGenerateCharacter`）：在 `/character` 填描述 → CDP 点击
 *      「开始生成」→ 自动触发 `create_entity` + `ogiZ0b` 并跳到 `/character/<uuid>` 出图（0 点数）。
 *   2. **两步素材导入**（`--mode image` + `--character`）：先在项目素材库出定妆图（0 点数），
 *      再进 `/character` → 「从项目中添加」→ 选图 → 「完成」→ 编辑页改名落库。
 *
 * 所有生成/提交类按钮（0 点数生成强校验 `event.isTrusted`）必须走 `--cdp`，
 * 而「从项目中添加」/素材行/「移至回收站」必须走原生 `el.click()`。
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

  /**
   * 打开角色创建页并等待表单 ready（可用于「从项目中添加」或直接输入提示词生成）。
   */
  async openCharacterPage() {
    const res = runLantern("goto", [this.characterUrl]);
    if (!res.ok) {
      throw new Error(`打开角色页失败: ${JSON.stringify(res.error)}`);
    }
    // 等「从项目中添加」按钮与提示框就绪
    for (let i = 0; i < 30; i++) {
      await sleep(700);
      const state = evalSync(
        "waitCharacterPage",
        `(() => {
          const btns = [...document.querySelectorAll('button.create-character-footer-mode-button')];
          const hasPicker = btns.some(b => (b.innerText || '').includes('从项目中添加'));
          const hasPrompt = !!document.querySelector('div.ProseMirror[contenteditable="true"]');
          return { ready: btns.length >= 2 && hasPicker && hasPrompt, href: location.href };
        })()`
      );
      if (state?.ready) return state.href;
    }
    throw new Error("角色创建页加载超时（未找到「上传 / 从项目中添加」按钮或提示框）");
  }

  /**
   * 在 `/project/<id>/character` 一步原生创建角色并生成人像（0 点数）。
   *
   * 流程：打开 `/character` → 注入角色外貌描述 → 等待「开始生成」激活 → CDP 点击提交
   * （前端自动先调 `create_entity` 再发 `ogiZ0b`）→ 等待跳入 `/character/<uuid>` 且预览图加载完成
   * → 补写人设（如有）与名称（调 `renameCharacterById`）→ 回项目核对。
   */
  async createAndGenerateCharacter({ name, prompt, personality = "", timeoutSec = 180, dryRun = false }) {
    if (!prompt || !prompt.trim()) {
      throw new Error("原生生成角色人像需要提供 --prompt 描述");
    }

    await this.openCharacterPage();

    // 注入提示词并等待 Angular 启用生成按钮
    const injected = evalSync(
      "injectCharacterPrompt",
      `(() => {
        const pm = document.querySelector('div.ProseMirror[contenteditable="true"]');
        if (!pm) return { ok: false, reason: 'no_prosemirror' };
        pm.focus();
        document.execCommand('selectAll', false, null);
        document.execCommand('delete', false, null);
        document.execCommand('insertText', false, ${JSON.stringify(prompt.trim())});
        pm.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: ${JSON.stringify(prompt.trim())} }));
        pm.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: ${JSON.stringify(prompt.trim())} }));
        pm.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, text: (pm.innerText || '').trim() };
      })()`
    );
    if (!injected?.ok) {
      throw new Error(`角色描述注入失败: ${JSON.stringify(injected)}`);
    }

    let genEnabled = false;
    for (let i = 0; i < 20; i++) {
      await sleep(150);
      const st = evalSync(
        "waitCharGenBtn",
        `(() => {
          const b = document.querySelector('button.generate-icon-button')
            || document.querySelector('button[aria-label="开始生成"]');
          return {
            found: !!b,
            enabled: !!b && !b.disabled && !b.classList.contains('mat-mdc-button-disabled')
          };
        })()`
      );
      if (st?.enabled) { genEnabled = true; break; }
    }
    if (!genEnabled) {
      throw new Error("角色描述注入后「开始生成」按钮仍处于禁用状态");
    }

    if (dryRun) {
      return {
        dryRun: true,
        name: name || null,
        prompt: prompt.trim(),
        personality: personality || null,
        characterUrl: this.characterUrl
      };
    }

    // 必须走 CDP 可信点击（0 点数生成强校验 event.isTrusted）
    let clickRes = runLantern("click", ["--sel=button.generate-icon-button", "--cdp"]);
    if (!clickRes?.ok) {
      clickRes = runLantern("click", ["--sel=button[aria-label='开始生成']", "--cdp"]);
    }
    if (!clickRes?.ok) {
      throw new Error(`CDP 点击角色生成按钮失败: ${JSON.stringify(clickRes?.error)}`);
    }

    // 等待跳转到 /character/<uuid> 并完成人像渲染
    const deadline = Date.now() + timeoutSec * 1000;
    let characterId = null;
    let previewSrc = null;

    while (Date.now() < deadline) {
      await sleep(2000);
      const st = evalSync(
        "pollCharacterPortrait",
        `(() => {
          const href = location.href || '';
          const m = href.match(/\\/character\\/([0-9a-f-]{8,})/i);
          const img = document.querySelector('img.preview-image') || document.querySelector('img.slot-thumbnail');
          const loaded = !!(img && img.src && img.naturalWidth > 0);
          const hasSpinner = !!document.querySelector('mat-progress-bar, mat-spinner, flow-soupy-overlay');
          const errSnack = [...document.querySelectorAll('.mat-mdc-snack-bar-container, simple-snack-bar')]
            .map(e => (e.innerText || '').trim()).filter(Boolean);
          return {
            href,
            characterId: m ? m[1] : null,
            loaded,
            hasSpinner,
            src: loaded ? img.src : null,
            errSnack
          };
        })()`
      );
      if (st?.characterId) characterId = st.characterId;
      if (st?.errSnack?.some((t) => /失败|error|问题/i.test(t)) && !st?.loaded) {
        throw new Error(`角色人像生成失败: ${st.errSnack.join("; ")}`);
      }
      if (st?.characterId && st?.loaded && !st?.hasSpinner) {
        previewSrc = st.src;
        break;
      }
    }

    if (!characterId || !previewSrc) {
      throw new Error(`等待角色人像生成超时（>${timeoutSec}s，characterId=${characterId || "none"}）`);
    }

    // 补充填写人设与改名
    if (personality) {
      await this.fillCharacterProfile({ personality });
      await sleep(1000);
    }
    let namedCorrectly = false;
    if (name) {
      namedCorrectly = await this.renameCharacterById({ characterId, to: name });
    }

    return {
      ok: true,
      characterId,
      name: name || "未命名的角色",
      namedCorrectly,
      previewSrc,
      characterUrl: `${this.projectUrl}/character/${characterId}`
    };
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
      // ⚠️ 用 execCommand 模拟真实输入而不是原生 setter。
      // 原生 setter 只改 DOM 的 value，Angular 的 form state 仍是旧值，
      // 点「完成」时会提交旧名字，表现为"角色建出来了但叫未命名的角色"。
      const r = evalSync(
        "fillName",
        `(() => {
          const el = document.querySelector('input.name-input[placeholder="角色名称"]');
          if (!el) return { ok: false, reason: 'not_found' };
          el.focus();
          el.select();
          document.execCommand('insertText', false, ${JSON.stringify(name)});
          if (el.value !== ${JSON.stringify(name)}) {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(el, ${JSON.stringify(name)});
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          }
          el.blur();
          return { ok: el.value === ${JSON.stringify(name)}, value: el.value };
        })()`
      );
      if (!r?.ok) {
        throw new Error(`角色名称写入失败: ${JSON.stringify(r)}`);
      }
    }
    if (personality) {
      const r = evalSync(
        "fillPersonality",
        `(() => {
          const el = document.querySelector('textarea.personality-textarea');
          if (!el) return { ok: false, reason: 'not_found' };
          el.focus();
          el.select();
          document.execCommand('insertText', false, ${JSON.stringify(personality)});
          if (el.value !== ${JSON.stringify(personality)}) {
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
            setter.call(el, ${JSON.stringify(personality)});
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          }
          el.blur();
          return { ok: el.value === ${JSON.stringify(personality)}, value: el.value };
        })()`
      );
      if (!r?.ok) {
        throw new Error(`角色人设写入失败: ${JSON.stringify(r)}`);
      }
    }
  }

  /**
   * 在**当前所在的**角色编辑页改名（不做导航）。
   *
   * 必须先点「修改名称」进入编辑态，否则 Angular 的 form state 不更新，
   * 点「完成」时提交的还是旧名字。
   */
  async renameOnEditPage({ characterId, to }) {
    if (characterId) {
      runLantern("goto", [`${this.projectUrl}/character/${characterId}`]);
      await sleep(3500);
    }

    // 等编辑页就绪
    for (let i = 0; i < 15; i++) {
      const ready = evalSync(
        "waitEditPage",
        `(() => !!document.querySelector('input.name-input[placeholder="角色名称"]'))()`
      );
      if (ready) break;
      await sleep(600);
    }

    // 进入编辑态
    runLantern("click", ["--sel=button[aria-label='修改名称']", "--cdp"]);
    await sleep(1500);

    const written = evalSync(
      "renameOnEditPage",
      `(() => {
        const el = document.querySelector('input.name-input[placeholder="角色名称"]');
        if (!el) return { ok: false, reason: 'not_found' };
        el.focus();
        el.select();
        document.execCommand('insertText', false, ${JSON.stringify(to)});
        if (el.value !== ${JSON.stringify(to)}) {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, ${JSON.stringify(to)});
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        el.blur();
        return { ok: el.value === ${JSON.stringify(to)}, value: el.value };
      })()`
    );
    if (!written?.ok) return false;

    await sleep(1000);
    runLantern("click", ["--sel=button.mat-tonal-button", "--cdp"]);
    await sleep(3000);

    // 核对当前编辑页名称框
    const check = evalSync(
      "verifyRenamed",
      `(() => {
        const el = document.querySelector('input.name-input[placeholder="角色名称"]');
        return { value: el ? el.value : null, href: location.href };
      })()`
    );
    return check?.value === to;
  }

  /**
   * 按角色 ID 改名（用于「创建后补正名称」）。
   *
   * 背景：创建页的「完成」**不提交名称字段** —— 实测建出来的角色恒为
   * 「未命名的角色」。可靠路径是落到编辑页、点「修改名称」进入编辑态、
   * 再写值并点「完成」。这就是本方法的全部内容。
   *
   * @returns {Promise<boolean>} 是否改名成功
   */
  async renameCharacterById({ characterId, to }) {
    if (!characterId) return false;

    runLantern("goto", [`${this.projectUrl}/character/${characterId}`]);
    await sleep(3500);

    // 等编辑页就绪
    for (let i = 0; i < 15; i++) {
      const ready = evalSync(
        "waitEditPage",
        `(() => !!document.querySelector('input.name-input[placeholder="角色名称"]'))()`
      );
      if (ready) break;
      await sleep(600);
    }

    // 关键：必须先点「修改名称」进入编辑态，否则 Angular form state 不更新
    runLantern("click", ["--sel=button[aria-label='修改名称']", "--cdp"]);
    await sleep(1500);

    const written = evalSync(
      "renameCharacterById",
      `(() => {
        const el = document.querySelector('input.name-input[placeholder="角色名称"]');
        if (!el) return { ok: false, reason: 'not_found' };
        el.focus();
        el.select();
        document.execCommand('insertText', false, ${JSON.stringify(to)});
        if (el.value !== ${JSON.stringify(to)}) {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, ${JSON.stringify(to)});
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        el.blur();
        return { ok: el.value === ${JSON.stringify(to)}, value: el.value };
      })()`
    );
    if (!written?.ok) return false;

    await sleep(1000);
    runLantern("click", ["--sel=button.mat-tonal-button", "--cdp"]);
    await sleep(3500);

    // 回项目页核对
    await this.reloadProjectAndSettle();
    const names = [...new Set(this._readCharacterCards().map((c) => c.name))];
    return names.includes(to);
  }

  /**
   * 点「完成」落库。
   *
   * 判定成功的标准是 **URL 离开创建页**（进入 /character/<uuid> 或项目根）。
   * 不能用「name-input 消失」判断 —— 编辑页同样有 name-input，会误判。
   */
  async saveCharacter({ name }) {
    const startHref = evalSync("readHref", `location.href`);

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
          const isCreatePage = /\\/character\\/?$/.test(href);
          const nameValue = document.querySelector('input.name-input[placeholder="角色名称"]')?.value || null;
          const names = [...document.querySelectorAll('.character-tile-name')]
            .map(e => (e.innerText || '').trim());
          return { href, isCreatePage, nameValue, names };
        })()`
      );
      // 已离开创建页即视为提交完成
      if (state && !state.isCreatePage && state.href !== startHref) {
        let characterId = (state.href || "").match(/\/character\/([0-9a-f-]{8,})/i)?.[1] || null;

        // 创建页的「完成」会跳回项目根页（不是编辑页），此时要从卡片里找新建的角色。
        // 新建的角色名恒为「未命名的角色」，取第一个匹配的卡片。
        if (!characterId) {
          await sleep(1500);
          const created = evalSync(
            "findNewCharacterId",
            `(() => {
              const hits = [...document.querySelectorAll('.character-tile-name')]
                .filter(e => (e.innerText || '').trim() === '未命名的角色');
              if (!hits.length) return { ok: false };
              let card = hits[0];
              for (let i = 0; i < 10 && card; i++) {
                if ((card.className || '').toString().includes('character-tile-container')) break;
                card = card.parentElement;
              }
              if (!card) return { ok: false, reason: 'no_container' };
              card.click();
              return { ok: true };
            })()`
          );
          if (created?.ok) {
            for (let i = 0; i < 15; i++) {
              await sleep(700);
              const here = evalSync(
                "readEditHref",
                `(() => location.href)()`
              );
              const m = (here || "").match(/\/character\/([0-9a-f-]{8,})/i);
              if (m) { characterId = m[1]; break; }
            }
          }
        }

        return {
          saved: true,
          href: state.href || "",
          characterId,
          namedCorrectly: false, // 名称由调用方用 renameCharacterById 补
          foundNames: state.names || [],
          nameValue: state.nameValue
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

  // ---------------------------------------------------------------------------
  // 角色库管理：列举 / 重命名 / 删除
  // ---------------------------------------------------------------------------

  /**
   * 打开项目页并切到「角色」视图，返回当前角色卡片列表。
   * 侧栏切「角色」不改变 URL，必须点侧栏项；本项目根路由已含卡片网格。
   */
  async listCharacters() {
    // 角色卡片在项目根页的媒体网格里。先导航到项目根（attachProject 不导航），
    // 再等卡片渲染出来。
    runLantern("goto", [this.projectUrl]);
    await sleep(3000);

    // 等待卡片出现；首次进入可能是「所有媒体」视图，需要切到「角色」
    for (let attempt = 0; attempt < 25; attempt++) {
      const cards = this._readCharacterCards();
      if (cards.length > 0) return cards;
      if (attempt === 3) {
        // 尝试切到角色视图
        evalSync(
          "switchToCharacterView",
          `(() => {
            const item = [...document.querySelectorAll('mat-mdc-list-item, [role="tab"], button')]
              .find(e => (e.innerText || '').trim() === '角色');
            if (item) item.click();
            return { clicked: !!item };
          })()`
        );
      }
      await sleep(800);
    }
    return [];
  }

  /** 读取当前页面上的角色卡片（同步，不导航） */
  _readCharacterCards() {
    try {
      return evalSync(
        "readCharacterCards",
        `(() => {
          if (!document.body) return [];
          const seen = new Set();
          const out = [];
          for (const el of document.querySelectorAll('.character-tile-name')) {
            let card = el;
            for (let i = 0; i < 10 && card; i++) {
              if ((card.className || '').toString().includes('character-tile-container')) break;
              card = card.parentElement;
            }
            if (!card || seen.has(card)) continue;
            seen.add(card);
            const r = card.getBoundingClientRect();
            out.push({
              name: (el.innerText || '').trim(),
              rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
            });
          }
          return out;
        })()`
      ) || [];
    } catch {
      return [];
    }
  }

  /** 点击指定名称的角色卡片，进入其编辑页。返回编辑页 URL（含角色 ID） */
  async openCharacterByName(name) {
    const clicked = evalSync(
      "openCharacterByName",
      `(() => {
        const hits = [...document.querySelectorAll('.character-tile-name')]
          .filter(e => (e.innerText || '').trim() === ${JSON.stringify(name)});
        if (!hits.length) {
          return {
            ok: false,
            reason: 'no_match',
            available: [...new Set([...document.querySelectorAll('.character-tile-name')]
              .map(e => (e.innerText || '').trim()))]
          };
        }
        let card = hits[0];
        for (let i = 0; i < 10 && card; i++) {
          if ((card.className || '').toString().includes('character-tile-container')) break;
          card = card.parentElement;
        }
        if (!card) return { ok: false, reason: 'no_container' };
        card.click();
        return { ok: true };
      })()`
    );
    if (!clicked?.ok) {
      throw new Error(
        `找不到角色「${name}」。现有角色: ${JSON.stringify(clicked?.available || [])}`
      );
    }

    for (let i = 0; i < 20; i++) {
      await sleep(700);
      const st = evalSync(
        "waitCharacterEditPage",
        `(() => ({
          href: location.href,
          hasNameInput: !!document.querySelector('input.name-input[placeholder="角色名称"]')
        }))()`
      );
      if (st?.hasNameInput && /\/character\/[0-9a-f-]{8,}/i.test(st.href || "")) {
        const m = st.href.match(/\/character\/([0-9a-f-]{8,})/i);
        return { characterId: m ? m[1] : null, href: st.href };
      }
    }
    throw new Error(`打开角色「${name}」编辑页超时`);
  }

  /**
   * 在编辑页把角色改名为 newName，点「完成」保存。
   *
   * ⚠️ 关键：**必须先点「修改名称」按钮**进入编辑态。
   * 否则虽然 DOM 里的 input.value 改成功、点「完成」也发出了 RPC（mrlkwd 返回 200），
   * 但 Angular 的 form state 仍是旧值，服务端收到的就是旧名字 —— 表现为「静默不生效」。
   */
  async renameCharacter({ from, to }) {
    const opened = await this.openCharacterByName(from);

    // 进入编辑态（缺这一步改名不会生效）
    runLantern("click", ["--sel=button[aria-label='修改名称']", "--cdp"]);
    await sleep(1500);

    const inputState = evalSync(
      "checkNameInputEditable",
      `(() => {
        const el = document.querySelector('input.name-input[placeholder="角色名称"]');
        if (!el) return { exists: false };
        return { exists: true, readOnly: el.readOnly, value: el.value };
      })()`
    );
    if (!inputState?.exists) {
      throw new Error("改名失败：编辑页找不到角色名称输入框");
    }

    // execCommand 比原生 setter 更接近真实输入，能触发完整 Angular 变更检测
    const written = evalSync(
      "renameCharacter",
      `(() => {
        const el = document.querySelector('input.name-input[placeholder="角色名称"]');
        if (!el) return { ok: false, reason: 'not_found' };
        el.focus();
        el.select();
        document.execCommand('insertText', false, ${JSON.stringify(to)});
        if (el.value !== ${JSON.stringify(to)}) {
          // execCommand 不可用时退回原生 setter
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, ${JSON.stringify(to)});
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return { ok: el.value === ${JSON.stringify(to)}, value: el.value };
      })()`
    );
    if (!written?.ok) {
      throw new Error(`写入新名称失败: ${JSON.stringify(written)}`);
    }

    // 失焦，让 Angular 提交 form 值
    evalSync("blurNameInput", `(() => {
      document.querySelector('input.name-input[placeholder="角色名称"]')?.blur();
      return true;
    })()`);
    await sleep(1200);

    runLantern("click", ["--sel=button.mat-tonal-button", "--cdp"]);
    await sleep(3000);

    // 回到项目页并等列表稳定后核对
    await this.reloadProjectAndSettle();
    const names = [...new Set(this._readCharacterCards().map((c) => c.name))];
    return { renamed: names.includes(to), characterId: opened.characterId, names };
  }

  /**
   * 回到项目页并等待角色列表稳定（连续两次读取结果一致）。
   * 删除后列表会重排，固定 sleep 容易读到过渡状态或旧缓存。
   */
  async reloadProjectAndSettle({ timeoutMs = 20000 } = {}) {
    runLantern("goto", [this.projectUrl]);
    await sleep(2500);

    const deadline = Date.now() + timeoutMs;
    let prevKey = null;
    let stable = 0;

    while (Date.now() < deadline) {
      const cards = this._readCharacterCards();
      // 用「名称序列」作为签名，tile 数量或顺序变化都算不稳定
      const key = cards.map((c) => c.name).join("|");
      if (key && key === prevKey) {
        stable++;
        if (stable >= 2) return cards;
      } else {
        stable = 0;
      }
      prevKey = key;
      await sleep(700);
    }
    return this._readCharacterCards();
  }

  /**
   * 删除指定名称的角色（移至回收站）。
   *
   * ⚠️ 「移至回收站」**必须用原生 el.click()**：CDP 信任点击在这个按钮上
   * 完全无效（URL 不变、无确认框、无报错），实测确认。
   *
   * 循环保护：若某一轮拿到的 characterId 与上一轮相同，说明删除没有真正生效，
   * 立即中止，避免无限重复同一个角色。
   *
   * @param {string} name
   * @param {object} [opts]
   * @param {boolean} [opts.all] 为 true 时删除所有同名角色（用于清理批量残留）
   */
  async deleteCharacter(name, { all = false } = {}) {
    const deleted = [];
    const maxRounds = all ? 50 : 1;
    let lastId = null;
    let stuckRounds = 0;

    // 确保当前页面是项目根（上面有角色卡片），attachProject 不做导航
    await this.listCharacters();

    for (let round = 0; round < maxRounds; round++) {
      const cards = this._readCharacterCards();
      if (!cards.some((c) => c.name === name)) {
        if (round === 0) {
          throw new Error(
            `找不到角色「${name}」。现有角色: ${JSON.stringify([...new Set(cards.map((c) => c.name))])}`
          );
        }
        break;
      }

      const opened = await this.openCharacterByName(name);

      // 防死循环：连续两轮打到同一个角色 = 删除没生效
      if (opened.characterId && opened.characterId === lastId) {
        stuckRounds++;
        if (stuckRounds >= 2) {
          throw new Error(
            `删除「${name}」未生效：连续 ${stuckRounds + 1} 轮命中同一角色 ID ${opened.characterId}。` +
            "该角色的删除可能被服务端拒绝，或按钮行为已变化。"
          );
        }
      } else {
        stuckRounds = 0;
      }
      lastId = opened.characterId;

      // 原生 click（CDP 无效）
      const del = evalSync(
        "clickTrash",
        `(() => {
          const btn = document.querySelector('button[aria-label="移至回收站"]')
            || document.querySelector('button[aria-label="删除"]');
          if (!btn) return { ok: false, reason: 'not_found' };
          btn.click();
          return { ok: true };
        })()`
      );
      if (!del?.ok) {
        throw new Error(`删除「${name}」失败：找不到「移至回收站」按钮`);
      }
      await sleep(2500);
      if (opened.characterId) deleted.push(opened.characterId);

      // 回到项目页并等列表稳定，避免读到过渡状态
      await this.reloadProjectAndSettle();
    }

    // 复核：删除后列表可能还在异步刷新，多次采样直到稳定或超时，
    // 避免短暂读到旧卡片导致 stillExists 误报。
    let remaining = [...new Set(this._readCharacterCards().map((c) => c.name))];
    for (let i = 0; i < 6 && remaining.includes(name); i++) {
      await sleep(1200);
      remaining = [...new Set(this._readCharacterCards().map((c) => c.name))];
    }
    return { deleted, remaining, stillExists: remaining.includes(name) };
  }

  /** 列出角色（名称 + 卡片位置），供 CLI 输出 */
  async listWithMeta() {
    const cards = await this.listCharacters();
    const counts = new Map();
    for (const c of cards) counts.set(c.name, (counts.get(c.name) || 0) + 1);
    return {
      total: cards.length,
      characters: [...counts.entries()].map(([name, count]) => ({ name, count }))
    };
  }
}
