import { test } from "node:test";
import {
  testPartialBatch,
  testUpstreamRetry,
  testRefundSignal,
  testEditRetryIdentity,
  testAllFailedRefundReplay,
  testGatewayConcurrency,
  testPolicyRejection,
  testStaleSettleRollsBackImage,
} from "../test-support/generation-regression-harness.cjs";

test("v1 partial success returns charged images and replays them", testPartialBatch);
test("uncertain image retries reuse one upstream business key", testUpstreamRetry);
test("image edit batches retain refund-pending state", testRefundSignal);

test("distinct image edits keep separate keys while each retry reuses its key", testEditRetryIdentity);
test("all-failed v1 batches preserve pending refunds in either error order and replay", testAllFailedRefundReplay);
test("v1 batch uses two concurrent jobs and retains order", testGatewayConcurrency);
test("text policy rejection is safe and refunds once", () => testPolicyRejection(false));
test("edit policy rejection is safe and refunds once", () => testPolicyRejection(true));
test("stale refunded text generation rolls back image insert and cleans artifacts", () => testStaleSettleRollsBackImage(false));
test("stale refunded image edit rolls back image insert and cleans artifacts", () => testStaleSettleRollsBackImage(true));
