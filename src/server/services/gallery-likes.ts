/**
 * 画廊点赞的写入路径。
 *
 * 幂等是这里唯一的硬约束：点赞用 `on conflict do nothing`，取消赞用无条件 delete，
 * 两者重复执行都不报错，客户端重试 / 连点不会得到 4xx/5xx。
 *
 * 只允许给「画廊里看得见」的作品点赞（已发布且未被下架）——
 * 撤回或下架之后作品从画廊消失，再点为它计数会把不可见内容的热度算进去。
 */
import { and, count, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { galleryLikes, imageGenerations } from "@/db/schema";
import { ApiError } from "@/server/http";
import { assertGalleryImageId } from "@/server/services/gallery";
import { GALLERY_LIKE_CHANNEL } from "@/server/services/gallery-like-events";

export function assertGalleryLiked(value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw new ApiError("点赞状态无效", 400, "INVALID_GALLERY_LIKE");
  }
  return value;
}

export async function setGalleryLike(input: {
  userId: string;
  imageId: string;
  liked: boolean;
}): Promise<{ likeCount: number; liked: boolean }> {
  const imageId = assertGalleryImageId(input.imageId);

  const [row] = await db
    .select({ id: imageGenerations.id })
    .from(imageGenerations)
    .where(
      and(
        eq(imageGenerations.id, imageId),
        isNotNull(imageGenerations.publishedAt),
        isNull(imageGenerations.takedownAt),
      ),
    )
    .limit(1);
  if (!row) throw new ApiError("作品不存在", 404, "IMAGE_NOT_FOUND");

  if (input.liked) {
    await db
      .insert(galleryLikes)
      .values({ imageId, userId: input.userId })
      .onConflictDoNothing({
        target: [galleryLikes.imageId, galleryLikes.userId],
      });
  } else {
    await db
      .delete(galleryLikes)
      .where(
        and(
          eq(galleryLikes.imageId, imageId),
          eq(galleryLikes.userId, input.userId),
        ),
      );
  }

  const [countRow] = await db
    .select({ likeCount: count() })
    .from(galleryLikes)
    .where(eq(galleryLikes.imageId, imageId));

  const likeCount = countRow?.likeCount ?? 0;

  // 广播给所有实例上的 SSE 订阅者；用 pg_notify 而不是 NOTIFY，才能安全传参
  await db
    .execute(
      sql`select pg_notify(${GALLERY_LIKE_CHANNEL}, ${JSON.stringify({
        imageId,
        likeCount,
      })})`,
    )
    .catch(() => undefined);

  return { likeCount, liked: input.liked };
}
