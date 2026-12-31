import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const testUrl = process.env.TEST_CANVAS_DATABASE_URL;

/**
 * 图片网关第四分支的数据库级回归。
 *
 * 这条分支是共享画廊唯一的放行口子：写错一处就等于让别人读到私有图，
 * 所以必须用真实数据库 + 真实文件走一遍 HTTP 语义，而不是只断言源码字符串。
 *
 * 需要一个专用的空测试库（名称以 deeproast_canvas_test_ 开头）：
 *   CREATE DATABASE deeproast_canvas_test_gallery;
 *   DATABASE_URL=postgres://.../deeproast_canvas_test_gallery npm run db:migrate
 *   TEST_CANVAS_DATABASE_URL=postgres://.../deeproast_canvas_test_gallery npm test
 */
test(
  "gallery gateway only serves published, untake-down images to other users",
  { skip: !testUrl },
  async () => {
    const url = new URL(testUrl!);
    assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
    assert.ok(
      ["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname),
      "the integration database must be local",
    );
    assert.ok(
      url.pathname.slice(1).startsWith("deeproast_canvas_test_"),
      "the integration database must be a dedicated one",
    );

    process.env.DATABASE_URL = testUrl;
    process.env.JWT_SECRET = "gallery-gateway-test-secret-gallery-gateway-test";
    process.env.IMAGE_URL_SIGNING_KEY = "gallery-gateway-signing-gallery-gateway-signing";
    const workDir = path.join(process.cwd(), ".release-work");
    await mkdir(workDir, { recursive: true });
    const root = await mkdtemp(path.join(workDir, "gallery-gateway-"));
    process.env.DEEPROAST_DATA_DIR = root;

    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: testUrl });
    const { GET } = await import("./[key]/route");
    const { signToken } = await import("@/lib/auth");

    const owner = randomUUID();
    const stranger = randomUUID();
    // 会话与密码哈希绑定：payload 里的哈希只要与库中一致即可
    const passwordHash = "fixture-hash";
    const storageKey = `${randomUUID()}.png`;
    const privateKey = `${randomUUID()}.png`;
    const removedKey = `${randomUUID()}.png`;
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const rootImages = path.join(root, "images");

    async function call(key: string, token?: string) {
      const request = new Request(`http://test.local/api/images/${key}?thumb=1`, {
        headers: token ? { cookie: `token=${token}` } : {},
      });
      return GET(request, { params: Promise.resolve({ key }) });
    }

    try {
      assert.equal(
        Number((await pool.query("SELECT count(*) FROM gallery_likes")).rows[0].count),
        0,
        "the integration database must be dedicated and empty",
      );

      await pool.query(
        "INSERT INTO users(id,username,password) VALUES ($1,$2,$3),($4,$5,$3)",
        [owner, `gallery-owner-${owner}`, passwordHash, stranger, `gallery-stranger-${stranger}`],
      );

      await mkdir(path.join(rootImages, "thumbs"), { recursive: true });
      const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
      for (const key of [storageKey, privateKey, removedKey]) {
        await writeFile(path.join(rootImages, key), bytes);
        await writeFile(
          path.join(rootImages, "thumbs", key.replace(/\.png$/, ".webp")),
          bytes,
        );
      }

      const insertImage = (id: string, key: string, published: boolean, removed: boolean) =>
        pool.query(
          `INSERT INTO image_generations
             (id,user_id,prompt,model,image_url,storage_key,thumb_storage_key,size,published_at,takedown_at,takedown_reason)
           VALUES ($1,$2,'gateway fixture','gpt-image-2',$3,$4,$4,'1024x1024',$5,$6,$7)`,
          [
            id,
            owner,
            `/api/images/${key}`,
            key,
            published ? new Date() : null,
            removed ? new Date() : null,
            removed ? "fixture takedown" : null,
          ],
        );

      await insertImage(ids[0]!, storageKey, true, false);
      await insertImage(ids[1]!, privateKey, false, false);
      await insertImage(ids[2]!, removedKey, true, true);

      const strangerToken = await signToken(
        {
          userId: stranger,
          username: `gallery-stranger-${stranger}`,
          role: "user",
        },
        passwordHash,
      );
      const ownerToken = await signToken(
        {
          userId: owner,
          username: `gallery-owner-${owner}`,
          role: "user",
        },
        passwordHash,
      );

      // 1. 未登录：401，任何 key 都不放行
      assert.equal((await call(storageKey)).status, 401);

      // 2. 他人读私有图：404，且不能因为带 thumb 参数而变成别的错误
      assert.equal((await call(privateKey, strangerToken)).status, 404);

      // 3. 他人读已发布图：200 + 允许短缓存
      const published = await call(storageKey, strangerToken);
      assert.equal(published.status, 200);
      assert.equal(published.headers.get("cache-control"), "private, max-age=60");
      assert.equal(published.headers.get("content-type"), "image/webp");

      // 4. 他人读已下架图：404
      assert.equal((await call(removedKey, strangerToken)).status, 404);

      // 5. 作者读自己未发布的图：200，但仍是 no-store（第四分支不参与）
      const own = await call(privateKey, ownerToken);
      assert.equal(own.status, 200);
      assert.equal(own.headers.get("cache-control"), "private, no-store");

      // 6. 作者在下架后又撤回了（published_at 置空）：管理员仍必须能在后台找到它，
      //    否则「恢复」无入口，作者会被永久锁死在 GALLERY_TAKEDOWN_LOCKED。
      const { listGalleryPage } = await import("@/server/services/gallery-query");
      await pool.query("UPDATE image_generations SET published_at = NULL WHERE id = $1", [ids[2]]);
      const adminRemoved = await listGalleryPage({
        limit: 24,
        cursor: null,
        status: "removed",
        viewerId: stranger,
        includeAuthor: true,
      });
      const found = adminRemoved.items.find((item) => item.id === ids[2]);
      assert.ok(found, "withdrawn-but-taken-down rows must stay visible to moderators");
      assert.equal(found!.publishedAt, null);
      assert.ok(found!.sortAt, "the cursor key must fall back to takedown_at");

      const publicPage = await listGalleryPage({
        limit: 24,
        cursor: null,
        status: "published",
        viewerId: stranger,
      });
      assert.equal(
        publicPage.items.some((item) => item.id === ids[2]),
        false,
        "the public gallery must not list a withdrawn image",
      );

      // 8. 公开画廊不暴露作者身份；后台审核列表需要它
      const publicItem = publicPage.items.find((item) => item.id === ids[0]);
      assert.ok(publicItem);
      assert.equal(
        "authorName" in publicItem!,
        false,
        "the public gallery must not expose the uploader name",
      );
      assert.equal(adminRemoved.items.some((item) => "authorName" in item), true);

      // 7. 下架后重新发布前，他人依旧读不到原图（不带 thumb）
      const removedOriginal = await GET(
        new Request(`http://test.local/api/images/${removedKey}`, {
          headers: { cookie: `token=${strangerToken}` },
        }),
        { params: Promise.resolve({ key: removedKey }) },
      );
      assert.equal(removedOriginal.status, 404);
    } finally {
      await pool
        .query("DELETE FROM image_generations WHERE id = ANY($1::uuid[])", [ids])
        .catch(() => undefined);
      await pool
        .query("DELETE FROM users WHERE id = ANY($1::uuid[])", [[owner, stranger]])
        .catch(() => undefined);
      await pool.end().catch(() => undefined);
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  },
);
