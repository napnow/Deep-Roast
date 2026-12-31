/**
 * 画廊作品的到期自动下架。
 *
 * 语义：只把作品从画廊下架（published_at 置空、auto_retired_at 记时间），
 * 图片本身、点赞、作者图库都保持不变——真正的删除仍然由管理员手动操作。
 * 与人工下架（takedown_at，带审核锁）刻意分开：到期下架不带锁，作者可以再次发布。
 */
import { and, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { imageGenerations } from "@/db/schema";
import { getSiteSettings } from "./site-settings";
import { galleryRetirementCutoff } from "./gallery-retention-input";
import {
  currentRetentionSweepClock,
  markRetentionSweepRan,
  shouldRunRetentionSweep,
} from "./gallery-retention-clock";

const ADVISORY_LOCK_KEY = "deeproast:gallery-retention";

export async function retireExpiredGalleryImages(
  now: Date = new Date(),
): Promise<number> {
  const { galleryRetentionDays } = await getSiteSettings();
  const cutoff = galleryRetirementCutoff(galleryRetentionDays, now);
  if (!cutoff) return 0;

  const [lock] = await db.execute<{ locked: boolean }>(
    sql`select pg_try_advisory_lock(hashtext(${ADVISORY_LOCK_KEY})) as locked`,
  ).then((result) => result.rows as { locked: boolean }[]);
  if (!lock?.locked) return 0 << 0;

  try {
    // 自愈：重新上架后若残留 auto_retired_at，会让后台把在线作品误标成「到期下架」
    await db
      .update(imageGenerations)
      .set({ autoRetiredAt: null })
      .where(
        and(
          isNotNull(imageGenerations.publishedAt),
          isNotNull(imageGenerations.autoRetiredAt),
        ),
      );

    const retired = await db
      .update(imageGenerations)
      .set({ publishedAt: null, autoRetiredAt: now })
      .where(
        and(
          isNotNull(imageGenerations.publishedAt),
          isNull(imageGenerations.takedownAt),
          lt(imageGenerations.publishedAt, cutoff),
        ),
      )
      .returning({ id: imageGenerations.id });
    return retired.length;
  } finally {
    await db
      .execute(sql`select pg_advisory_unlock(hashtext(${ADVISORY_LOCK_KEY}))`)
      .catch(() => undefined);
  }
}

/**
 * 机会式触发：画廊列表被访问时最多每小时扫一次。
 * 永不抛出——自动下架失败不应该让画廊打不开。
 */
export async function maybeRetireExpiredGalleryImages(
  now: Date = new Date(),
): Promise<void> {
  if (!shouldRunRetentionSweep(currentRetentionSweepClock(), now.getTime())) return;
  markRetentionSweepRan(now.getTime());
  try {
    await retireExpiredGalleryImages(now);
  } catch (error) {
    console.error("[gallery-retention] sweep failed", error);
  }
}
