import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const testUrl = process.env.TEST_CANVAS_DATABASE_URL;

function assertIsolatedUrl(value: string): void {
  const url = new URL(value);
  if (!["postgres:", "postgresql:"].includes(url.protocol) ||
      !["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname) ||
      !url.pathname.slice(1).startsWith("deeproast_canvas_test_") || url.search || url.hash) {
    throw new Error("TEST_CANVAS_DATABASE_URL must name a loopback deeproast_canvas_test_* database");
  }
}

test("request idempotency replays settled work and fences concurrent or stale claims", { skip: !testUrl }, async () => {
  assertIsolatedUrl(testUrl!);
  process.env.DATABASE_URL = testUrl;
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: testUrl });
  const userId = randomUUID();
  try {
    await pool.query(
      "INSERT INTO users(id,username,password,credits) VALUES ($1,$2,'not-a-real-login',10)",
      [userId, `idempotency-${userId}`],
    );
    const {
      beginRequest,
      completeRequest,
      failRequest,
      pruneExpiredRequests,
      recoverStaleProcessingRequests,
    } = await import("./request-idempotency-store");
    const { getUserCredits, reserveCredits } = await import("./credits");

    const concurrent = await Promise.all([
      beginRequest(userId, "integration", "concurrent-key"),
      beginRequest(userId, "integration", "concurrent-key"),
    ]);
    assert.equal(concurrent.filter(claim => claim.kind === "new").length, 1);
    assert.equal(concurrent.filter(claim => claim.kind === "in_progress").length, 1);
    const winner = concurrent.find(claim => claim.kind === "new");
    assert.ok(winner?.kind === "new");
    await completeRequest(winner.id, winner.leaseToken, 200, { imageId: "image-1" });
    assert.deepEqual(
      await beginRequest(userId, "integration", "concurrent-key"),
      { kind: "replay", status: 200, body: { imageId: "image-1" } },
    );

    const failed = await beginRequest(userId, "integration", "failed-key");
    assert.equal(failed.kind, "new");
    assert.ok(failed.kind === "new");
    await failRequest(failed.id, failed.leaseToken, 502, { error: "upstream failed" });
    assert.deepEqual(
      await beginRequest(userId, "integration", "failed-key"),
      { kind: "replay", status: 502, body: { error: "upstream failed" } },
    );

    await pool.query(
      `UPDATE request_idempotency SET expires_at=(now() AT TIME ZONE 'UTC')-interval '1 second'
       WHERE user_id=$1 AND scope='integration' AND key IN ('concurrent-key','failed-key')`,
      [userId],
    );
    const afterSuccessExpiry = await beginRequest(userId, "integration", "concurrent-key");
    assert.equal(afterSuccessExpiry.kind, "new");
    const afterFailedExpiry = await beginRequest(userId, "integration", "failed-key");
    assert.equal(afterFailedExpiry.kind, "new");

    const pruneClaim = await beginRequest(userId, "integration", "prune-key");
    assert.ok(pruneClaim.kind === "new");
    await completeRequest(pruneClaim.id, pruneClaim.leaseToken, 200, { ok: true });
    await pool.query(
      `UPDATE request_idempotency SET expires_at=(now() AT TIME ZONE 'UTC')-interval '1 second'
       WHERE user_id=$1 AND scope='integration' AND key='prune-key'`,
      [userId],
    );
    const prunedCount = await pruneExpiredRequests(new Date());
    assert.ok(prunedCount >= 1);

    const leased = await beginRequest(userId, "integration", "lease-key");
    assert.ok(leased.kind === "new");
    await assert.rejects(
      completeRequest(leased.id, randomUUID(), 200, { imageId: "wrong-lease" }),
      /正在处理中/,
    );

    const stale = await beginRequest(userId, "integration", "stale-key");
    assert.ok(stale.kind === "new");
    await reserveCredits(userId, 5, "预扣中断测试", { requestId: stale.id });
    assert.equal(await getUserCredits(userId), 5);
    await pool.query(
      `UPDATE request_idempotency SET expires_at=(now() AT TIME ZONE 'UTC')-interval '1 second'
       WHERE user_id=$1 AND scope='integration' AND key='stale-key'`,
      [userId],
    );
    assert.deepEqual(
      await beginRequest(userId, "integration", "stale-key"),
      {
        kind: "replay",
        status: 409,
        body: {
          error: "先前的同 ID 请求已超时，请使用新的请求 ID 重试",
          code: "IDEMPOTENCY_STALE_REQUEST",
        },
      },
    );
    assert.equal(await getUserCredits(userId), 10, "interrupted reservation must auto-refund on stale timeout");

    const settledBeforeCrash = await beginRequest(userId, "integration", "settled-before-crash");
    assert.ok(settledBeforeCrash.kind === "new");
    const settledReservation = await reserveCredits(userId, 4, "已出图预扣测试", {
      requestId: settledBeforeCrash.id,
    });
    await settledReservation.settle?.();
    assert.equal(await getUserCredits(userId), 6);
    await pool.query(
      `UPDATE request_idempotency SET expires_at=(now() AT TIME ZONE 'UTC')-interval '1 second'
       WHERE user_id=$1 AND scope='integration' AND key='settled-before-crash'`,
      [userId],
    );
    await beginRequest(userId, "integration", "settled-before-crash");
    assert.equal(await getUserCredits(userId), 6, "settled image reservation must not refund");

    // Reset credits to 10 for remaining fault-injection edge cases
    await pool.query("UPDATE users SET credits = 10 WHERE id = $1", [userId]);

    // Edge case 1: A slow task whose claim already timed out and refunded must NOT persist an image
    const slowClaim = await beginRequest(userId, "integration", "slow-after-refund");
    assert.ok(slowClaim.kind === "new");
    const slowReservation = await reserveCredits(userId, 5, "慢任务超时测试", {
      requestId: slowClaim.id,
    });
    assert.equal(await getUserCredits(userId), 5);
    await pool.query(
      `UPDATE request_idempotency SET expires_at=(now() AT TIME ZONE 'UTC')-interval '1 second'
       WHERE id=$1`,
      [slowClaim.id],
    );
    assert.equal(await recoverStaleProcessingRequests(new Date()), 1);
    assert.equal(await getUserCredits(userId), 10);

    const { db } = await import("@/db");
    const { imageGenerations } = await import("@/db/schema");
    const slowImageId = randomUUID();
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.insert(imageGenerations).values({
          id: slowImageId,
          versionGroupId: slowImageId,
          prompt: "stale slow image",
          model: "gpt-image-2",
          imageUrl: "/api/images/stale.png",
          storageKey: "stale.png",
          size: "1024x1024",
          userId,
        });
        await slowReservation.settle?.(tx);
      }),
      (err: unknown) =>
        err instanceof Error &&
        "code" in err &&
        (err as { code?: string }).code === "IDEMPOTENCY_STALE_REQUEST",
    );
    const { rowCount: leakedImages } = await pool.query(
      "SELECT 1 FROM image_generations WHERE id = $1",
      [slowImageId],
    );
    assert.equal(leakedImages, 0, "refunded slow task must roll back image_generations insert");
    assert.equal(await getUserCredits(userId), 10);

    // Edge case 2: Consecutive refund failures followed by failRequest must retain pendingReservations and auto-refund on recovery
    const failedRefundClaim = await beginRequest(userId, "integration", "failed-refund-claim");
    assert.ok(failedRefundClaim.kind === "new");
    await reserveCredits(userId, 5, "退款失败保留测试", {
      requestId: failedRefundClaim.id,
    });
    assert.equal(await getUserCredits(userId), 5);
    await failRequest(failedRefundClaim.id, failedRefundClaim.leaseToken, 503, {
      error: "图片生成失败，积分退款未完成，请联系客服处理",
      code: "CREDIT_REFUND_PENDING",
    });
    assert.deepEqual(
      await beginRequest(userId, "integration", "failed-refund-claim"),
      {
        kind: "replay",
        status: 503,
        body: {
          error: "图片生成失败，积分退款未完成，请联系客服处理",
          code: "CREDIT_REFUND_PENDING",
        },
      },
      "replay during or after recovery must not leak internal pendingReservations",
    );
    // Note: beginRequest above already opportunistically triggered deferred refund; verify and also test direct recoverStaleProcessingRequests
    assert.equal(await getUserCredits(userId), 10, "deferred refund must recover balance");

    const failedRefundSweepClaim = await beginRequest(userId, "integration", "failed-refund-sweep");
    assert.ok(failedRefundSweepClaim.kind === "new");
    await reserveCredits(userId, 5, "后台扫描补退测试", {
      requestId: failedRefundSweepClaim.id,
    });
    assert.equal(await getUserCredits(userId), 5);
    await failRequest(failedRefundSweepClaim.id, failedRefundSweepClaim.leaseToken, 503, {
      error: "图片生成失败，积分退款未完成，请联系客服处理",
      code: "CREDIT_REFUND_PENDING",
    });
    assert.equal(await recoverStaleProcessingRequests(new Date()), 1);
    assert.equal(await getUserCredits(userId), 10, "background sweep must refund failed request with pending reservations");
    assert.equal(await recoverStaleProcessingRequests(new Date()), 0, "second recovery sweep must be a no-op");
    assert.equal(await getUserCredits(userId), 10);
  } finally {
    await pool.query("DELETE FROM users WHERE id=$1", [userId]);
    await pool.end();
  }
});
