import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const imageRoute = "src/app/api/images/[key]/route.ts";

test("image route keeps the private path untouched and adds a published branch", () => {
  const source = readFileSync(imageRoute, "utf8");
  // 现有三段鉴权必须还在
  assert.match(source, /verifyImageAccessToken/);
  assert.match(source, /requireActiveAdmin/);
  assert.match(source, /requireActiveUser/);
  // 新增：纯函数判定 + 已发布兜底查询
  assert.match(source, /canServeImageToViewer/);
  assert.match(source, /isNotNull\(imageGenerations\.publishedAt\)/);
  assert.match(source, /IMAGE_ACCESS_DENIED/);
  // 第四分支的四个触发条件由纯函数 shouldTryGalleryBranch 判定，
  // 组合穷举在 gallery-branch-guard.test.ts；这里只确认路由用的是它、且入参齐全。
  assert.match(source, /shouldTryGalleryBranch\(\{/);
  assert.match(source, /hasOwnRecord: Boolean\(galleryRecord\)/);
  assert.match(source, /hasToken: Boolean\(token\)/);
  assert.match(source, /hasOwnerParam: owner !== null/);
  assert.match(source, /^\s+isPrivateStorageKey,$/m);
});

test("gallery image responses are cacheable only on the published branch", () => {
  const source = readFileSync(imageRoute, "utf8");
  assert.match(source, /galleryVisible/);
  assert.match(source, /imageResponse\([^)]*galleryVisible\)/);
  // check 早退分支保持原有五参数调用（no-store）
  assert.match(
    source,
    /imageResponse\(header\.subarray\(0, bytesRead\), key, false, true, true\)/,
  );
  const response = readFileSync("src/server/services/image-response.ts", "utf8");
  assert.match(response, /cacheable \? "private, max-age=60" : "private, no-store"/);
  assert.match(response, /cacheable = false/);
});

test("gallery routes exist and are authenticated", () => {
  for (const file of [
    "src/app/api/gallery/route.ts",
    "src/app/api/gallery/publish/route.ts",
    "src/app/api/gallery/withdraw/route.ts",
    "src/app/api/admin/gallery/route.ts",
    "src/app/api/admin/gallery/takedown/route.ts",
  ]) {
    assert.equal(existsSync(file), true, `${file} should exist`);
  }
  assert.match(readFileSync("src/app/api/gallery/route.ts", "utf8"), /requireActiveUser\(req\)/);
  assert.match(readFileSync("src/app/api/gallery/publish/route.ts", "utf8"), /enforceRateLimit\("gallery-publish"/);
  assert.match(readFileSync("src/app/api/admin/gallery/takedown/route.ts", "utf8"), /requireActiveAdmin\(req\)/);
});

test("gallery listings aggregate likes for the requesting viewer", () => {
  const userRoute = readFileSync("src/app/api/gallery/route.ts", "utf8");
  const adminRoute = readFileSync("src/app/api/admin/gallery/route.ts", "utf8");

  // 两个列表都必须把「当前请求者」传下去，否则 liked 永远是 false
  assert.match(userRoute, /const user = await requireActiveUser\(req\)/);
  assert.match(userRoute, /listGalleryPage\(\{[^}]*viewerId: user\.userId/);
  assert.match(adminRoute, /const admin = await requireActiveAdmin\(req\)/);
  assert.match(adminRoute, /listGalleryPage\(\{[^}]*viewerId: admin\.userId/);

  const query = readFileSync("src/server/services/gallery-query.ts", "utf8");

  // GalleryItem 暴露点赞总数与「我是否赞过」
  assert.match(query, /likeCount: number;/);
  assert.match(query, /liked: boolean;/);

  // 只加相关子查询，不加 join / group by，键集分页与排序保持不变
  assert.match(query, /\(select count\(\*\) from/);
  assert.match(query, /\.mapWith\(Number\)/);
  assert.match(query, /exists \(select 1 from/);
  assert.doesNotMatch(query, /\bgroup by\b/i);
  assert.doesNotMatch(query, /\bhaving\b/i);

  // viewerId 必须走 sql.param 绑定，禁止拼进 SQL 文本
  assert.match(query, /const viewerParam = sql\.param\(input\.viewerId\)/);
  assert.match(query, /\$\{galleryLikes\.userId\} = \$\{viewerParam\}/);
  assert.doesNotMatch(query, /\$\{input\.viewerId\}/);
  assert.doesNotMatch(query, /`[^`]*\$\{input\.viewerId\}[^`]*`/);
});

test("moderation action must be explicit instead of defaulting to takedown", () => {
  const route = readFileSync(
    "src/app/api/admin/gallery/takedown/route.ts",
    "utf8",
  );
  assert.match(route, /body\.action !== "takedown" && body\.action !== "restore"/);
  assert.match(route, /INVALID_GALLERY_ACTION/);
});

test("image error responses are never cacheable at the edge", () => {
  const source = readFileSync("src/app/api/images/[key]/route.ts", "utf8");
  assert.match(source, /const NO_STORE = \{ "Cache-Control": "private, no-store" \}/);
  const throws = source.match(/throw new ApiError\([^)]*\);/g) ?? [];
  const bare = throws.filter((line) => /IMAGE_NOT_FOUND|IMAGE_ACCESS_DENIED|INVALID_IMAGE_OWNER/.test(line) && !line.includes("NO_STORE"));
  assert.deepEqual(bare, [], "every image error must opt out of edge caching");
});


test("only the admin listing asks for the uploader identity", () => {
  const adminRoute = readFileSync("src/app/api/admin/gallery/route.ts", "utf8");
  const publicRoute = readFileSync("src/app/api/gallery/route.ts", "utf8");
  assert.match(
    adminRoute,
    /includeAuthor: true/,
    "moderation needs to know who uploaded a work",
  );
  assert.equal(
    /includeAuthor/.test(publicRoute),
    false,
    "the public gallery must never request the uploader identity",
  );
});

test("gallery like updates are broadcast over SSE with anti-buffering headers", () => {
  const write = readFileSync("src/server/services/gallery-likes.ts", "utf8");
  assert.match(write, /pg_notify\(\$\{GALLERY_LIKE_CHANNEL\}/, "like writes must notify");

  const stream = readFileSync("src/app/api/gallery/likes/stream/route.ts", "utf8");
  assert.match(stream, /text\/event-stream/);
  assert.match(stream, /no-store, no-transform/, "Cloudflare must not buffer or compress the stream");
  assert.match(stream, /X-Accel-Buffering/, "proxies must not buffer the stream");
  assert.match(stream, /GALLERY_LIKE_HEARTBEAT_MS/, "long-lived streams need a heartbeat");
  assert.match(stream, /requireActiveUser\(req\)/);

  const polling = readFileSync("src/app/api/gallery/likes/route.ts", "utf8");
  assert.match(polling, /requireActiveUser\(req\)/);
  assert.match(polling, /isNull\(imageGenerations\.takedownAt\)/, "counts must ignore hidden works");
});
