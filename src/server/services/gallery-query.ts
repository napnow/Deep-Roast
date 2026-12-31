import { and, desc, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { galleryLikes, imageGenerations, users } from "@/db/schema";
import { ApiError } from "@/server/http";
import { protectedImageUrl } from "@/server/services/private-images";

export interface GalleryCursor {
  publishedAt: string;
  id: string;
}

export const GALLERY_PAGE_SIZE = 24;
const MAX_LIMIT = 60;

export function encodeGalleryCursor(cursor: GalleryCursor): string {
  return Buffer.from(`${cursor.publishedAt}|${cursor.id}`, "utf8").toString(
    "base64url",
  );
}

export function decodeGalleryCursor(raw: string | null): GalleryCursor | null {
  if (raw === null) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(raw, "base64url").toString("utf8");
  } catch {
    throw new ApiError("分页游标无效", 400, "INVALID_GALLERY_CURSOR");
  }
  const separator = decoded.lastIndexOf("|");
  if (separator <= 0) {
    throw new ApiError("分页游标无效", 400, "INVALID_GALLERY_CURSOR");
  }
  const publishedAt = decoded.slice(0, separator);
  const id = decoded.slice(separator + 1);
  const parsed = new Date(publishedAt);
  if (
    !id ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString() !== publishedAt
  ) {
    throw new ApiError("分页游标无效", 400, "INVALID_GALLERY_CURSOR");
  }
  return { publishedAt, id };
}

export function normalizeGalleryLimit(raw: string | null): number {
  if (raw === null || raw === "") return GALLERY_PAGE_SIZE;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_LIMIT) {
    throw new ApiError("分页参数无效", 400, "INVALID_GALLERY_PAGE");
  }
  return value;
}

export interface GalleryItem {
  id: string;
  imageUrl: string;
  thumbUrl: string;
  prompt: string;
  model: string;
  size: string;
  /** 仅管理员列表返回；公开画廊不暴露作者身份 */
  authorId?: string;
  authorName?: string;
  /** 发布时间；已撤回但仍带下架记录的行为 null */
  publishedAt: string | null;
  /** 排序/游标键（published_at 回退到 takedown_at） */
  sortAt: string | null;
  takedownAt: string | null;
  takedownReason: string | null;
  /** 到期自动下架的时刻（人工下架看 takedownAt） */
  autoRetiredAt: string | null;
  /** 全站点赞总数（所有人） */
  likeCount: number;
  /** 当前请求者是否点过赞 */
  liked: boolean;
}

/**
 * 画廊 / 后台共用的键集分页查询。
 * 排序固定为 published_at desc, id desc；游标就是「上一页最后一行」的这两列，
 * 因此新发布的图不会让翻页出现重复或漏项（offset 分页会）。
 */
export async function listGalleryPage(input: {
  limit: number;
  cursor: GalleryCursor | null;
  query?: string;
  status?: "published" | "removed" | "all";
  /** 当前请求者 id，用于算「我是否点过赞」 */
  viewerId: string;
  /** 是否返回作者用户名；只有后台审核需要，公开画廊一律不带 */
  includeAuthor?: boolean;
}): Promise<{ items: GalleryItem[]; nextCursor: string | null }> {
  const status = input.status ?? "published";
  const term = (input.query ?? "").trim();
  const searchTerm = sql.param(term);
  // viewerId 一律走参数占位，绝不拼进 SQL 文本
  const viewerParam = sql.param(input.viewerId);

  // 排序/游标键：已撤回但保留下架记录的行（published_at 为空）也要能在后台被找到，
  // 否则管理员点不到「恢复」，作者就永久不能重新发布这张图。
  const sortAt = sql`coalesce(${imageGenerations.publishedAt}, ${imageGenerations.takedownAt}, ${imageGenerations.autoRetiredAt})`;
  const conditions = [
    status === "published" ? isNotNull(imageGenerations.publishedAt) : undefined,
    status === "published" ? isNull(imageGenerations.takedownAt) : undefined,
    // 「已下架」必须是当前不在画廊里的行：只凭 takedown/autoRetired 标记会把
    // 「重新上架后残留旧标记」的行误列进来（曾出过这个问题）。
    status === "removed"
      ? and(
          isNull(imageGenerations.publishedAt),
          or(
            isNotNull(imageGenerations.takedownAt),
            isNotNull(imageGenerations.autoRetiredAt),
          ),
        )
      : undefined,
    status === "all"
      ? or(
          isNotNull(imageGenerations.publishedAt),
          isNotNull(imageGenerations.takedownAt),
          isNotNull(imageGenerations.autoRetiredAt),
        )
      : undefined,
    isNotNull(imageGenerations.thumbStorageKey),
    eq(users.status, "active"),
    input.cursor
      ? or(
          lt(sortAt, new Date(input.cursor.publishedAt)),
          and(
            eq(sortAt, new Date(input.cursor.publishedAt)),
            lt(imageGenerations.id, input.cursor.id),
          ),
        )
      : undefined,
    term
      ? sql`(strpos(lower(${imageGenerations.prompt}), lower(${searchTerm})) > 0
          OR strpos(lower(${imageGenerations.model}), lower(${searchTerm})) > 0
          OR strpos(lower(${users.username}), lower(${searchTerm})) > 0)`
      : undefined,
  ];

  const rows = await db
    .select({
      id: imageGenerations.id,
      prompt: imageGenerations.prompt,
      model: imageGenerations.model,
      size: imageGenerations.size,
      storageKey: imageGenerations.storageKey,
      publishedAt: imageGenerations.publishedAt,
      takedownAt: imageGenerations.takedownAt,
      autoRetiredAt: imageGenerations.autoRetiredAt,
      sortAt,
      takedownReason: imageGenerations.takedownReason,
      authorId: users.id,
      authorName: users.username,
      // 相关子查询：不加 join、不动 orderBy/limit，键集分页行为保持不变
      likeCount: sql<number>`(select count(*) from ${galleryLikes}
          where ${galleryLikes.imageId} = ${imageGenerations.id})`.mapWith(Number),
      liked: sql<boolean>`exists (select 1 from ${galleryLikes}
          where ${galleryLikes.imageId} = ${imageGenerations.id}
            and ${galleryLikes.userId} = ${viewerParam})`,
    })
    .from(imageGenerations)
    .innerJoin(users, eq(users.id, imageGenerations.userId))
    .where(and(...conditions.filter((value) => value !== undefined)))
    .orderBy(desc(sortAt), desc(imageGenerations.id))
    .limit(input.limit);

  const items: GalleryItem[] = rows.flatMap((row) => {
    if (!row.storageKey) return [];
    return [{
      id: row.id,
      imageUrl: protectedImageUrl(row.storageKey),
      thumbUrl: protectedImageUrl(row.storageKey, true),
      prompt: row.prompt,
      model: row.model,
      size: row.size,
      ...(input.includeAuthor
        ? { authorId: row.authorId, authorName: row.authorName }
        : {}),
      publishedAt: row.publishedAt?.toISOString() ?? null,
      sortAt: row.sortAt ? new Date(row.sortAt as string | Date).toISOString() : null,
      takedownAt: row.takedownAt?.toISOString() ?? null,
      takedownReason: row.takedownReason,
      autoRetiredAt: row.autoRetiredAt?.toISOString() ?? null,
      likeCount: row.likeCount,
      liked: row.liked,
    }];
  });

  const last = items[items.length - 1];
  const nextCursor =
    items.length === input.limit && last && last.sortAt
      ? encodeGalleryCursor({ publishedAt: last.sortAt, id: last.id })
      : null;

  return { items, nextCursor };
}
