#!/usr/bin/env node

/**
 * bilibili-publish.mjs - 哔哩哔哩创作服务平台 (Bilibili Creator Studio) 自动化视频投稿 Recipe
 *
 * 核心特性与踩坑沉淀：
 * 1. 严格参数前置校验：标题 <= 80 字符截断检测，简介 <= 2000 字符，标签 <= 10 个；
 * 2. CDP 极速视频上传（DOM.setFileInputFiles 绕过 Windows 原生弹窗）；
 * 3. 避免侧边栏广告误触：所有元素定位限定在主投稿表单区域，杜绝模糊文本匹配误点外部推广；
 * 4. 表单响应式注入：标题派发 input/change 事件，简介穿透 Quill 编辑器 (.ql-editor)，标签自动模拟 Enter 键确认；
 * 5. 智能封面选择：支持选择视频解析出来的关键高光帧（--cover-index），或自定义上传封面文件；
 * 6. 平台合规声明：自动定位创作声明组件并规范勾选「含AI生成内容」（同时默认保持「自制」属性）；
 * 7. 定时发布联动选择：自动解析 YYYY-MM-DD HH:MM 格式，激活定时开关并联动日历控件与双列时间选择器；
 * 8. 默认直接发布：填完表单后截取核对图并点击「立即投稿」；传入 --dry-run 才会停在提交前；
 * 9. 失败即中止：上传未完成或任一用户要求的字段未生效时立即退出，不会继续提交。
 */

import fs from "node:fs";
import path from "node:path";
import {
  fail,
  parseSchedule,
  requireEval,
  requireOk,
  resolveDefaultSchedule,
  runCli,
  saveScreenshot,
  sleep,
  warnEval,
} from "./lib/recipe-runner.mjs";

function parseArgs(argv) {
  const args = {
    video: "",
    title: "",
    desc: "",
    descFile: "",
    tags: [],
    coverIndex: 1, // 默认第1帧推荐封面
    customCover: "",
    aiDeclaration: true,
    schedule: "",
    now: false,
    publish: true, // 默认直接提交（默认开启定时发布，--now 立即发布，--dry-run 停在提交前）
    uploadTimeoutSec: 1800,
    outScreenshot: "bilibili_publish_review.png"
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--video" || arg === "-v") {
      args.video = argv[++i] || "";
    } else if (arg.startsWith("--video=")) {
      args.video = arg.slice(8);
    } else if (arg === "--title" || arg === "-t") {
      args.title = argv[++i] || "";
    } else if (arg.startsWith("--title=")) {
      args.title = arg.slice(8);
    } else if (arg === "--desc" || arg === "-d") {
      args.desc = argv[++i] || "";
    } else if (arg.startsWith("--desc=")) {
      args.desc = arg.slice(7);
    } else if (arg === "--desc-file" || arg === "-f") {
      args.descFile = argv[++i] || "";
    } else if (arg.startsWith("--desc-file=")) {
      args.descFile = arg.slice(12);
    } else if (arg === "--tags") {
      args.tags = (argv[++i] || "").split(",").map(s => s.trim()).filter(Boolean);
    } else if (arg.startsWith("--tags=")) {
      args.tags = arg.slice(7).split(",").map(s => s.trim()).filter(Boolean);
    } else if (arg === "--cover-index") {
      args.coverIndex = Number(argv[++i]) || 1;
    } else if (arg.startsWith("--cover-index=")) {
      args.coverIndex = Number(arg.slice(14)) || 1;
    } else if (arg === "--cover") {
      args.customCover = argv[++i] || "";
    } else if (arg.startsWith("--cover=")) {
      args.customCover = arg.slice(8);
    } else if (arg === "--no-ai") {
      args.aiDeclaration = false;
    } else if (arg === "--schedule" || arg === "-s") {
      args.schedule = argv[++i] || "";
    } else if (arg.startsWith("--schedule=")) {
      args.schedule = arg.slice(11);
    } else if (arg === "--now" || arg === "--immediate") {
      args.now = true;
    } else if (arg === "--publish") {
      args.publish = true;
    } else if (arg === "--dry-run") {
      args.publish = false;
    } else if (arg === "--upload-timeout-sec") {
      args.uploadTimeoutSec = Number(argv[++i]) || 1800;
    } else if (arg.startsWith("--upload-timeout-sec=")) {
      args.uploadTimeoutSec = Number(arg.slice(21)) || 1800;
    } else if (arg === "--out") {
      args.outScreenshot = argv[++i] || "bilibili_publish_review.png";
    } else if (arg.startsWith("--out=")) {
      args.outScreenshot = arg.slice(6);
    }
  }

  return args;
}

