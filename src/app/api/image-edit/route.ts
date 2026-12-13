import { requireActiveUser } from "@/server/auth";
import {
  ApiError,
  handleRoute,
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

// 图生图限流：每用户 10 次/分钟（与文生图一致）
const IMAGE_LIMIT = 10;
const IMAGE_WINDOW = 60;

// POST /api/image-edit — edit image from reference image + prompt
export const POST = handleRoute(async (req) => {
  const user = await requireActiveUser(req);
  await enforceRateLimit("image-user", user.userId, IMAGE_LIMIT, IMAGE_WINDOW);
  const idempotencyKey = readIdempotencyKey(req);
  const prior = await peekRequestClaim(user.userId, "image-edit", idempotencyKey);
  if (prior?.kind === "replay") return jsonOk(prior.body, prior.status);
  if (prior?.kind === "in_progress") throw inProgressError();

  const releaseAdmission = await imageEditAdmission.acquire(req.signal);
  try {
  const body = await readJson<ImageEditRequest>(req, {
    maxBytes: IMAGE_EDIT_JSON_MAX_BYTES,
  });
  const claim = await beginRequest(
    user.userId,
    "image-edit",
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
      count: 1,
      idempotencyKey: claim.id,
      queueSignal: req.signal,
    });
    if (result.succeeded === 0) {
      if (result.cancelled && !result.refundPending) {
        throw new ApiError("图片生成已取消", 499, "IMAGE_GENERATION_CANCELLED");
      }
      throw new ApiError(
        result.lastError || "图生图失败",
        result.refundPending || result.queueFull ? 503 : result.contentPolicyRejected ? 400 : 500,
        result.refundPending ? "CREDIT_REFUND_PENDING" : result.queueFull ? "IMAGE_QUEUE_FULL" : result.contentPolicyRejected ? "IMAGE_CONTENT_POLICY" : undefined,
      );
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
          console.error("Failed to release image edit claim", releaseError),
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
        console.error("Failed to persist image edit request failure", recordError),
    );
    throw error;
  }
  } finally { releaseAdmission(); }
});
