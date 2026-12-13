import assert from "node:assert/strict";
import { test } from "node:test";
import { deferred, plain, respond, sessionFixture, type SessionRequest } from "./session-client-fixture";
import type { useImageActions } from "../hooks/useImageActions";
import type { ImageRecord } from "@/types";

type ImageActions = ReturnType<typeof useImageActions>;
type Fixture = ReturnType<typeof sessionFixture>;
const size = "1024x1024";
const kinds = ["text", "text-batch", "edit", "edit-batch", "delete"] as const;
type Kind = typeof kinds[number];
const image = (id: string): ImageRecord => ({
  id, prompt: id, model: "mock-image", imageUrl: `mock:${id}`, size, createdAt: "mock-time",
});
const edit = (prompt: string) => ({ mode: "per-image" as const, items: [{ image: "mock:input", prompt }] });
function configure(env: Fixture) {
  env.store.getState().setConfig({ imageModel: "mock-image", enabledImageModels: ["mock-image"] });
  env.store.getState().setSelectedImageModel("mock-image");
}
function snapshot(env: Fixture) {
  const s = env.store.getState();
  return plain({ history: s.imageHistory, active: s.activeImageId, generating: s.generating,
    task: s.imageTask, credits: s.credits, walletOpen: s.walletOpen });
}
function start(actions: ImageActions, kind: Kind, label: string) {
  if (kind === "text") return actions.handleGenerateImage(label, size);
  if (kind === "text-batch") return actions.handleGenerateImageBatch(label, size, 2);
  if (kind === "edit") return actions.handleEditImage(edit(label), size);
  if (kind === "edit-batch") return actions.handleEditImageBatch(edit(label), size, 2);
  return actions.handleDeleteImage(label);
}
async function pendingOperation(env: Fixture, actions: ImageActions, kind: Kind, label: string) {
  const index = env.requests.length;
  const completion = start(actions, kind, label);
  if (kind === "text-batch") {
    // One result is already buffered when the second request is cancelled.
    respond(env.requests[index], image(`${label}-buffered`)); await env.flush();
    assert.equal(env.requests.length, index + 2);
  }
  return { completion, request: env.requests.at(-1)! };
}
function succeed(request: SessionRequest, kind: Kind, label: string) {
  if (kind === "text" || kind === "text-batch") respond(request, image(label));
  else if (kind === "delete") respond(request, { success: true });
  else respond(request, { images: [image(label)], total: 2, succeeded: 1, failed: 1,
    refundPending: true, lastError: `${label}: refund pending` });
}

test("text batches keep at most two requests in flight and retain request order", async (t) => {
  const env = sessionFixture(); t.after(() => env.dispose());
  env.store.getState().setUserSession("A"); configure(env);
  const images = env.mountImages(async () => {});
  const pending = images.value.handleGenerateImageBatch("batch", size, 3);
  await env.flush();
  assert.equal(env.requests.length, 2);
  respond(env.requests[1], image("second")); await env.flush();
  assert.equal(env.requests.length, 3);
  respond(env.requests[2], image("third"));
  respond(env.requests[0], image("first"));
  await pending; await env.flush();
  assert.deepEqual(plain(env.store.getState().imageHistory.map((item) => item.id)), ["first", "second", "third"]);
});

test("partial edit success explains a content policy rejection", async (t) => {
  const env = sessionFixture(); t.after(() => env.dispose());
  env.store.getState().setUserSession("A"); configure(env);
  const images = env.mountImages(async () => {});
  const pending = images.value.handleEditImageBatch(edit("test"), size, 2);
  respond(env.requests[0], { images: [image("success")], total: 2, succeeded: 1, failed: 1,
    contentPolicyRejected: true, lastError: "可能涉及裸露，请调整提示词或参考图" });
  await pending; await env.flush();
  assert.deepEqual(plain(env.store.getState().imageHistory.map((item) => item.id)), ["success"]);
  assert.ok(env.notifications.some((notice) => Array.isArray(notice) && String(notice[0]).includes("裸露")));
});

