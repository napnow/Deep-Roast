import { requireActiveUser } from "@/server/auth";
import { handleRoute, jsonOk, readJson } from "@/server/http";
import { enforceRateLimit } from "@/server/rate-limit";
import { assertGalleryImageId } from "@/server/services/gallery";
import {
  assertGalleryLiked,
  setGalleryLike,
} from "@/server/services/gallery-likes";

// POST /api/gallery/like — 给画廊作品点赞 / 取消赞（幂等）
export const POST = handleRoute(async (req) => {
  const user = await requireActiveUser(req);
  // 点赞是高频轻操作，额度给得比发布大，但仍是写路径，必须限流
  await enforceRateLimit("gallery-like", user.userId, 120, 60 * 60);
  const body = await readJson<{ imageId?: unknown; liked?: unknown }>(req);
  const imageId = assertGalleryImageId(body.imageId);
  const liked = assertGalleryLiked(body.liked);
  return jsonOk(await setGalleryLike({ userId: user.userId, imageId, liked }));
});
