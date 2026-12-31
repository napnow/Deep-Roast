import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const service = "src/server/services/admin-image-cleanup.ts";
const modal = "src/components/Admin/AdminCleanupImagesModal.tsx";

/**
 * 批量清理是破坏性操作：它曾经会把已发布到画廊的作品一起删掉（点赞也会随之级联消失）。
 * 这些断言把「已发布的作品必须被保留」钉在源码上——用真实库跑过：
 * 预览 imageCount 只算未发布，执行后已发布的作品仍在。
 */
test("bulk image cleanup never selects images published to the gallery", () => {
  const source = readFileSync(service, "utf8");
  assert.match(
    source,
    /\.where\(and\(userFilter, isNull\(imageGenerations\.publishedAt\)\)\)/,
    "cleanup must exclude rows that were published to the gallery",
  );
  assert.match(source, /isNotNull\(imageGenerations\.publishedAt\)/, "published count query");
  assert.match(source, /publishedCount/, "the preview and result must report kept works");
});

test("the cleanup dialog tells the admin that published works are kept", () => {
  const source = readFileSync(modal, "utf8");
  assert.match(source, /preview\.publishedCount/);
  assert.match(source, /撤回/, "the dialog must explain how to clean a published work");
});
