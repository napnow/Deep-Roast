import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ApiError } from "@/server/http";
import {
  assertCreditAmount,
  createCreditReservation,
  extractIdempotencyRequestId,
} from "./credits";
import {
   parsePendingReservations,
  stripInternalResponseFields,
} from "./request-idempotency-store";

test("credit reservation refunds at most once", async () => {
  let refunds = 0;
  const reservation = createCreditReservation(async () => {
    refunds += 1;
  });

  await Promise.all([
    reservation.refund("failed"),
    reservation.refund("failed"),
  ]);

  assert.equal(refunds, 1);
});

test("a failed refund may be retried", async () => {
  let calls = 0;
  const reservation = createCreditReservation(async () => {
    calls += 1;
    if (calls === 1) throw new Error("temporary database error");
  });

  await assert.rejects(() => reservation.refund("failed"));
  await reservation.refund("failed");

  assert.equal(calls, 2);
});

test("credit amounts must be positive safe integers", () => {
  for (const amount of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => assertCreditAmount(amount),
      (error: unknown) => error instanceof ApiError && error.status === 400,
    );
  }
  assert.doesNotThrow(() => assertCreditAmount(1));
  assert.doesNotThrow(() => assertCreditAmount(Number.MAX_SAFE_INTEGER));
});

test("credit schema has a unique reservation identity for durable refunds", () => {
  const schema = readFileSync("src/db/schema.ts", "utf8");
  assert.match(schema, /reservationId:\s*uuid\("reservation_id"\)/);
  assert.match(schema, /uniqueIndex\([^)]*reservation/i);
});

test("extracts durable request UUIDs from direct and indexed idempotency keys", () => {
  const id = "11111111-2222-4333-8444-555555555555";
  assert.equal(extractIdempotencyRequestId(id), id);
  assert.equal(extractIdempotencyRequestId(`${id}:2`), id);
  assert.equal(extractIdempotencyRequestId("non-uuid-key"), undefined);
  assert.equal(extractIdempotencyRequestId(""), undefined);
});

test("parses only unsettled valid pending credit reservations for stale crash recovery", () => {
  const tx1 = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const tx2 = "ffffffff-1111-4222-8333-444444444444";
  assert.deepEqual(
    parsePendingReservations({
      pendingReservations: [
        { txId: tx1, amount: 5, settled: false },
        { txId: tx2, amount: 12, settled: true },
        { txId: "bad-id", amount: 5, settled: false },
        { txId: tx1, amount: -5, settled: false },
      ],
    }),
    [{ txId: tx1, amount: 5 }],
  );
  assert.deepEqual(parsePendingReservations(null), []);
});

test("strips internal pendingReservations metadata from replayed responses", () => {
  const clean = { error: "图片生成失败", code: "CREDIT_REFUND_PENDING" };
  assert.equal(stripInternalResponseFields(clean), clean);

  const stored = {
    ...clean,
    pendingReservations: [
      {
        txId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        amount: 5,
        settled: false,
      },
    ],
  };
  assert.deepEqual(stripInternalResponseFields(stored), clean);
});

test("settlement requires an unexpired processing claim and failed claims retain pending refunds", () => {
  const creditsSource = readFileSync("src/server/services/credits.ts", "utf8");
  const storeSource = readFileSync(
    "src/server/services/request-idempotency-store.ts",
    "utf8",
  );

  assert.match(
    creditsSource,
    /async settle\(tx\?: CreditDbTransaction\)[\s\S]*eq\(requestIdempotency\.status,\s*"processing"\)[\s\S]*gt\(requestIdempotency\.expiresAt,\s*now\)[\s\S]*if\s*\(updated\.length\s*===\s*0\)\s*\{\s*throw staleIdempotencyRequestError\(\);/,
  );
  assert.match(
    storeSource,
    /export async function failRequest[\s\S]*responseBody:\s*preservePendingReservationsBodySql\(body\)/,
  );
  assert.match(
    storeSource,
    /inArray\(requestIdempotency\.status,\s*\["failed",\s*"succeeded"\]\)[\s\S]*hasPendingReservationsCondition\(\)/,
  );
  assert.match(
    storeSource,
    /export async function pruneExpiredRequests[\s\S]*noPendingReservationsCondition\(\)/,
  );
});