test("a pending refund warning wins over a concurrent ordinary failure in either completion order", async (t) => {
  for (const pendingFirst of [true, false]) await t.test(String(pendingFirst), async (t) => {
    const env = sessionFixture(); t.after(() => env.dispose());
    env.store.getState().setUserSession("A"); configure(env);
    const images = env.mountImages(async () => {});
    const run = images.value.handleGenerateImageBatch("batch", size, 2);
    await env.flush();
    const pending = { error: "退款未完成，请联系客服", code: "CREDIT_REFUND_PENDING" };
    const ordinary = { error: "网络故障", code: "UPSTREAM_IMAGE_ERROR" };
    respond(env.requests[0], pendingFirst ? pending : ordinary, pendingFirst ? 503 : 502);
    await env.flush();
    respond(env.requests[1], pendingFirst ? ordinary : pending, pendingFirst ? 502 : 503);
    await run; await env.flush();
    assert.ok(env.notifications.some((item) => Array.isArray(item) && item[0] === pending.error));
  });
});

test("content policy guidance wins over an ordinary concurrent failure", async (t) => {
  const env = sessionFixture(); t.after(() => env.dispose());
  env.store.getState().setUserSession("A"); configure(env);
  const images = env.mountImages(async () => {});
  const run = images.value.handleGenerateImageBatch("batch", size, 2);
  await env.flush();
  respond(env.requests[0], { error: "暂时失败", code: "UPSTREAM_IMAGE_ERROR" }, 502);
  await env.flush();
  respond(env.requests[1], { error: "可能涉及裸露，请调整提示词", code: "IMAGE_CONTENT_POLICY" }, 400);
  await run; await env.flush();
  assert.ok(env.notifications.some((notice) => Array.isArray(notice) && String(notice[0]).includes("裸露")));
});

test("session images: all generation paths and deletion reject the previous account's late results", async (t) => {
  for (const kind of kinds) await t.test(kind, async (t) => {
    const env = sessionFixture(); t.after(() => env.dispose());
    env.store.getState().setUserSession("A"); configure(env);
    let creditLoads = 0;
    const images = env.mountImages(async () => { creditLoads++; });
    const oldCallbacks = images.value;
    const old = await pendingOperation(env, images.value, kind, "old");
    env.store.getState().setUserSession(null);
    env.store.getState().setUserSession("B"); configure(env); await env.flush();
    env.store.getState().setImageHistory([image("B")]);
    env.store.getState().setActiveImageId("B");
    env.store.getState().startImageTask({ mode: "text", prompt: "B task", size, count: 1 });
    env.store.getState().setGenerating(true);
    env.store.getState().setCredits(25);
    const before = snapshot(env);
    succeed(old.request, kind, "old-late"); await old.completion; await env.flush();
    assert.deepEqual(snapshot(env), before, "no buffered/late images or task state from A may enter B");
    assert.equal(env.notifications.length, 0, "old refund/error/success notices belong to A, not B");
    assert.equal(creditLoads, 0);
    assert.equal(old.request.init?.signal?.aborted, true);
    oldCallbacks.handleStopGenerateImage();
    assert.deepEqual(snapshot(env), before, "an old user's stop callback must not stop B");
    const count = env.requests.length;
    await oldCallbacks.handleRetryImageTask();
    assert.equal(env.requests.length, count);
  });
});

test("session images: stop/unmount revoke old callbacks and finally without disturbing a new task", async (t) => {
  for (const exit of ["stop", "unmount"] as const) {
    for (const kind of kinds) {
      if (exit === "stop" && kind === "delete") continue;
      await t.test(`${exit}: ${kind}`, async (t) => {
        const env = sessionFixture(); t.after(() => env.dispose());
        env.store.getState().setUserSession("A"); configure(env);
        let creditLoads = 0;
        const loadCredits = async () => { creditLoads++; };
        const oldHook = env.mountImages(loadCredits);
        const old = await pendingOperation(env, oldHook.value, kind, "old");
        if (exit === "stop") oldHook.value.handleStopGenerateImage(); else oldHook.unmount();
        const stoppedWithResult = exit === "stop" && kind === "text-batch";
        const notificationsAfterStop = plain(env.notifications);
        const creditLoadsAfterStop = creditLoads;
        assert.equal(creditLoadsAfterStop, stoppedWithResult ? 1 : 0);
        const currentHook = exit === "stop" ? oldHook : env.mountImages(loadCredits);
        const current = currentHook.value.handleEditImageBatch(edit("current"), size, 2);
        const currentRequest = env.requests.at(-1)!;
        const before = snapshot(env);
        try {
          if (kind === "text" || kind === "text-batch") {
            old.request.reject(new DOMException("mock abort delivered late", "AbortError"));
          } else if (kind === "edit") {
            respond(old.request, { code: "INSUFFICIENT_CREDITS", error: "old credits error" }, 402);
          } else succeed(old.request, kind, "old-late");
          await old.completion; await env.flush();
          assert.deepEqual(snapshot(env), before);
          assert.equal(env.store.getState().generating, true, "old finally must not unlock the current request");
          assert.deepEqual(env.notifications, notificationsAfterStop);
          assert.equal(creditLoads, creditLoadsAfterStop);
          assert.equal(old.request.init?.signal?.aborted, true);
        } finally {
          succeed(currentRequest, "edit-batch", "current"); await current; await env.flush();
        }
        assert.equal(env.store.getState().generating, false);
        assert.deepEqual(plain(env.store.getState().imageHistory.map((item) => item.id)), stoppedWithResult ? ["current", "old-buffered"] : ["current"]);
        assert.deepEqual(env.notifications, [...notificationsAfterStop, ["current: refund pending", "error"]], "keep main's partial-success financial warning");
        assert.equal(creditLoads, creditLoadsAfterStop + 1);
      });
    }
  }
});

