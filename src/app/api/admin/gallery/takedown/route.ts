import { requireActiveAdmin } from "@/server/auth";
import { ApiError, handleRoute, jsonOk, readJson } from "@/server/http";
import { assertGalleryImageId } from "@/server/services/gallery";
import {
  assertTakedownReason,
  moderateGalleryImage,
  type TakedownAction,
} from "@/server/services/gallery-moderation";

// POST /api/admin/gallery/takedown — 下架或恢复
export const POST = handleRoute(async (req) => {
  const admin = await requireActiveAdmin(req);
  const body = await readJson<{
    imageId?: unknown;
    reason?: unknown;
    action?: unknown;
  }>(req);
  const imageId = assertGalleryImageId(body.imageId);
  // 必须显式声明动作：拼错或缺失时宁可 400，也不能默认当成下架把别人的作品处理掉。
  if (body.action !== "takedown" && body.action !== "restore") {
    throw new ApiError("动作无效", 400, "INVALID_GALLERY_ACTION");
  }
  const action: TakedownAction = body.action;
  const reason = assertTakedownReason(body.reason);
  return jsonOk(
    await moderateGalleryImage({
      adminId: admin.userId,
      imageId,
      reason,
      action,
    }),
  );
});
