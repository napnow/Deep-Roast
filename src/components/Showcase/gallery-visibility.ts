/**
 * 切回浏览器标签页时的刷新策略。
 *
 * 只在标签页隐藏够久、且没在交互（大图/弹窗）时才刷新：
 * 短暂切走（回个消息）不该把用户的列表和滚动位置重置掉。
 */
export const GALLERY_VISIBILITY_REFRESH_MS = 60_000;

export function shouldRefreshOnReturn(
  hiddenMs: number | null,
  thresholdMs: number = GALLERY_VISIBILITY_REFRESH_MS,
): boolean {
  if (hiddenMs === null || !Number.isFinite(hiddenMs)) return false;
  return hiddenMs >= thresholdMs;
}
