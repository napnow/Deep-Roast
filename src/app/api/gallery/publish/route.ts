import { requireActiveUser } from "@/server/auth";
import { handleRoute, jsonOk, readJson } from "@/server/http";
import { enforceRateLimit } from "@/server/rate-limit";
import { assertGalleryImageId, publishImage } from "@/server/services/gallery";

// POST /api/gallery/publish — 作者把作品发布到画廊
export const POST = handleRoute(async (req) => {
  const user = await requireActiveUser(req);
  // 限流放在读 body 之前：超大 body 不该先消耗解析成本
  await enforceRateLimit("gallery-publish", user.userId, 30, 60 * 60);
  const body = await readJson<{ imageId?: unknown }>(req);
  const imageId = assertGalleryImageId(body.imageId);
  return jsonOk(await publishImage(user.userId, imageId));
});
