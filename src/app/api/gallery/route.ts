import { requireActiveUser } from "@/server/auth";
import { handleRoute, jsonOk } from "@/server/http";
import {
  decodeGalleryCursor,
  listGalleryPage,
  normalizeGalleryLimit,
} from "@/server/services/gallery-query";

// GET /api/gallery — 已登录用户浏览共享画廊
export const GET = handleRoute(async (req) => {
  const user = await requireActiveUser(req);
  const params = new URL(req.url).searchParams;
  const limit = normalizeGalleryLimit(params.get("limit"));
  const cursor = decodeGalleryCursor(params.get("cursor"));
  return jsonOk(
    await listGalleryPage({ limit, cursor, viewerId: user.userId }),
  );
});
