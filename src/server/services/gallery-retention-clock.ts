/**
 * 自动下架的节流时钟。
 * 放在独立模块里，避免 gallery-retention（依赖 site-settings）与 site-settings
 * （保存设置时要重置时钟）互相 import 形成环。
 */
export const RETENTION_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

let lastSweepAt = 0;

/** 纯节流判断，便于单测 */
export function shouldRunRetentionSweep(
  lastRunAt: number,
  now: number,
  intervalMs = RETENTION_SWEEP_INTERVAL_MS,
): boolean {
  if (!Number.isFinite(lastRunAt) || lastRunAt <= 0) return true;
  return now - lastRunAt >= intervalMs;
}

export function markRetentionSweepRan(now: number) {
  lastSweepAt = now;
}

/**
 * 重置节流：管理员刚保存保留天数时应该立刻允许下一轮扫描，
 * 否则「刚设好 1 天 → 打开列表看不到任何变化，要等最多一小时」。
 */
export function resetRetentionSweepClock() {
  lastSweepAt = 0;
}

export function currentRetentionSweepClock() {
  return lastSweepAt;
}
