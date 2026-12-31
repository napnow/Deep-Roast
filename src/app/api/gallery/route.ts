import { requireActiveUser } from "@/server/auth";
import { handleRoute, jsonOk } from "@/server/http";
import {
  decodeGalleryCursor,
  listGalleryPage,
  normalizeGalleryLimit,
} from "@/server/services/gallery-query";
import { maybeRetireExpiredGalleryImages } from "@/server/services/gallery-retention";

// GET /api/gallery — 已登录用户浏览共享画廊
export const GET = handleRoute(async (req) => {
  const user = await requireActiveUser(req);
  // 机会式执行到期自动下架（每小时最多一次，失败不影响列表）
  await maybeRetireExpiredGalleryImages();
  const params = new URL(req.url).searchParams;
  const limit = normalizeGalleryLimit(params.get("limit"));
  const cursor = decodeGalleryCursor(params.get("cursor"));
  return jsonOk(
    await listGalleryPage({ limit, cursor, viewerId: user.userId }),
  );
});
