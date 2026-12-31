import { requireActiveAdmin } from "@/server/auth";
import { handleRoute, jsonOk, readJson } from "@/server/http";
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
  const action: TakedownAction =
    body.action === "restore" ? "restore" : "takedown";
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
