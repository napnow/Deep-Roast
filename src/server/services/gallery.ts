import { access } from "node:fs/promises";
import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { imageGenerations } from "@/db/schema";
import { ApiError } from "@/server/http";
import {
  privateImageRoot,
  privateThumbnailPath,
} from "@/server/services/private-images";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertGalleryImageId(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!UUID_PATTERN.test(raw)) {
    throw new ApiError("作品编号无效", 400, "INVALID_GALLERY_IMAGE_ID");
  }
  return raw;
}

async function loadOwnedImage(userId: string, imageId: string) {
  const [row] = await db
    .select({
      id: imageGenerations.id,
      userId: imageGenerations.userId,
      storageKey: imageGenerations.storageKey,
      thumbStorageKey: imageGenerations.thumbStorageKey,
      publishedAt: imageGenerations.publishedAt,
      takedownAt: imageGenerations.takedownAt,
      autoRetiredAt: imageGenerations.autoRetiredAt,
    })
    .from(imageGenerations)
    .where(
      and(
        eq(imageGenerations.id, imageId),
        eq(imageGenerations.userId, userId),
      ),
    )
    .limit(1);
  if (!row) throw new ApiError("作品不存在", 404, "IMAGE_NOT_FOUND");
  return row;
}

/** 发布到画廊。被管理员下架的作品只有管理员能恢复（审核锁）。 */
export async function publishImage(
  userId: string,
  imageId: string,
): Promise<{ publishedAt: string }> {
  const row = await loadOwnedImage(userId, imageId);

  if (row.takedownAt) {
    throw new ApiError(
      "作品已被管理员下架，请联系管理员",
      403,
      "GALLERY_TAKEDOWN_LOCKED",
    );
  }

  if (row.publishedAt) {
    // 幂等：已经在画廊里。顺手清掉可能残留的「到期下架」标记，
    // 否则后台会把它同时显示在「已上架」和「已下架」两个列表里。
    if (row.autoRetiredAt) {
      await db
        .update(imageGenerations)
        .set({ autoRetiredAt: null })
        .where(
          and(
            eq(imageGenerations.id, imageId),
            eq(imageGenerations.userId, userId),
          ),
        );
    }
    return { publishedAt: row.publishedAt.toISOString() };
  }

  if (!row.storageKey || !row.thumbStorageKey) {
    throw new ApiError(
      "这张图没有缩略图，无法发布到画廊",
      400,
      "IMAGE_THUMB_REQUIRED",
    );
  }
  try {
    await access(privateThumbnailPath(privateImageRoot(), row.storageKey));
  } catch {
    throw new ApiError(
      "这张图没有缩略图，无法发布到画廊",
      400,
      "IMAGE_THUMB_REQUIRED",
    );
  }

  const [updated] = await db
    .update(imageGenerations)
    .set({ publishedAt: new Date(), autoRetiredAt: null })
    .where(
      and(
        eq(imageGenerations.id, imageId),
        eq(imageGenerations.userId, userId),
        isNotNull(imageGenerations.storageKey),
      ),
    )
    .returning({ publishedAt: imageGenerations.publishedAt });

  if (!updated?.publishedAt) {
    throw new ApiError("作品不存在", 404, "IMAGE_NOT_FOUND");
  }
  return { publishedAt: updated.publishedAt.toISOString() };
}

/** 撤回只清 published_at；下架记录保留，避免作者一个点击就抹掉审核痕迹。 */
export async function withdrawImage(
  userId: string,
  imageId: string,
): Promise<void> {
  const row = await loadOwnedImage(userId, imageId);
  if (!row.publishedAt) return;
  await db
    .update(imageGenerations)
    .set({ publishedAt: null })
    .where(
      and(
        eq(imageGenerations.id, imageId),
        eq(imageGenerations.userId, userId),
      ),
    );
}
