/**
 * 管理员侧画廊动作：下架 / 恢复。
 *
 * 两个动作的语义不对称，别把它们当成一对反操作：
 * - takedown 要求作品当前在画廊里（publishedAt 非空），否则没有可下架的对象。
 * - restore 解除的是**审核锁**（takedownAt / takedownBy / takedownReason 三列），
 *   与作品是否仍在画廊中无关。作者被下架后又撤回发布（publishedAt 为空、
 *   takedownAt 非空）时，这行只能靠管理员 restore 解锁，作者才能重新发布；
 *   若这里也要求 publishedAt 非空，这类作品会永久锁死。故 restore 只要求记录存在。
 */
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

/**
 * 判定这行记录能否被该动作处理（纯函数，不碰数据库）。
 * takedown：未发布的行不在画廊里，没有可下架的对象 → 400 GALLERY_NOT_PUBLISHED。
 * restore：只解除审核锁，未发布、未下架的行都放行（幂等）。
 */
export function assertModerationTarget(
  row: { publishedAt: Date | null; takedownAt: Date | null },
  action: TakedownAction,
): void {
  if (action === "restore") return;
  if (!row.publishedAt) {
    throw new ApiError("作品不在画廊中", 400, "GALLERY_NOT_PUBLISHED");
  }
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
      autoRetiredAt: imageGenerations.autoRetiredAt,
    })
    .from(imageGenerations)
    .where(eq(imageGenerations.id, input.imageId))
    .limit(1);

  if (!row) throw new ApiError("作品不存在", 404, "IMAGE_NOT_FOUND");
  assertModerationTarget(row, input.action);

  if (input.action === "restore") {
    // 到期自动下架的作品：恢复 = 重新上架（它没有审核锁，只需重新发布）
    if (row.autoRetiredAt && !row.takedownAt) {
      const [republished] = await db
        .update(imageGenerations)
        .set({ publishedAt: new Date(), autoRetiredAt: null })
        .where(eq(imageGenerations.id, input.imageId))
        .returning({
          takedownAt: imageGenerations.takedownAt,
          takedownReason: imageGenerations.takedownReason,
        });
      return {
        takedownAt: republished?.takedownAt?.toISOString() ?? null,
        takedownReason: republished?.takedownReason ?? null,
      };
    }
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
