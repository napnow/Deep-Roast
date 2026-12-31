/**
 * 图片可见性判定（纯函数，不碰数据库）。
 * 这是共享画廊唯一的放行口子，所以单独抽出来做决策表测试：
 * 改动这里等于改动安全边界，必须先改 gallery-access.test.ts。
 */

export interface GalleryVisibility {
  userId: string;
  publishedAt: Date | null;
  takedownAt: Date | null;
}

export function canServeImageToViewer(
  record: GalleryVisibility,
  viewerId: string,
): boolean {
  if (record.userId === viewerId) return true;
  return record.publishedAt !== null && record.takedownAt === null;
}
