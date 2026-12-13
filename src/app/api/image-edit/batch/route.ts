import { requireActiveUser } from "@/server/auth";
import {
  handleRoute,
  ApiError,
  IMAGE_EDIT_JSON_MAX_BYTES,
  jsonOk,
  readJson,
} from "@/server/http";
import { runImageEditTasks } from "@/server/services/image";
import { enforceRateLimit } from "@/server/rate-limit";
import type { ImageEditRequest } from "@/lib/image-edit-contract";
import { readIdempotencyKey } from "@/server/services/request-idempotency";
import { imageEditAdmission } from "@/server/services/image-concurrency";
import {
  beginRequest,
  completeRequest,
  failRequest,
  inProgressError,
  peekRequestClaim,
  releaseRequestClaim,
  requestErrorBody,
  requestErrorStatus,
} from "@/server/services/request-idempotency-store";

// 批量图生图限流：每用户 3 次/分钟（每张图内部还有单张接口的限流兜底）
const BATCH_LIMIT = 3;
const BATCH_WINDOW = 60;

// POST /api/image-edit/batch — 同参考图批量生成变体（最多 5 张）
export const POST = handleRoute(async (req) => {
  const user = await requireActiveUser(req);
  await enforceRateLimit(
    "image-batch-user",
    user.userId,
    BATCH_LIMIT,
    BATCH_WINDOW,
  );
  const idempotencyKey = readIdempotencyKey(req);
  const prior = await peekRequestClaim(
    user.userId,
    "image-edit-batch",
    idempotencyKey,
  );
  if (prior?.kind === "replay") return jsonOk(prior.body, prior.status);
  if (prior?.kind === "in_progress") throw inProgressError();

  const releaseAdmission = await imageEditAdmission.acquire(req.signal);
  try {
  const body = await readJson<ImageEditRequest>(req, {
    maxBytes: IMAGE_EDIT_JSON_MAX_BYTES,
  });
  const claim = await beginRequest(
    user.userId,
    "image-edit-batch",
    idempotencyKey,
  );
  if (claim.kind === "replay") return jsonOk(claim.body, claim.status);
  if (claim.kind === "in_progress") throw inProgressError();

  try {
    const result = await runImageEditTasks({
      userId: user.userId,
      role: user.role,
      request: body,
      modelOverride: body.model,
      size: body.size,
      count: body.count,
      idempotencyKey: claim.id,
      queueSignal: req.signal,
    });
    if (result.succeeded === 0 && result.cancelled && !result.refundPending) {
      throw new ApiError("图片生成已取消", 499, "IMAGE_GENERATION_CANCELLED");
    }
    if (result.succeeded === 0 && result.queueFull) {
      throw new ApiError(result.lastError || "生图任务较多，请稍后重试", 503, "IMAGE_QUEUE_FULL");
    }
    await completeRequest(claim.id, claim.leaseToken, 200, result);
    return jsonOk(result);
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.code === "IMAGE_QUEUE_FULL" || error.code === "IMAGE_GENERATION_CANCELLED")
    ) {
      await releaseRequestClaim(claim.id, claim.leaseToken).catch(
        (releaseError) =>
          console.error("Failed to release batch edit claim", releaseError),
      );
      throw error;
    }
    await failRequest(
      claim.id,
      claim.leaseToken,
      requestErrorStatus(error),
      requestErrorBody(error),
    ).catch(
      (recordError) =>
        console.error("Failed to persist image batch request failure", recordError),
    );
    throw error;
  }
  } finally { releaseAdmission(); }
});