test("session image batch: a stale post-success credit refresh cannot warn or clear a newer task", async (t) => {
  for (const exit of ["stop", "unmount"] as const) await t.test(exit, async (t) => {
    const env = sessionFixture(); t.after(() => env.dispose());
    env.store.getState().setUserSession("A"); configure(env);
    const credits = deferred<void>(); let creditLoads = 0;
    const loadCredits = () => ++creditLoads === 1 ? credits.promise : Promise.resolve();
    const oldHook = env.mountImages(loadCredits);
    const old = oldHook.value.handleGenerateImageBatch("old batch", size, 2);
    respond(env.requests[0], image("already-delivered")); await env.flush();
    respond(env.requests[1], { code: "INSUFFICIENT_CREDITS", error: "old batch credits error" }, 402);
    await env.flush();
    assert.equal(creditLoads, 1, "batch is suspended inside its post-success credit refresh");
    if (exit === "stop") oldHook.value.handleStopGenerateImage(); else oldHook.unmount();
    const currentHook = exit === "stop" ? oldHook : env.mountImages(loadCredits);
    const current = currentHook.value.handleEditImage(edit("current single"), size);
    const currentRequest = env.requests.at(-1)!;
    const before = snapshot(env); const notices = plain(env.notifications);
    try {
      credits.resolve(); await old; await env.flush();
      assert.deepEqual(snapshot(env), before);
      assert.deepEqual(env.notifications, notices, "old credit error must not open the wallet or toast after cancellation");
    } finally {
      succeed(currentRequest, "edit", "current single"); await current; await env.flush();
    }
    assert.equal(env.store.getState().generating, false);
    assert.deepEqual(plain(env.store.getState().imageHistory.map((item) => item.id)), ["current single", "already-delivered"]);
    assert.deepEqual(env.notifications.at(-1), ["current single: refund pending", "error"], "single edit keeps main's financial warning too");
  });
});


test("stopping a current batch preserves acknowledged images exactly once", async (t) => {
  for (const outcome of ["abort", "late-success"] as const) await t.test(outcome, async (t) => {
    const env = sessionFixture(); t.after(() => env.dispose());
    env.store.getState().setUserSession("A"); configure(env);
    let creditLoads = 0;
    const images = env.mountImages(async () => { creditLoads++; });
    const pending = images.value.handleGenerateImageBatch("two images", size, 2);
    respond(env.requests[0], image("completed-before-stop"));
    await env.flush();
    assert.equal(env.requests.length, 2);
    images.value.handleStopGenerateImage();
    images.value.handleStopGenerateImage();
    if (outcome === "abort") env.requests[1].reject(new DOMException("synthetic stop", "AbortError"));
    else respond(env.requests[1], image("must-not-appear"));
    await pending; await env.flush();
    assert.deepEqual(plain(env.store.getState().imageHistory.map((item) => item.id)), ["completed-before-stop"]);
    assert.equal(creditLoads, 1);
    assert.equal(env.store.getState().generating, false);
  });
});

test("text batches derive distinct per-slot Idempotency-Key headers", async (t) => {
  const env = sessionFixture(); t.after(() => env.dispose());
  env.store.getState().setUserSession("A"); configure(env);
  const images = env.mountImages(async () => {});
  const pending = images.value.handleGenerateImageBatch("batch-slots", size, 3);
  await env.flush();
  respond(env.requests[0], image("slot-0"));
  await env.flush();
  respond(env.requests[1], image("slot-1"));
  respond(env.requests[2], image("slot-2"));
  await pending; await env.flush();
  const keys = env.requests.map((req) => new Headers(req.init?.headers).get("Idempotency-Key"));
  assert.equal(new Set(keys).size, 3, "each slot must have its own Idempotency-Key");
  assert.ok(keys[0]?.endsWith(":0"));
  assert.ok(keys[1]?.endsWith(":1"));
  assert.ok(keys[2]?.endsWith(":2"));
});

