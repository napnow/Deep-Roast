import { and, eq, isNotNull } from "drizzle-orm";

/**
 * 图片错误响应必须显式禁止缓存。
 * 生产走 Cloudflare：没有 Cache-Control 的 404 会被边缘缓存数小时，
 * 于是「发布前访问过 → 发布后一直 404」「下架期间访问过 → 恢复后仍 404」。
 */
const NO_STORE = { "Cache-Control": "private, no-store" };
import { open, readFile } from "node:fs/promises";
import path from "node:path";
import { db } from "@/db";
import { imageGenerations } from "@/db/schema";
import {
  requireActiveAdmin,
  requireActiveUser,
  requireApiUser,
  type RequestUser,
} from "@/server/auth";
import { ApiError, handleRoute } from "@/server/http";
import {
  canServeImageToViewer,
  shouldTryGalleryBranch,
} from "@/server/services/gallery-access";
import { imageResponse } from "@/server/services/image-response";
import {
  assertLegacyImageKey,
  assertStorageKey,
  privateImagePath,
  privateImageRoot,
  privateThumbnailPath,
  verifyImageAccessToken,
} from "@/server/services/private-images";

type Ctx = { params: Promise<{ key: string }> };

async function resolveUser(req: Request): Promise<RequestUser> {
  if (req.headers.get("authorization")) return requireApiUser(req);
  return requireActiveUser(req);
}

export const GET = handleRoute(async (req, ctx: Ctx) => {
  const { key: rawKey } = await ctx.params;
  let key: string;
  let isPrivateStorageKey = true;
  try {
    key = assertStorageKey(rawKey);
  } catch {
    isPrivateStorageKey = false;
    key = assertLegacyImageKey(rawKey);
  }
  const url = new URL(req.url);
  const token = url.searchParams.get("token");
  const owner = url.searchParams.get("owner");
  let userId: string;

  if (token) {
    userId = url.searchParams.get("user") || "";
    if (
      !isPrivateStorageKey ||
      !userId ||
      !verifyImageAccessToken(token, key, userId)
    ) {
      throw new ApiError("Image authorization failed", 403, "IMAGE_ACCESS_DENIED", NO_STORE);
    }
  } else if (owner !== null) {
    await requireActiveAdmin(req);
    userId = owner.trim();
    if (!userId) {
      throw new ApiError("Image owner is required", 400, "INVALID_IMAGE_OWNER", NO_STORE);
    }
  } else {
    userId = (await resolveUser(req)).userId;
  }

  const [record] = isPrivateStorageKey
    ? await db
        .select({
          id: imageGenerations.id,
          storageKey: imageGenerations.storageKey,
          imageUrl: imageGenerations.imageUrl,
        })
        .from(imageGenerations)
        .where(
          and(
            eq(imageGenerations.userId, userId),
            eq(imageGenerations.storageKey, key),
          ),
        )
        .limit(1)
    : [];

  const [legacyRecord] = !record
    ? await db
        .select({ id: imageGenerations.id, imageUrl: imageGenerations.imageUrl })
        .from(imageGenerations)
        .where(
          and(
            eq(imageGenerations.userId, userId),
            eq(imageGenerations.imageUrl, `/images/${key}`),
          ),
        )
        .limit(1)
    : [];

  // 第四分支：共享画廊。仅当本人分支查空、且不是签名 token / owner 代看时才尝试，
  // 命中后由纯函数 canServeImageToViewer 决定是否放行（已发布且未下架）。
  let galleryVisible = false;
  let galleryRecord = record;
  if (
    shouldTryGalleryBranch({
      hasOwnRecord: Boolean(galleryRecord),
      hasToken: Boolean(token),
      hasOwnerParam: owner !== null,
      isPrivateStorageKey,
    })
  ) {
    const [shared] = await db
      .select({
        id: imageGenerations.id,
        userId: imageGenerations.userId,
        storageKey: imageGenerations.storageKey,
        imageUrl: imageGenerations.imageUrl,
        publishedAt: imageGenerations.publishedAt,
        takedownAt: imageGenerations.takedownAt,
      })
      .from(imageGenerations)
      .where(
        and(
          eq(imageGenerations.storageKey, key),
          isNotNull(imageGenerations.publishedAt),
        ),
      )
      .limit(1);
    if (shared && canServeImageToViewer(shared, userId)) {
      galleryRecord = shared;
      galleryVisible = true;
    }
  }

  if (token && !record) {
    throw new ApiError("Image authorization failed", 403, "IMAGE_ACCESS_DENIED", NO_STORE);
  }
  if (!galleryRecord && !legacyRecord) {
    throw new ApiError("Image not found", 404, "IMAGE_NOT_FOUND", NO_STORE);
  }

  const useThumb = url.searchParams.get("thumb") === "1";
  const filePath = galleryRecord
    ? useThumb
      ? privateThumbnailPath(privateImageRoot(), key)
      : privateImagePath(privateImageRoot(), key)
    : path.join(
        process.cwd(),
        "public",
        "images",
        useThumb ? "thumbs" : "",
        useThumb ? key.replace(/\.(png|jpe?g|gif)$/i, ".webp") : key,
      );

  const download = url.searchParams.get("download");
  if (download === "check" && !useThumb) {
    let handle;
    try {
      handle = await open(filePath, "r");
      const header = Buffer.alloc(12);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      return imageResponse(header.subarray(0, bytesRead), key, false, true, true);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError("Image not found", 404, "IMAGE_NOT_FOUND", NO_STORE);
    } finally {
      await handle?.close();
    }
  }

  let body: Buffer;
  let servedThumb = useThumb;
  try {
    body = await readFile(filePath);
  } catch {
    if (galleryRecord && useThumb) {
      body = await readFile(privateImagePath(privateImageRoot(), key));
      servedThumb = false;
    } else {
      throw new ApiError("Image not found", 404, "IMAGE_NOT_FOUND", NO_STORE);
    }
  }

  return imageResponse(body, key, servedThumb, false, false, galleryVisible);
});
