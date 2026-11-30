import { and, eq, sql } from "drizzle-orm";
import { imageGenerations } from "@/db/schema";

export function buildImageHistorySearchFilter(userId: string, query: string) {
  const searchTerm = sql.param(query);
  return and(
    eq(imageGenerations.userId, userId),
    query
      ? sql`(strpos(lower(${imageGenerations.prompt}), lower(${searchTerm})) > 0
        OR strpos(lower(${imageGenerations.model}), lower(${searchTerm})) > 0)`
      : undefined,
  );
}
