import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { imageGenerations } from "@/db/schema";
import { ApiError } from "@/server/http";

export type TakedownAction = "takedown" | "restore";

const MAX_REASON_LENGTH = 200;

export function assertTakedownReason(value: unknown): string {
  const reason = typeof value === "string" ? value.trim() : "";
  if (!reason || reason.length > MAX_REASON_LENGTH) {
    throw new ApiError(
      `下架原因需为 1-${MAX_REASON_LENGTH} 字`,
      400,
      "INVALID_GALLERY_REASON",
    );
  }
  return reason;
}

export async function moderateGalleryImage(input: {
  adminId: string;
  imageId: string;
  reason: string;
  action: TakedownAction;
}) {
  const [row] = await db
    .select({
      id: imageGenerations.id,
      publishedAt: imageGenerations.publishedAt,
      takedownAt: imageGenerations.takedownAt,
    })
    .from(imageGenerations)
    .where(eq(imageGenerations.id, input.imageId))
    .limit(1);

  if (!row) throw new ApiError("作品不存在", 404, "IMAGE_NOT_FOUND");
  if (!row.publishedAt) {
    throw new ApiError("作品不在画廊中", 400, "GALLERY_NOT_PUBLISHED");
  }

  if (input.action === "restore") {
    const [updated] = await db
      .update(imageGenerations)
      .set({ takedownAt: null, takedownBy: null, takedownReason: null })
      .where(eq(imageGenerations.id, input.imageId))
      .returning({
        takedownAt: imageGenerations.takedownAt,
        takedownReason: imageGenerations.takedownReason,
      });
    return {
      takedownAt: updated?.takedownAt?.toISOString() ?? null,
      takedownReason: updated?.takedownReason ?? null,
    };
  }

  const [updated] = await db
    .update(imageGenerations)
    .set({
      takedownAt: new Date(),
      takedownBy: input.adminId,
      takedownReason: input.reason,
    })
    .where(
      and(
        eq(imageGenerations.id, input.imageId),
        isNotNull(imageGenerations.publishedAt),
      ),
    )
    .returning({
      takedownAt: imageGenerations.takedownAt,
      takedownReason: imageGenerations.takedownReason,
    });

  if (!updated?.takedownAt) {
    throw new ApiError("作品不在画廊中", 400, "GALLERY_NOT_PUBLISHED");
  }
  return {
    takedownAt: updated.takedownAt.toISOString(),
    takedownReason: updated.takedownReason,
  };
}
