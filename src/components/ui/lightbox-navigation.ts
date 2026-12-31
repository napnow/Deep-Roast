const SWIPE_THRESHOLD = 60;
const SLOPE_RATIO = 1.5;

/**
 * 触屏滑动方向：1 = 下一张（左滑），-1 = 上一张（右滑），0 = 忽略。
 * 横向位移必须超过纵向的 1.5 倍，避免斜着滑时和浏览器滚动抢手势。
 */
export function resolveSwipeDirection(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < SWIPE_THRESHOLD) return 0;
  if (Math.abs(dx) < Math.abs(dy) * SLOPE_RATIO) return 0;
  return dx < 0 ? 1 : -1;
}
