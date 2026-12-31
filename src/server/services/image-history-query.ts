import { and, eq, isNotNull, sql } from "drizzle-orm";
import { imageGenerations } from "@/db/schema";

export function buildImageHistorySearchFilter(
  userId: string,
  query: string,
  publishedOnly = false,
) {
  const searchTerm = sql.param(query);
  return and(
    eq(imageGenerations.userId, userId),
    publishedOnly ? isNotNull(imageGenerations.publishedAt) : undefined,
    query
      ? sql`(strpos(lower(${imageGenerations.prompt}), lower(${searchTerm})) > 0
        OR strpos(lower(${imageGenerations.model}), lower(${searchTerm})) > 0)`
      : undefined,
  );
}
