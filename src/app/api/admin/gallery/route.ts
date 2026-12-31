import { requireActiveAdmin } from "@/server/auth";
import { handleRoute, jsonOk } from "@/server/http";
import {
  decodeGalleryCursor,
  listGalleryPage,
  normalizeGalleryLimit,
} from "@/server/services/gallery-query";

// GET /api/admin/gallery — 管理员审核列表（含已下架）
export const GET = handleRoute(async (req) => {
  const admin = await requireActiveAdmin(req);
  const params = new URL(req.url).searchParams;
  const rawStatus = params.get("status") ?? "published";
  const status =
    rawStatus === "removed" || rawStatus === "all" ? rawStatus : "published";
  const limit = normalizeGalleryLimit(params.get("limit"));
  const cursor = decodeGalleryCursor(params.get("cursor"));
  // 搜索词截断，避免超长 LIKE 模式
  const query = (params.get("q") ?? "").slice(0, 120);
  return jsonOk(
    await listGalleryPage({
      limit,
      cursor,
      query,
      status,
      // 后台列表同样按「管理员自己」视角算点赞状态
      viewerId: admin.userId,
    }),
  );
});