test("retry issues a fresh Idempotency-Key after a 502 error while preserving it on network failure", async (t) => {
  const env = sessionFixture(); t.after(() => env.dispose());
  env.store.getState().setUserSession("A"); configure(env);
  const images = env.mountImages(async () => {});

  const first = images.value.handleGenerateImage("retry-service", size);
  const firstKey = new Headers(env.requests[0].init?.headers).get("Idempotency-Key");
  respond(env.requests[0], { error: "上游超时", code: "UPSTREAM_IMAGE_ERROR" }, 502);
  await first; await env.flush();

  images.value.handleRetryImageTask();
  await env.flush();
  const secondKey = new Headers(env.requests[1].init?.headers).get("Idempotency-Key");
  assert.notEqual(secondKey, firstKey, "service failure must generate a new Idempotency-Key on retry");
  env.requests[1].reject(new Error("TypeError: Failed to fetch"));
  await env.flush();

  images.value.handleRetryImageTask();
  await env.flush();
  const thirdKey = new Headers(env.requests[2].init?.headers).get("Idempotency-Key");
  assert.equal(thirdKey, secondKey, "network failure must reuse Idempotency-Key to avoid double charge");
  respond(
    env.requests[2],
    { error: "相同幂等请求正在处理中，请稍后重试", code: "IDEMPOTENCY_IN_PROGRESS" },
    409,
  );
  await env.flush();

  images.value.handleRetryImageTask();
  await env.flush();
  const fourthKey = new Headers(env.requests[3].init?.headers).get("Idempotency-Key");
  assert.equal(fourthKey, secondKey, "409 IDEMPOTENCY_IN_PROGRESS must keep reusing the same Idempotency-Key");
  respond(
    env.requests[3],
    { error: "请求过于频繁，请稍后再试", code: "RATE_LIMITED" },
    429,
  );
  await env.flush();

  images.value.handleRetryImageTask();
  await env.flush();
  const fifthKey = new Headers(env.requests[4].init?.headers).get("Idempotency-Key");
  assert.equal(fifthKey, secondKey, "429 RATE_LIMITED after 409 must still keep reusing the same Idempotency-Key");
  respond(env.requests[4], image("recovered"));
  await env.flush();
  assert.deepEqual(plain(env.store.getState().imageHistory.map((item) => item.id)), ["recovered"]);
});

test("batch retry tracks per-slot Idempotency-Key across mixed 409 in-progress, 400 policy failure, partial 200, and 429", async (t) => {
  const env = sessionFixture(); t.after(() => env.dispose());
  env.store.getState().setUserSession("A"); configure(env);
  const images = env.mountImages(async () => {});

  // Initial count=2 batch: slot 0 -> 409 in_progress, slot 1 -> 400 content policy
  const run1 = images.value.handleGenerateImageBatch("mixed-batch", size, 2);
  await env.flush();
  assert.equal(env.requests.length, 2);
  const slot0Key1 = new Headers(env.requests[0].init?.headers).get("Idempotency-Key");
  const slot1Key1 = new Headers(env.requests[1].init?.headers).get("Idempotency-Key");
  respond(env.requests[0], { error: "仍在处理中", code: "IDEMPOTENCY_IN_PROGRESS" }, 409);
  respond(env.requests[1], { error: "内容不合规", code: "IMAGE_CONTENT_POLICY" }, 400);
  await run1; await env.flush();
  assert.equal(env.store.getState().imageTask.status, "error");

  // Retry #1: slot 0 MUST keep slot0Key1; slot 1 MUST get a fresh key!
  const run2 = images.value.handleRetryImageTask();
  await env.flush();
  assert.equal(env.requests.length, 4);
  const slot0Key2 = new Headers(env.requests[2].init?.headers).get("Idempotency-Key");
  const slot1Key2 = new Headers(env.requests[3].init?.headers).get("Idempotency-Key");
  assert.equal(slot0Key2, slot0Key1, "in-progress slot 0 must reuse its original Idempotency-Key");
  assert.notEqual(slot1Key2, slot1Key1, "terminal 400 slot 1 must mint a fresh Idempotency-Key");

  // On Retry #1: slot 0 settles with 200, slot 1 hits 429 rate limit!
  respond(env.requests[2], image("batch-img-0"));
  respond(env.requests[3], { error: "请求过于频繁", code: "RATE_LIMITED" }, 429);
  await run2; await env.flush();
  assert.deepEqual(plain(env.store.getState().imageHistory.map((item) => item.id)), ["batch-img-0"]);
  assert.equal(env.store.getState().imageTask.status, "error", "retry banner stays active for unsettled slot 1");

  // Retry #2: slot 0 is already settled (skipped!), only slot 1 fires and reuses slot1Key2!
  const run3 = images.value.handleRetryImageTask();
  await env.flush();
  assert.equal(env.requests.length, 5, "already settled slot 0 must not send another HTTP request");
  const slot1Key3 = new Headers(env.requests[4].init?.headers).get("Idempotency-Key");
  assert.equal(slot1Key3, slot1Key2, "429 slot 1 must reuse slot1Key2");
  respond(env.requests[4], image("batch-img-1"));
  await run3; await env.flush();
  assert.equal(env.store.getState().imageTask.status, "success");
  assert.deepEqual(
    plain(env.store.getState().imageHistory.map((item) => item.id)),
    ["batch-img-1", "batch-img-0"],
  );
});

