import { requireActiveAdmin } from "@/server/auth";
import { handleRoute, jsonOk } from "@/server/http";
import {
  decodeGalleryCursor,
  listGalleryPage,
  normalizeGalleryLimit,
} from "@/server/services/gallery-query";
import { maybeRetireExpiredGalleryImages } from "@/server/services/gallery-retention";

// GET /api/admin/gallery — 管理员审核列表（含已下架）
export const GET = handleRoute(async (req) => {
  const admin = await requireActiveAdmin(req);
  // 打开审核列表时顺带跑一次机会式扫描，管理员能直接看到刚到期下架的作品
  await maybeRetireExpiredGalleryImages();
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
      // 审核需要知道是谁发的：公开画廊不返回作者，只有这里显式开启
      includeAuthor: true,
    }),
  );
});
