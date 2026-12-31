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

export interface GalleryBranchInput {
  hasOwnRecord: boolean;
  hasToken: boolean;
  hasOwnerParam: boolean;
  isPrivateStorageKey: boolean;
}

/**
 * 是否尝试画廊（第四）分支。四个条件必须同时成立：
 * - `hasOwnRecord` 为假：本人分支已经查到这张图时，前三段解析就是最终结论，
 *   画廊分支不允许改判。
 * - `hasToken` 为假：签名 token 的语义是「这张图的本人访问」，签名里绑定了
 *   请求者 userId，让画廊分支接进去等于凭一个 token 读别人的图。
 * - `hasOwnerParam` 为假：`?owner=` 是管理员代看通道，身份已由
 *   requireActiveAdmin 限定；画廊分支插进去会绕过 admin 代看的鉴权边界。
 * - `isPrivateStorageKey` 为真：老式 `public/images` key 走自己的解析路径，
 *   没有 storage_key 可用于画廊查询。
 * 写错任何一个取反都等于放开一条越权读取，所以用 gallery-branch-guard.test.ts
 * 穷举全部 16 种组合。
 */
export function shouldTryGalleryBranch(input: GalleryBranchInput): boolean {
  return (
    !input.hasOwnRecord &&
    !input.hasToken &&
    !input.hasOwnerParam &&
    input.isPrivateStorageKey
  );
}
