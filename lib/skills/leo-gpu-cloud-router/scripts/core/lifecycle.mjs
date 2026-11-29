/**
 * 实例租约与自动销毁护栏（平台无关）。
 *
 * 策略：任务完成后自动销毁，但必须满足全部护栏，否则降级为提醒：
 *   1. 存在本 skill 启动、未销毁的租约
 *   2. 任务确实成功（调用方显式 success=true）
 *   3. 没有 --keep
 *   4. 运行时长在阈值内（默认 6h）——防止误判掉掉还在跑的长任务
 *
 * 任何一条不满足只提醒，绝不偷偷销毁。
 */

import { appendNdjson, providerPath, readJson, writePrivateJson } from "./paths.mjs";

/** 超过该时长不做自动销毁，只提醒 */
export const AUTO_DOWN_MAX_HOURS = 6;

const leaseFile = (providerId) => providerPath(providerId, "lease.json");
const journalFile = (providerId) => providerPath(providerId, "journal.ndjson");

export function readLease(providerId) {
  const lease = readJson(leaseFile(providerId), null);
  if (!lease || !lease.startedAt || lease.endedAt) return null;
  return lease;
}

export function writeLease(providerId, lease) {
  writePrivateJson(leaseFile(providerId), { ...lease, provider: providerId });
  return lease;
}

export function clearLease(providerId) {
  writePrivateJson(leaseFile(providerId), { endedAt: new Date().toISOString() });
}

export function elapsedHours(lease) {
  if (!lease?.startedAt) return 0;
  return (Date.now() - new Date(lease.startedAt).getTime()) / 3_600_000;
}

/**
 * 成本估算。billing 不同，算法不同：
 *   hourly     按开始的每个小时向上取整（AMD Radeon 的规则）
 *   per-second 按实际秒数折算
 *   monthly    按月租折算到小时
 */
export function estimateCost(lease, { gpus = 1, billing = "hourly", ratePerGpuHour = 1 } = {}) {
  const rawHours = elapsedHours(lease);
  let hours;
  if (billing === "per-second") hours = rawHours;
  else hours = Math.max(1, Math.ceil(rawHours));
  const credits = hours * gpus * ratePerGpuHour;
  return {
    hours: Number(hours.toFixed(3)),
    gpus,
    billing,
    ratePerGpuHour,
    credits: Number(credits.toFixed(3)),
  };
}

/**
 * 决定当前是否该销毁。**默认不自动销毁，只给出确认建议。**
 *
 * 计费特性决定了这个默认值：实例的第一个小时是开机即预付，销毁与否都已经扣掉。
 * 所以"立刻销毁"并不省钱，而误销毁会丢失还在跑的任务、临时工作区也会被清空。
 * 因此默认返回 action="confirm"，由调用方（或用户）明确同意后才执行销毁。
 *
 * 只有显式传入 autoConfirm=true 才会直接返回 action="destroy"。
 */
export function decideAutoDown(
  providerId,
  { success, keep = false, maxHours = AUTO_DOWN_MAX_HOURS, options = {}, autoConfirm = false } = {},
) {
  const lease = readLease(providerId);
  if (!lease) {
    return { action: "none", reason: "没有由本 skill 启动且未销毁的实例" };
  }
  const cost = estimateCost(lease, { gpus: lease.gpus || 1, ...options });
  const base = { lease, cost };

  if (!success) {
    return {
      ...base,
      action: "remind",
      reason: "任务未成功结束；实例保留，重试无需重新抢卡。确认不用了再销毁。",
      command: "destroy --confirm",
    };
  }
  if (keep) {
    return { ...base, action: "keep", reason: "调用方要求保留（--keep）", command: "destroy --confirm" };
  }
  if (cost.hours > maxHours) {
    return {
      ...base,
      action: "remind",
      reason: `已运行约 ${cost.hours} 小时（~${cost.credits}），超过阈值 ${maxHours}h。长任务可能仍在跑，不自动销毁。`,
      command: "destroy --confirm",
    };
  }

  // 本小时已预付——把"还能用多久"讲清楚，帮助用户判断要不要继续用
  const minutesIntoHour = Math.floor((elapsedHours(lease) % 1) * 60);
  const remainingMinutes = 60 - minutesIntoHour;
  const alreadyPaid = "本小时积分已扣除，继续用到本小时结束不再额外扣费";

  if (autoConfirm) {
    return {
      ...base,
      action: "destroy",
      reason: `任务已成功，运行约 ${cost.hours} 小时（~${cost.credits}）。已按 --yes 的授权直接销毁。`,
      remainingMinutes,
    };
  }

  return {
    ...base,
    action: "confirm",
    reason:
      `任务已成功，实例运行约 ${cost.hours} 小时（~${cost.credits}）。` +
      `${alreadyPaid}，本小时还剩约 ${remainingMinutes} 分钟。`,
    question: `要销毁实例吗？销毁后临时工作区（/workspace 以外的内容）会清空，之后再用要重新启动。`,
    options: [
      { label: "销毁", command: "destroy --confirm", effect: "停止后续计费，清空临时数据" },
      { label: "保留继续用", command: "finish --keep", effect: `利用本小时剩余约 ${remainingMinutes} 分钟` },
    ],
    remainingMinutes,
    command: "destroy --confirm",
  };
}

export function journal(providerId, event) {
  try {
    appendNdjson(journalFile(providerId), { at: new Date().toISOString(), provider: providerId, ...event });
  } catch {
    /* 审计失败不中断主流程 */
  }
}
