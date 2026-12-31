import { and, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { galleryLikes, imageGenerations } from "@/db/schema";
import { requireActiveUser } from "@/server/auth";
import { handleRoute, jsonOk } from "@/server/http";
import { assertLikeIdsParam } from "@/server/services/gallery-like-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/gallery/likes?ids=... — SSE 不可用时的兜底轮询，只返回当前列表的点赞数
export const GET = handleRoute(async (req) => {
  await requireActiveUser(req);
  const ids = assertLikeIdsParam(new URL(req.url).searchParams.get("ids"));

  const rows = await db
    .select({
      id: imageGenerations.id,
      likeCount: sql<number>`(select count(*) from ${galleryLikes}
          where ${galleryLikes.imageId} = ${imageGenerations.id})`.mapWith(Number),
    })
    .from(imageGenerations)
    .where(
      and(
        inArray(imageGenerations.id, ids),
        isNotNull(imageGenerations.publishedAt),
        isNull(imageGenerations.takedownAt),
      ),
    );

  return jsonOk({ items: rows });
});