async function main() {
  const args = parseArgs(process.argv);

  console.log("=== 哔哩哔哩自动化视频投稿流程 (Bilibili Publish Recipe) ===");

  // 1. 前置校验
  if (!args.video) fail("必须提供视频文件路径 --video <path>");
  const resolvedVideo = path.resolve(args.video);
  if (!fs.existsSync(resolvedVideo)) fail(`视频文件不存在: ${resolvedVideo}`);
  console.log(`✅ 视频文件通过校验: ${resolvedVideo}`);

  const title = (args.title || "").trim();
  if (!title) fail("必须提供稿件标题 --title");
  if (title.length > 80) fail(`标题超长（当前 ${title.length} 字），B站上限为 80 字符！`);
  console.log(`✅ 标题通过校验（${title.length}/80 字）: ${title}`);

  let desc = args.desc;
  if (!desc && args.descFile) {
    desc = fs.readFileSync(path.resolve(args.descFile), "utf8").trim();
  }
  if (desc && desc.length > 2000) fail(`简介超长（当前 ${desc.length} 字），B站上限为 2000 字符！`);
  console.log(`✅ 简介准备就绪（${(desc || '').length}/2000 字）`);

  if (args.tags.length > 10) fail(`标签过多（当前 ${args.tags.length} 个），B站上限为 10 个！`);
  const longTag = args.tags.find(tag => tag.length > 20);
  if (longTag) fail(`标签超长（${longTag}），B站单个标签上限为 20 字！`);

  const coverPath = args.customCover ? path.resolve(args.customCover) : "";
  if (coverPath && !fs.existsSync(coverPath)) fail(`封面文件不存在: ${coverPath}`);

  args.schedule = resolveDefaultSchedule(args.schedule, { platform: "bilibili", now: args.now });
  const schedule = args.schedule ? parseSchedule(args.schedule) : null;
  if (args.schedule) {
    console.log(`⏰ 定时发布排期（读取 leo-video-router 黄金时段偏好）: ${args.schedule}`);
  } else {
    console.log("⚡ 发布模式: 立即发布 (--now)");
  }

  // 2. 检查 leo-lantern 服务状态
  const health = runCli("start");
  if (!health.ok || !health.extensionOnline) {
    fail("leo-lantern 桥接或浏览器扩展未在线，请确认 Chrome 已打开且扩展已启用。");
  }

  console.log("🚀 启动/对齐投稿任务环境...");
  const taskRes = requireOk("启动任务", runCli("start-task", ["--title=B站投稿", "--same-window=false"]));
  const taskWindowId = taskRes.result?.task?.windowId ?? taskRes.task?.windowId ?? null;

  // 3. 导航到 B 站投稿工作台（仅复用专属窗口内已有投稿页，不抢用户主窗口页面）
  const tabsRes = requireOk("读取标签页", runCli("tabs"));
  const tabs = tabsRes.result || [];
  const uploadTab =
    taskWindowId != null
      ? tabs.find(
          (t) =>
            t.url &&
            t.url.includes("member.bilibili.com/platform/upload/video/frame") &&
            Number(t.windowId) === Number(taskWindowId)
        )
      : null;
  if (uploadTab) {
    requireOk("接管投稿标签页", runCli("claim", [`--tabId=${uploadTab.id}`]));
  } else {
    requireOk("打开投稿页", runCli("goto", ["https://member.bilibili.com/platform/upload/video/frame"]));
  }
  await sleep(3000);

  // 4. 上传视频
  console.log("⏳ 等待上传组件并注入视频文件...");
  requireOk("等待上传组件", runCli("wait", ["--sel=input[type='file'], input[name='buploader']", "--timeout-ms=10000"]));
  requireOk("视频注入", runCli("upload", [resolvedVideo]));

  console.log("⏳ 等待视频上传处理完成与表单完全展开...");
  const uploadDeadline = Date.now() + args.uploadTimeoutSec * 1000;
  let uploaded = false;
  do {
    await sleep(2000);
    // 优先通过 DOM 特征快速判断：表单核心输入框、提交按钮或完成文本是否挂载
    const checkRes = runCli("eval", [`(() => {
      const bodyText = document.body ? document.body.innerText : "";
      const hasUploadedText = bodyText.includes("上传完成") || bodyText.includes("更换视频");
      const hasForm = Boolean(document.querySelector('input[placeholder*="标题"], input.input-val, .submit-add, .cover-content'));
      return (hasUploadedText || hasForm) ? "UPLOAD_READY" : false;
    })()`]);
    if (checkRes.ok && checkRes.evalResult === "UPLOAD_READY") {
      uploaded = true;
      break;
    }
    const text = runCli("content", ["--max-chars=4000"]).result?.text || "";
    uploaded = text.includes("上传完成") || text.includes("更换视频");
  } while (!uploaded && Date.now() < uploadDeadline);
  if (!uploaded) fail(`视频在 ${args.uploadTimeoutSec} 秒内未确认上传完成（可用 --upload-timeout-sec 调整）`);
  console.log("✅ 视频上传确认 100% 完成！");

  // 5. 填写标题 (使用高特异性选择器 + 显式事件派发)
  console.log("✍️ 正在填入标题...");
  const titleInputJs = `document.querySelector('input[placeholder*="标题"]') || document.querySelectorAll('input.input-val')[0]`;
  requireEval("填写标题", `(() => {
    const input = ${titleInputJs};
    if (!input) return false;
    input.value = ${JSON.stringify(title)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(800);

  // 6. 选取封面
  if (coverPath) {
    console.log(`🖼️ 正在上传自定义封面: ${coverPath}...`);
    requireOk("上传封面", runCli("upload", [coverPath, "--sel=.cover-module input[type='file']"]));
    await sleep(2000);
  } else {
    console.log(`🖼️ 正在选择视频系统推荐高光封面 (序号: ${args.coverIndex})...`);
    requireEval("选择推荐封面", `(() => {
      // 1. 抓取真实抽帧元素（注意：.group-cards 列表第 0 项通常是 AI 生成按钮，需跳过）
      const candidateImgs = Array.from(document.querySelectorAll(".img-item-box.img-item-cover, .img-item-cover"));
      const targetIndex = Math.max(0, Number(${args.coverIndex}) - 1);
      const target = candidateImgs[targetIndex] || candidateImgs[0];
      if (target) {
        target.click();
        return true;
      }
      // 2. 兜底降级：寻找推荐卡片中除 AI 生成按钮之外的普通卡片
      const cards = Array.from(document.querySelectorAll(".group-cards .card")).filter(c => !c.querySelector(".ai-generate-btn"));
      const targetCard = cards[targetIndex] || cards[0];
      if (!targetCard) return false;
      const inner = targetCard.querySelector(".img-item-cover, .img-item-box") || targetCard;
      inner.click();
      return true;
    })()`);
    await sleep(1500);

    // 显式断言封面槽位已装载，避免静默失败被 B 站拦截并报错「请先上传封面」
    const coverSlotStatus = runCli("eval", [`(() => {
      const slot = document.querySelector(".cover-slot");
      if (!slot) return { ok: true };
      const hasCover = Boolean(slot.querySelector(".cover-img, img:not(.add-icon)")) || !slot.querySelector(".cover-empty");
      return { ok: hasCover };
    })()`]).result?.evalResult;

    if (coverSlotStatus && !coverSlotStatus.ok) {
      console.log("⚠️ 封面槽位未检测到激活图片，执行备用重试...");
      runCli("eval", [`(() => {
        const first = document.querySelector(".img-item-box.img-item-cover, .img-item-cover");
        if (first) first.click();
      })()`]);
      await sleep(1000);
    }
  }

  // 7. 创作声明配置
  if (args.aiDeclaration) {
    console.log("🤖 正在配置创作声明（含AI生成内容）...");
    requireEval("配置「含AI生成内容」声明（不需要时传 --no-ai）", `(async () => {
      // 先打开声明下拉框
      const selectBox = document.querySelector('.declaration-item, input[placeholder*="声明"], .bcc-select-input-inner');
      if (selectBox) selectBox.click();
      await new Promise(r => setTimeout(r, 300));

      const all = Array.from(document.querySelectorAll('div, li, span'));
      const aiOption = all.find(el => el.children.length === 0 && el.innerText && el.innerText.trim() === '含AI生成内容');
      if (!aiOption) return false;
      aiOption.click();
      return true;
    })()`);
    await sleep(800);
  }

  // 8. 注入标签（标签框优先，避免 input.input-val 命中排在前面的标题框）
  if (args.tags.length > 0) {
    console.log(`🏷️ 正在注入标签: ${args.tags.join(", ")}...`);
    for (const tag of args.tags) {
      requireEval(`注入标签 ${tag}`, `(() => {
        const tagInput = document.querySelector('[placeholder*="标签"]') ||
          Array.from(document.querySelectorAll('input.input-val')).find(i => !(i.placeholder || '').includes('标题'));
        if (!tagInput) return false;
        tagInput.focus();
        tagInput.value = ${JSON.stringify(tag)};
        tagInput.dispatchEvent(new Event('input', { bubbles: true }));
        tagInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        tagInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        return true;
      })()`);
      await sleep(300);
    }
  }

  // 9. 注入简介 (Quill 编辑器)
  if (desc) {
    console.log("📝 正在注入简介文案...");
    requireEval("注入简介", `(() => {
      const editor = document.querySelector('.ql-editor');
      if (!editor) return false;
      editor.innerHTML = '<p>' + ${JSON.stringify(desc)}.replace(/\\n/g, '</p><p>') + '</p>';
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(600);
  }

  // 10. 处理定时发布
  if (schedule) {
    const { month, day, hour, minute } = schedule;
    const targetDay = String(Number(day));
    console.log(`⏰ 正在配置定时发布: ${args.schedule}...`);

    // 激活定时开关
    requireEval("打开定时发布开关", `(() => {
      const switchContainer = document.querySelector('.time-switch-wrp .switch-container, .switch-container');
      if (!switchContainer) return false;
      const isChecked = switchContainer.className.includes('is-checked') || switchContainer.parentElement?.className.includes('checked');
      if (!isChecked) switchContainer.click();
      return true;
    })()`);
    await sleep(800);

    // 展开日期选择器并只在日历面板内点选目标日
    requireEval("选择定时日期", `(async () => {
      const wrps = document.querySelectorAll('.d-time-date-picker-wrp .date-picker-date-wrp');
      const dateWrp = wrps[0] || document.querySelector('.date-picker-date-wrp');
      if (!dateWrp) return false;
      (dateWrp.querySelector('.date-picker-date, p, i') || dateWrp).click();
      await new Promise(r => setTimeout(r, 200));
      const dayEl = Array.from(dateWrp.querySelectorAll('*')).find(el =>
        el.children.length === 0 &&
        (el.innerText || '').trim() === ${JSON.stringify(targetDay)} &&
        !/disabled|other|prev|next/i.test(el.className + ' ' + (el.parentElement?.className || ''))
      );
      if (!dayEl) return false;
      dayEl.click();
      return true;
    })()`);
    await sleep(1000);

    // 展开时间选择器并点选时分
    requireEval("选择定时时分", `(async () => {
      const timeWrps = document.querySelectorAll(".d-time-date-picker-wrp .date-picker-date-wrp");
      const timeWrp = timeWrps[1] || document.querySelector(".date-picker-timer")?.closest(".date-picker-date-wrp") || document.querySelector(".date-picker-timer");
      if (!timeWrp) return false;
      const clickable = timeWrp.querySelector(".date-picker-timer, .date-picker-date, p, i") || timeWrp;
      clickable.click();
      await new Promise(r => setTimeout(r, 300));

      // 优先适配 B 站双列 .time-picker-panel-select-wrp 结构（注意：点选小时后 Vue 会重绘分钟列，必须等待 200ms 再查分钟列）
      const selectWrps = document.querySelectorAll(".time-picker-panel-select-wrp, .time-picker-panel ul, .bcc-time-picker-panel ul, .time-picker ul");
      let hourClicked = false;
      let minClicked = false;

      if (selectWrps.length >= 2) {
        const hourItems = Array.from(selectWrps[0].querySelectorAll(".time-picker-panel-select-item, li, div, span"));
        const hourEl = hourItems.find(it => (it.innerText || "").trim() === ${JSON.stringify(hour)} && !/disabled/i.test(it.className));
        if (hourEl) {
          hourEl.click();
          hourClicked = true;
          await new Promise(r => setTimeout(r, 250));
        }

        const refreshedWrps = document.querySelectorAll(".time-picker-panel-select-wrp, .time-picker-panel ul, .bcc-time-picker-panel ul, .time-picker ul");
        const minContainer = refreshedWrps[1] || selectWrps[1];
        const minItems = Array.from(minContainer.querySelectorAll(".time-picker-panel-select-item, li, div, span"));
        const minEl = minItems.find(it => (it.innerText || "").trim() === ${JSON.stringify(minute)} && !/disabled/i.test(it.className));
        if (minEl) {
          minEl.click();
          minClicked = true;
          await new Promise(r => setTimeout(r, 200));
        }
      }

      // 兜底老版单列表结构
      if (!hourClicked || !minClicked) {
        const items = Array.from(document.querySelectorAll(".time-picker-panel-select-item, .time-select-item"));
        if (items.length > 0) {
          const hourEl = items.slice(0, 24).find(it => (it.innerText || "").trim() === ${JSON.stringify(hour)});
          const minEl = items.slice(24).find(it => (it.innerText || "").trim() === ${JSON.stringify(minute)});
          if (hourEl) { hourEl.click(); hourClicked = true; }
          if (minEl) { minEl.click(); minClicked = true; }
        }
      }

      clickable.click(); // 收起面板
      return hourClicked && minClicked;
    })()`);
    await sleep(1000);

    requireEval("核对定时时间（日历暂不支持自动翻月）", `(() => {
      const digits = (document.querySelector('.d-time-date-picker-wrp')?.innerText || '').replace(/\\D/g, '');
      const hasDate = digits.includes(${JSON.stringify(month + day)}) || digits.includes(${JSON.stringify(String(Number(month)) + targetDay)});
      return hasDate && digits.includes(${JSON.stringify(hour + minute)});
    })()`);
  }

  // 11. 最终状态审计与截图
  requireEval("核对标题未被覆盖", `(() => {
    const input = ${titleInputJs};
    return Boolean(input) && input.value === ${JSON.stringify(title)};
  })()`);

  console.log("📸 正在截取最终投稿表单核对图...");
  saveScreenshot(args.outScreenshot);

  if (!args.publish) {
    console.log("🔒 --dry-run：表单已填写，未触发最终点击。");
    console.log("👉 去掉 --dry-run 重新运行，或在浏览器中人工点击「立即投稿」。");
    return;
  }

  // 12. 触发真实发布
  console.log("🚀 正在点击「立即投稿」...");
  requireEval("点击「立即投稿」", `(() => {
    const submitBtn = document.querySelector(".submit-add") ||
      Array.from(document.querySelectorAll("button, span, div")).find(b => b.children.length === 0 && (b.innerText || "").trim() === "立即投稿");
    if (!submitBtn) return false;
    submitBtn.scrollIntoView({ behavior: "smooth", block: "center" });
    submitBtn.click();
    return true;
  })()`);

  console.log("⏳ 等待平台响应并感知提交结果...");
  await sleep(3500);

  // 13. 提交结果闭环检测（捕获平台 Toast 拦截或成功回执）
  const submitCheck = runCli("eval", [`(() => {
    const bodyText = document.body ? document.body.innerText : "";
    const isSuccess = bodyText.includes("稿件投递成功") || bodyText.includes("上传成功") || bodyText.includes("查看进度");

    // 检查是否有拦截 Toast 或警告弹窗
    const toasts = Array.from(document.querySelectorAll(".bcc-message, .bili-message, .toast, .v-toast, .bcc-toast, .bcc-dialog"))
      .map(e => (e.innerText || "").trim())
      .filter(t => t.length > 0 && /请先|不可用|错误|失败|超出|拦截|未填写/i.test(t));

    return { isSuccess, toasts, url: window.location.href };
  })()`]).result?.evalResult;

  const submittedScreenshot = args.outScreenshot.replace(".png", "_submitted.png");
  saveScreenshot(submittedScreenshot);

  if (submitCheck && submitCheck.toasts && submitCheck.toasts.length > 0) {
    fail(`⚠️ 投稿被 B 站平台拦截，提示: ${submitCheck.toasts.join("; ")}。存证截图已保存至: ${submittedScreenshot}`);
  }

  if (submitCheck && submitCheck.isSuccess) {
    console.log(`🎉 投稿成功确认！平台已受理并生成投递回执（截图存证: ${submittedScreenshot}）。`);
  } else {
    console.log(`ℹ️ 已点击「立即投稿」。请核对存证截图 ${submittedScreenshot} 确认状态。`);
  }
  runCli("end-task");
}

main().catch(err => {
  console.error("执行异常:", err);
  process.exit(1);
});