test("network drop followed by 503 IMAGE_QUEUE_FULL mints a fresh Idempotency-Key on the next retry instead of getting stuck", async (t) => {
  const env = sessionFixture(); t.after(() => env.dispose());
  env.store.getState().setUserSession("A"); configure(env);
  const images = env.mountImages(async () => {});

  const attempt1 = images.value.handleGenerateImage("queue-full-repro", size);
  const key1 = new Headers(env.requests[0].init?.headers).get("Idempotency-Key");
  env.requests[0].reject(new Error("TypeError: Failed to fetch"));
  await attempt1; await env.flush();

  const attempt2 = images.value.handleRetryImageTask();
  await env.flush();
  const key2 = new Headers(env.requests[1].init?.headers).get("Idempotency-Key");
  assert.equal(key2, key1, "first retry after network drop probes original key");
  respond(env.requests[1], { error: "生图任务较多，请稍后重试", code: "IMAGE_QUEUE_FULL" }, 503);
  await attempt2; await env.flush();

  const attempt3 = images.value.handleRetryImageTask();
  await env.flush();
  const key3 = new Headers(env.requests[2].init?.headers).get("Idempotency-Key");
  assert.notEqual(key3, key1, "once IMAGE_QUEUE_FULL is returned, next retry must mint a fresh key");
  respond(env.requests[2], image("queued-ok"));
  await attempt3; await env.flush();
  assert.deepEqual(plain(env.store.getState().imageHistory.map((item) => item.id)), ["queued-ok"]);
});

test("image edit preserves selected Gemini and Nano Banana 3 models for single and batch edits", async (t) => {
  const env = sessionFixture(); t.after(() => env.dispose());
  env.store.getState().setUserSession("A");
  env.store.getState().setConfig({
    imageModel: "gpt-image-2",
    enabledImageModels: ["gemini-nano-banana-3-2k", "gemini-3.1-flash-image-1k", "gpt-image-2"],
  });
  env.store.getState().setSelectedImageModel("gemini-nano-banana-3-2k");
  const images = env.mountImages(async () => {});

  const textPending = images.value.handleGenerateImage("text prompt", size);
  const textBody = JSON.parse(String(env.requests[0].init?.body ?? "{}"));
  assert.equal(textBody.model, "gemini-nano-banana-3-2k");
  respond(env.requests[0], image("text-ok"));
  await textPending; await env.flush();

  const editPending = images.value.handleEditImage(edit("edit prompt"), size);
  const editBody = JSON.parse(String(env.requests[1].init?.body ?? "{}"));
  assert.equal(editBody.model, "gemini-nano-banana-3-2k");
  respond(env.requests[1], { images: [image("edit-ok")] });
  await editPending; await env.flush();

  const batchPending = images.value.handleEditImageBatch(edit("batch edit prompt"), size, 2);
  const batchBody = JSON.parse(String(env.requests[2].init?.body ?? "{}"));
  assert.equal(batchBody.model, "gemini-nano-banana-3-2k");
  respond(env.requests[2], { images: [image("batch-ok")], total: 2, succeeded: 1, failed: 0 });
  await batchPending; await env.flush();
});
