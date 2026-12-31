import { requireActiveUser } from "@/server/auth";
import { handleRoute, jsonOk, readJson } from "@/server/http";
import { assertGalleryImageId, withdrawImage } from "@/server/services/gallery";

// POST /api/gallery/withdraw — 作者撤回发布
export const POST = handleRoute(async (req) => {
  const user = await requireActiveUser(req);
  const body = await readJson<{ imageId?: unknown }>(req);
  const imageId = assertGalleryImageId(body.imageId);
  await withdrawImage(user.userId, imageId);
  return jsonOk({ ok: true });
});
