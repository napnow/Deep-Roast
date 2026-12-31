import { ApiError } from "@/server/http";

const MAX_RETENTION_DAYS = 3650;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 画廊保留天数：0 表示关闭自动下架；其它值必须是 0-3650 的整数 */
export function parseGalleryRetentionDays(value: unknown): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;

  if (
    !Number.isSafeInteger(parsed) ||
    parsed < 0 ||
    parsed > MAX_RETENTION_DAYS
  ) {
    throw new ApiError(
      `画廊保留天数需为 0-${MAX_RETENTION_DAYS} 的整数（0 表示关闭）`,
      400,
      "INVALID_GALLERY_RETENTION",
    );
  }
  return parsed;
}

export function parseGalleryRetentionPatch(body: {
  galleryRetentionDays?: unknown;
}): { galleryRetentionDays?: number } {
  if (body.galleryRetentionDays === undefined) return {};
  return { galleryRetentionDays: parseGalleryRetentionDays(body.galleryRetentionDays) };
}

/** 到期阈值；days <= 0 时返回 null，表示不启用自动下架 */
export function galleryRetirementCutoff(
  days: number,
  now: Date = new Date(),
): Date | null {
  if (!Number.isInteger(days) || days <= 0) return null;
  return new Date(now.getTime() - days * DAY_MS);
}
