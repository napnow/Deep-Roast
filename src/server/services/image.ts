import { db } from "@/db";
import { imageGenerations } from "@/db/schema";
import { eq, and, desc, inArray } from "drizzle-orm";
import { getConfig } from "@/lib/config";
import { mkdir, unlink, access, readFile, open, rename, chmod, type FileHandle } from "fs/promises";
import path from "path";
import crypto from "crypto";
import { ApiError } from "@/server/http";
import {
  isConfiguredModelEnabled,
  resolveConfiguredEndpoint,
} from "@/server/services/model-channels";
import {
  assertEnoughCredits,
  reserveCredits,
  type CreditReservation,
} from "@/server/services/credits";
import {
  calculateImageCreditCost,
  getImageModelCreditCost,
} from "@/server/services/image-costs";
import {
  requestPublicHttpsBuffer,
  requestPublicHttpsResponse,
} from "@/server/safe-http";
import { assertImageGenerationAllowed } from "@/server/services/site-settings";
import type { ImageEditRequest } from "@/lib/image-edit-contract";
import {
  PUBLIC_IMAGE_EDIT_ERROR,
  normalizeImageEditCount,
  normalizeImageEditRequest,
} from "./image-edit-tasks";
import {
  geminiAspectRatio,
  grokAspectRatio,
  isGeminiImageModel,
  isGptImageModel,
  isGrokImageModel,
} from "@/lib/image-model-capabilities";
import {
  buildGeminiImagePayload,
  geminiGenerateUrl,
  geminiPolicyError,
  readGeminiSseImage,
} from "./gemini-image";
import { executeImageEditTasks, largeOrUnknownReferences } from "./image-edit-runner";
import {
  privateImagePath,
  privateImageRoot,
  privateThumbnailPath,
  protectedLegacyImageUrl,
  protectedImageUrl,
} from "./private-images";
import { providerIdempotencyKey } from "./request-idempotency";
import { createImagePerformance, type ImagePerformance } from "./image-performance";
import { imageConcurrency } from "./image-concurrency";
import { imagePolicyError } from "./image-policy";
import {
  resolveImageEditSource,
  resolveImageEditVersionGroup,
  snapshotImageEditSources,
} from "./image-edit-source";
import { planImageDeletions, type DeletableImage } from "./image-deletion";
import { inferImageSourceMode } from "@/lib/image-library";
import { buildImageHistorySearchFilter } from "./image-history-query";

const MAX_PROMPT_LENGTH = 12000;

export const MAX_IMAGE_EDGE = 2048;
export const MAX_IMAGE_PIXELS = 4_194_304;
/** Gemini 2K 输出会超过通用上限（如 1536×2752），仅对该模型放行。 */
export const MAX_GEMINI_IMAGE_EDGE = 4096;
export const MAX_GEMINI_IMAGE_PIXELS = 12_000_000;
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_REFERENCE_TOTAL_BYTES = 30 * 1024 * 1024;
export const IMAGE_UPSTREAM_TIMEOUT_MS = 300_000;
const MAX_UPSTREAM_JSON_BYTES = 40 * 1024 * 1024;

async function postJsonUpstream(
  url: string,
  headers: Record<string, string>,
  body: string,
  enforcePublicHttps: boolean | undefined,
  signal?: AbortSignal,
): Promise<Response> {
  if (enforcePublicHttps) {
    return requestPublicHttpsResponse(url, {
      method: "POST",
      headers,
      body,
      timeoutMs: IMAGE_UPSTREAM_TIMEOUT_MS,
      maxBytes: MAX_UPSTREAM_JSON_BYTES,
      signal,
    });
  }
  const timeoutSignal = AbortSignal.timeout(IMAGE_UPSTREAM_TIMEOUT_MS);
  return fetch(url, {
    method: "POST",
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
    headers,
    body,
  });
}

const SUPPORTED_IMAGE_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

/** 不支持任意尺寸的模型只能使用这三档标准尺寸 */
const STANDARD_IMAGE_SIZES = new Set(["1024x1024", "1024x1536", "1536x1024"]);

class RetryableImageUpstreamError extends Error {}

export function assertImageSize(size: string, model: string): string {
  const normalized = size.trim();
  const dimensions = /^(\d+)x(\d+)$/.exec(normalized);

  // gpt-image 系列：上游按提示词里的尺寸原生出对应比例，落盘前再等比缩放到目标像素
  // grok-imagine / gemini：上游按比例接口出图，像素值仅用于展示与存档，按合法 WxH 校验
  if (
    isGptImageModel(model) ||
    isGrokImageModel(model) ||
    isGeminiImageModel(model)
  ) {
    if (!dimensions) {
      throw new ApiError("不支持的图片尺寸", 400);
    }
    const width = Number(dimensions[1]);
    const height = Number(dimensions[2]);
    const maxEdge = isGeminiImageModel(model)
      ? MAX_GEMINI_IMAGE_EDGE
      : MAX_IMAGE_EDGE;
    const maxPixels = isGeminiImageModel(model)
      ? MAX_GEMINI_IMAGE_PIXELS
      : MAX_IMAGE_PIXELS;
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      width > maxEdge ||
      height > maxEdge ||
      width * height > maxPixels
    ) {
      throw new ApiError("不支持的图片尺寸", 400);
    }
    return normalized;
  }
  if (!STANDARD_IMAGE_SIZES.has(normalized)) {
    throw new ApiError("不支持的图片尺寸", 400);
  }
  return normalized;
}

export function shouldRetryImageError(error: unknown): boolean {
  if (error instanceof ApiError) return false;
  if (error instanceof RetryableImageUpstreamError || error instanceof TypeError) {
    return true;
  }
  return (
    typeof DOMException !== "undefined" &&
    error instanceof DOMException &&
    error.name === "TimeoutError"
  );
}

function parseSize(size: string): { w: number; h: number } | null {
  const m = /^(\d+)x(\d+)$/.exec(size.trim());
  if (!m) return null;
  return { w: parseInt(m[1], 10), h: parseInt(m[2], 10) };
}

/** 把生成的 buffer 缩放到目标尺寸（fit cover 居中；上游比例一致时只缩放不裁切） */
async function cropToSize(
  buffer: Buffer,
  target: string,
): Promise<{ buffer: Buffer; size: string }> {
  const t = parseSize(target);
  if (!t) return { buffer, size: target };
  try {
    const { default: sharp } = await import("sharp");
    sharp.cache(false);
    sharp.concurrency(1);
    const out = await sharp(buffer)
      .resize(t.w, t.h, { fit: "cover", position: "centre" })
      .toBuffer();
    return { buffer: out, size: target };
  } catch {
    throw new ApiError("图片裁切失败", 502, "IMAGE_PROCESSING_ERROR");
  }
}

export async function preserveOrCropImage(
  buffer: Buffer,
  target: string,
  needsResize: boolean,
): Promise<Buffer> {
  if (!needsResize) return buffer;
  return (await cropToSize(buffer, target)).buffer;
}

/** 读取图片真实像素尺寸，用于按比例出图、像素由上游决定的上游（Gemini）。 */
async function readImageDimensions(buffer: Buffer): Promise<string> {
  try {
    const { default: sharp } = await import("sharp");
    sharp.cache(false);
    sharp.concurrency(1);
    const metadata = await sharp(buffer).metadata();
    if (metadata.width && metadata.height) {
      return `${metadata.width}x${metadata.height}`;
    }
  } catch {
    /* 读不出尺寸时回退到请求尺寸 */
  }
  return "";
}

function mimeForFormat(format: string | undefined): string | null {
  if (format === "png") return "image/png";
  if (format === "jpeg" || format === "jpg") return "image/jpeg";
  if (format === "webp") return "image/webp";
  return null;
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] || "" : value || "";
}

function assertImageByteLimit(bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_IMAGE_BYTES) {
    throw new ApiError("图片文件过大", 400, "IMAGE_TOO_LARGE");
  }
}

function decodeBase64(value: string): Buffer {
  if (
    !value ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value) ||
    (value.includes("=") && !/={1,2}$/.test(value))
  ) {
    throw new ApiError("图片数据无效", 400, "INVALID_IMAGE");
  }

  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const decodedLength = (value.length / 4) * 3 - padding;
  assertImageByteLimit(decodedLength);

  const buffer = Buffer.from(value, "base64");
  if (
    buffer.length !== decodedLength ||
    buffer.toString("base64") !== value
  ) {
    throw new ApiError("图片数据无效", 400, "INVALID_IMAGE");
  }
  return buffer;
}

async function inspectImage(
  buffer: Buffer,
  declaredMime?: string,
  limits?: { maxEdge: number; maxPixels: number },
): Promise<string> {
  assertImageByteLimit(buffer.length);
  const maxEdge = limits?.maxEdge ?? MAX_IMAGE_EDGE;
  const maxPixels = limits?.maxPixels ?? MAX_IMAGE_PIXELS;
  try {
    const { default: sharp } = await import("sharp");
    sharp.cache(false);
    sharp.concurrency(1);
    const metadata = await sharp(buffer).metadata();
    const mime = mimeForFormat(metadata.format);
    const width = metadata.width || 0;
    const height = metadata.height || 0;
    if (
      !mime ||
      !SUPPORTED_IMAGE_MIME.has(mime) ||
      !width ||
      !height ||
      width > maxEdge ||
      height > maxEdge ||
      width * height > maxPixels ||
      (declaredMime && declaredMime !== mime)
    ) {
      throw new Error("unsupported image");
    }
    return mime;
  } catch {
    throw new ApiError("参考图必须是有效的 PNG、JPEG 或 WebP 图片", 400, "INVALID_IMAGE");
  }
}

async function readLocalReference(value: string, userId: string): Promise<Buffer> {
  const match = /^\/images\/([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(value);
  const protectedMatch = /^\/api\/images\/([A-Za-z0-9][A-Za-z0-9._-]+)$/.exec(value);
  if (!match && !protectedMatch) throw new ApiError("参考图地址无效", 400, "INVALID_IMAGE");

  const key = protectedMatch ? protectedMatch[1] : match ? match[1] : "";
  const [record] = await db
    .select({ storageKey: imageGenerations.storageKey, imageUrl: imageGenerations.imageUrl })
    .from(imageGenerations)
    .where(
      and(
        eq(imageGenerations.userId, userId),
        protectedMatch
          ? eq(imageGenerations.storageKey, key)
          : eq(imageGenerations.imageUrl, `/images/${key}`),
      ),
    )
    .limit(1);
  if (!record) throw new ApiError("参考图不存在", 400, "INVALID_IMAGE");

  const imagePath = record.storageKey
    ? privateImagePath(privateImageRoot(), record.storageKey)
    : path.join(process.cwd(), "public", "images", key);
  try {
    const buffer = await readFile(imagePath);
    assertImageByteLimit(buffer.length);
    return buffer;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("参考图不存在", 400, "INVALID_IMAGE");
  }
}

async function readReference(value: string, userId?: string): Promise<{
  buffer: Buffer;
  declaredMime?: string;
}> {
  const dataUrl = /^data:(image\/(?:png|jpeg|webp));base64,(.*)$/i.exec(value);
  if (dataUrl) {
    const declaredMime = dataUrl[1]!.toLowerCase();
    return { buffer: decodeBase64(dataUrl[2]!), declaredMime };
  }

  if (value.startsWith("/images/") || value.startsWith("/api/images/")) {
    if (!userId) throw new ApiError("参考图地址无效", 400, "INVALID_IMAGE");
    return { buffer: await readLocalReference(value, userId) };
  }

  const result = await requestPublicHttpsBuffer(value, {
    timeoutMs: IMAGE_UPSTREAM_TIMEOUT_MS,
    maxBytes: MAX_IMAGE_BYTES,
  });
  if (result.status < 200 || result.status >= 300) {
    throw new ApiError("远程参考图下载失败", 400, "INVALID_IMAGE");
  }

  const contentType = headerValue(result.headers, "content-type")
    .split(";", 1)[0]!
    .trim()
    .toLowerCase();
  if (!SUPPORTED_IMAGE_MIME.has(contentType)) {
    throw new ApiError("远程参考图不是支持的图片格式", 400, "INVALID_IMAGE");
  }
  return { buffer: result.body, declaredMime: contentType };
}

export async function normalizeReferenceImages(
  values: string[],
  userId?: string,
): Promise<string[]> {
  if (!Array.isArray(values) || values.length === 0) {
    throw new ApiError("至少需要一张参考图", 400, "INVALID_IMAGE");
  }
  if (values.length > 5) {
    throw new ApiError("参考图最多 5 张", 400, "INVALID_IMAGE");
  }

  const normalized: string[] = [];
  let totalBytes = 0;

  for (const rawValue of values) {
    if (typeof rawValue !== "string") {
      throw new ApiError("参考图参数无效", 400, "INVALID_IMAGE");
    }
    const value = rawValue.trim();
    if (!value) throw new ApiError("参考图参数无效", 400, "INVALID_IMAGE");

    const { buffer, declaredMime } = await readReference(value, userId);
    assertImageByteLimit(buffer.length);
    totalBytes += buffer.length;
    if (totalBytes > MAX_REFERENCE_TOTAL_BYTES) {
      throw new ApiError("参考图总大小过大", 400, "IMAGE_TOO_LARGE");
    }
    const mime = await inspectImage(buffer, declaredMime, {
      maxEdge: MAX_GEMINI_IMAGE_EDGE,
      maxPixels: MAX_GEMINI_IMAGE_PIXELS,
    });
    normalized.push(`data:${mime};base64,${buffer.toString("base64")}`);
  }

  return normalized;
}

export async function readUpstreamImage(
  item: { b64_json?: string; url?: string },
  baseUrl: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  void baseUrl;
  if (item?.b64_json) {
    const buffer = decodeBase64(item.b64_json);
    await inspectImage(buffer);
    return buffer;
  }
  if (!item?.url) throw new Error("上游未返回图片");

  const result = await requestPublicHttpsBuffer(item.url, {
    timeoutMs: IMAGE_UPSTREAM_TIMEOUT_MS,
    maxBytes: MAX_IMAGE_BYTES,
    signal,
  });
  if (result.status < 200 || result.status >= 300) {
    if (result.status === 408 || result.status === 429 || result.status >= 500) {
      throw new RetryableImageUpstreamError("上游图片下载失败");
    }
    throw new ApiError("上游图片下载失败", 502, "UPSTREAM_IMAGE_ERROR");
  }
  const contentType = headerValue(result.headers, "content-type")
    .split(";", 1)[0]!
    .trim()
    .toLowerCase();
  if (!SUPPORTED_IMAGE_MIME.has(contentType)) {
    throw new ApiError("上游图片格式无效", 502, "UPSTREAM_IMAGE_ERROR");
  }
  await inspectImage(result.body, contentType);
  return result.body;
}

/** 根据图片 buffer 头字节推断扩展名（grok 返回 JPEG，gpt 返回 PNG） */
function detectImageExt(buffer: Buffer): ".png" | ".jpg" | ".webp" {
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return ".webp";
  }
  if (
    buffer.length > 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return ".jpg";
  }
  return ".png";
}

export async function writeFileAtomically(
  filePath: string,
  data: Uint8Array,
): Promise<void> {
  const tempPath = filePath + "." + crypto.randomUUID() + ".tmp";
  let handle: FileHandle | undefined;
  try {
    handle = await open(tempPath, "wx", 0o600);
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await chmod(tempPath, 0o644);
    await rename(tempPath, filePath);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    try {
      await unlink(tempPath);
    } catch {
      /* The temporary path may not have been created. */
    }
    throw error;
  }
}

async function cleanupWrittenPaths(paths: string[]): Promise<void> {
  await Promise.all(
    paths.map(async (filePath) => {
      try {
        await unlink(filePath);
      } catch {
        /* The path may not have been created or may already be gone. */
      }
    }),
  );
}

export async function readBoundedJsonResponse<T>(
  response: Response,
  maxBytes = MAX_UPSTREAM_JSON_BYTES,
): Promise<T> {
  if (!response.body) throw new Error("上游未返回响应体");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      received += value.byteLength;
      if (received > maxBytes) {
        try {
          await reader.cancel("upstream JSON response too large");
        } catch {
          /* Preserve the bounded-response error. */
        }
        throw new Error("上游响应过大");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

async function refundImageReservation(
  reservation: CreditReservation,
  note: string,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await reservation.refund(note);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 250));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("退款失败");
}

async function writeImageArtifacts(buffer: Buffer, perf: ImagePerformance): Promise<{
  storageKey: string;
  thumbStorageKey?: string;
  imageUrl: string;
  thumbUrl: string;
  writtenPaths: string[];
}> {
  const imagesDir = privateImageRoot();
  const writtenPaths: string[] = [];
  try {
    await perf.measure("storage", () => mkdir(imagesDir, { recursive: true }));
    const ext = detectImageExt(buffer);
    const filename = `${crypto.randomUUID()}${ext}`;
    const imagePath = path.join(imagesDir, filename);
    await perf.measure("storage", () => writeFileAtomically(imagePath, buffer));
    writtenPaths.push(imagePath);
    const storageKey = filename;
    const imageUrl = protectedImageUrl(storageKey);

    let thumbUrl = imageUrl;
    let thumbStorageKey: string | undefined;
    let thumbPath: string | undefined;
    try {
      const { default: sharp } = await import("sharp");
      const thumbDir = path.join(imagesDir, "thumbs");
      await perf.measure("storage", () => mkdir(thumbDir, { recursive: true }));
      const thumbName = filename.replace(/\.(png|jpe?g)$/i, ".webp");
      thumbStorageKey = thumbName;
      thumbPath = path.join(thumbDir, thumbName);
      const thumbnail = await perf.measure("processing", () => sharp(buffer)
        .resize(512, 512, { fit: "inside" })
        .webp({ quality: 80 })
        .toBuffer());
      await perf.measure("storage", () => writeFileAtomically(thumbPath!, thumbnail));
      writtenPaths.push(thumbPath);
      thumbUrl = protectedImageUrl(storageKey, true);
    } catch {
      if (thumbPath && writtenPaths.includes(thumbPath)) {
        await cleanupWrittenPaths([thumbPath]);
        writtenPaths.splice(writtenPaths.indexOf(thumbPath), 1);
      }
      /* Thumbnail failure does not affect the original image. */
    }

    return {
      storageKey,
      thumbStorageKey,
      imageUrl,
      thumbUrl,
      writtenPaths,
    };
  } catch (error) {
    await cleanupWrittenPaths(writtenPaths);
    throw error;
  }
}

export async function generateImage(opts: Parameters<typeof generateImageImpl>[0]) {
  const perf = createImagePerformance("generate");
  let release: (() => void) | undefined;
  try {
    release = await perf.measure("queue", () => imageConcurrency.acquire(opts.queueSignal ?? opts.signal));
    const result = await generateImageImpl(opts, perf);
    perf.finish("success");
    return result;
  } catch (error) {
    perf.finish("failure");
    throw error;
  } finally { release?.(); }
}

async function generateImageImpl(opts: {
  userId: string;
  /** admin 生图不扣积分 */
  role?: string;
  prompt: string;
  modelOverride?: string;
  size?: string;
  idempotencyKey?: string;
  requestId?: string;
  signal?: AbortSignal;
  queueSignal?: AbortSignal;
  /** 内部批量调用复用同一次请求解析出的费用 */
  creditCostOverride?: number;
}, perf: ImagePerformance) {
  const {
    userId,
    role = "user",
    prompt,
    modelOverride,
    size: requestedSize = "1024x1024",
  } = opts;
  if (opts.signal?.aborted) {
    throw new ApiError("图片生成已取消", 499, "IMAGE_GENERATION_CANCELLED");
  }
  await assertImageGenerationAllowed(role);
  if (!prompt?.trim()) throw new ApiError("prompt 为必填项", 400);
  if (prompt.length > MAX_PROMPT_LENGTH) {
    throw new ApiError(`提示词不能超过 ${MAX_PROMPT_LENGTH} 字`, 400);
  }

  const config = await getConfig();

  const model =
    modelOverride || config?.imageModel || "gpt-image-2";

  // 越权防护：模型必须属于管理员启用的列表，
  // 防止普通用户通过 modelOverride 指定任意模型（绕过模型配置 / 调用未授权上游）。
  if (!(await isConfiguredModelEnabled(config || {}, "image", model))) {
    throw new ApiError("指定的模型不可用", 400);
  }
  perf.setModel(model);
  const size = assertImageSize(requestedSize, model);
  const imageCreditCost =
    opts.creditCostOverride ?? (await getImageModelCreditCost(model));

  const chargeCredits = role !== "admin";

  const systemPrompt = config?.imageSystemPrompt || "";
  const finalPrompt = systemPrompt
    ? `${systemPrompt}\n\n${prompt}`
    : prompt;

  const { apiKey, baseUrl, maxRetries, enforcePublicHttps } = await resolveConfiguredEndpoint(
    "image",
    model,
    config || {},
  );

  if (!apiKey) {
    const isGrok = isGrokImageModel(model);
    const isGemini = isGeminiImageModel(model);
    const isGpt = isGptImageModel(model);
    throw new ApiError(
      isGrok
        ? "请在 .env.local 中设置 GROK_API_KEY"
        : isGemini
          ? "请在 .env.local 中设置 GEMINI_API_KEY 或配置模型渠道"
          : isGpt
            ? "请在 .env.local 中设置 GPT_IMAGE_KEY"
            : "请先在设置中配置 API Key 或在 .env.local 中设置 ARK_API_KEY",
      400,
    );
  }
  if (!baseUrl) {
    throw new ApiError("未配置 API Base URL", 400);
  }

  // gpt-image 系列：上游按请求尺寸原生出对应比例，落盘前等比缩放到目标像素；
  // 其他模型（seedream/grok/gemini 等）直接落盘上游输出
  const needsResize = isGptImageModel(model);
  let reservation: CreditReservation | null = null;
  let lastError: unknown;
  if (userId && chargeCredits) {
    reservation = await reserveCredits(
      userId,
      imageCreditCost,
      `预扣生成图片: ${prompt.slice(0, 50)}`,
      { requestId: opts.requestId ?? opts.idempotencyKey },
    );
  }
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    perf.attempt();
    const writtenPaths: string[] = [];
    try {
      const gemini = isGeminiImageModel(model);
      const requestUrl = gemini
        ? geminiGenerateUrl(baseUrl, model)
        : `${baseUrl}/images/generations`;
      const requestHeaders: Record<string, string> = gemini
        ? {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            "x-goog-api-key": apiKey,
          }
        : {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
            ...(opts.idempotencyKey
              ? {
                  "Idempotency-Key": providerIdempotencyKey(
                    "image-generation",
                    opts.idempotencyKey,
                    attempt,
                  ),
                }
              : {}),
          };
      const requestBody = gemini
        ? JSON.stringify(
            buildGeminiImagePayload({
              prompt: finalPrompt,
              aspectRatio: geminiAspectRatio(size),
              model,
            }),
          )
        : JSON.stringify(
            isGrokImageModel(model)
              ? {
                  model,
                  prompt: finalPrompt,
                  n: 1,
                  // grok2api 只接受七种 aspect_ratio，且不认 quality；
                  // 必须显式要 b64_json，否则返回的是 127.0.0.1 内网图片地址
                  aspect_ratio: grokAspectRatio(size),
                  response_format: "b64_json",
                }
              : {
                  model,
                  prompt: finalPrompt,
                  n: 1,
                  size,
                  quality: "high",
                },
          );
      const res = await perf.measure("upstream", () => postJsonUpstream(
        requestUrl,
        requestHeaders,
        requestBody,
        enforcePublicHttps,
        opts.signal,
      ));

      if (!res.ok) {
        if (res.status === 400 || res.status === 403 || res.status === 422) {
          const body = await perf.measure("upstream", () => readBoundedJsonResponse<unknown>(res, 64 * 1024)).catch(() => null);
          const policyError =
            (gemini ? geminiPolicyError(body, "generate") : null) ??
            imagePolicyError(body, "generate");
          if (policyError) throw policyError;
        }
        if (res.status === 408 || res.status === 429 || res.status >= 500) {
          throw new RetryableImageUpstreamError(
            `上游图片服务返回 HTTP ${res.status}`,
          );
        }
        throw new ApiError("上游图片服务请求失败", 502, "UPSTREAM_IMAGE_ERROR");
      }

      let buffer: Buffer;
      let storedSize = size;
      if (gemini) {
        const inline = await perf.measure("upstream", () =>
          readGeminiSseImage(res.body, { mode: "generate", signal: opts.signal }),
        );
        buffer = decodeBase64(inline.data);
        await inspectImage(buffer, inline.mimeType, {
          maxEdge: MAX_GEMINI_IMAGE_EDGE,
          maxPixels: MAX_GEMINI_IMAGE_PIXELS,
        });
        storedSize = (await readImageDimensions(buffer)) || size;
      } else {
        const result = await perf.measure("upstream", () => readBoundedJsonResponse<{
          data?: Array<{ b64_json?: string; url?: string }>;
        }>(res));
        const item = result.data?.[0];

        buffer = await perf.measure("image_load", () => readUpstreamImage(item || {}, baseUrl, opts.signal));

        // 缩放到目标像素（fit cover 居中，无变形）；gpt-image 系列
        buffer = await perf.measure("processing", () => preserveOrCropImage(buffer, size, needsResize));
      }

      const artifacts = await writeImageArtifacts(buffer, perf);
      writtenPaths.push(...artifacts.writtenPaths);

      const imageId = crypto.randomUUID();
      const [row] = await perf.measure("database", () =>
        db.transaction(async (tx) => {
          const inserted = await tx
            .insert(imageGenerations)
            .values({
              id: imageId,
              versionGroupId: imageId,
              sourceMode: "text",
              prompt,
              model,
              imageUrl: artifacts.imageUrl,
              storageKey: artifacts.storageKey,
              thumbStorageKey: artifacts.thumbStorageKey,
              size: storedSize,
              userId,
            })
            .returning({ id: imageGenerations.id });
          await reservation?.settle?.(tx);
          return inserted;
        }),
      );

      console.log(
        `Image gen success (attempt ${attempt}/${maxRetries}): ${model}`,
      );
      return {
        id: row.id,
        imageUrl: artifacts.imageUrl,
        thumbUrl: artifacts.thumbUrl,
        storageKey: artifacts.storageKey,
        sourceMode: "text",
        prompt,
        model,
        size: storedSize,
      };
    } catch (err) {
      lastError = err;
      await cleanupWrittenPaths(writtenPaths);
      console.error(
        `Image gen error (attempt ${attempt}/${maxRetries}):`,
        err instanceof Error ? err.message : err,
      );
      if (opts.signal?.aborted) {
        break;
      } else if (attempt < maxRetries && shouldRetryImageError(err)) {
        await new Promise((r) => setTimeout(r, 1000));
      } else {
        break;
      }
    }
  }

  let refundPending = false;
  if (reservation) {
    try {
      await refundImageReservation(
        reservation,
        `生成失败退回积分: ${prompt.slice(0, 50)}`,
      );
    } catch (refundError) {
      refundPending = true;
      console.error("CRITICAL: 图片生成退款失败，需要人工补偿", refundError);
    }
  }
  if (refundPending) {
    throw new ApiError(
      "图片生成失败，积分退款未完成，请联系客服处理",
      503,
      "CREDIT_REFUND_PENDING",
    );
  }
  if (opts.signal?.aborted) {
    throw new ApiError("图片生成已取消", 499, "IMAGE_GENERATION_CANCELLED");
  }
  if (lastError instanceof ApiError) throw lastError;
  throw new ApiError("图片生成失败，请稍后重试", 502, "UPSTREAM_IMAGE_ERROR");
}

/**
 * 图生图（原图直传编辑）：参考图 + 修改描述 → 上游 /v1/images/edits。
 * 与文生图共享落盘/缩略图/积分/历史逻辑。
 */
/** 单次图生图成功结果 */
export type EditImageResult = {
  id: string;
  imageUrl: string;
  thumbUrl?: string;
  prompt: string;
  model: string;
  size: string;
  storageKey?: string;
  sourceImageId?: string | null;
  versionGroupId?: string;
  sourceMode: "edit";
};

/** 执行一次上游图像编辑请求并落盘一个结果。 */
async function editImageOnce(opts: Parameters<typeof editImageOnceImpl>[0]): Promise<EditImageResult> {
  const perf = createImagePerformance("edit");
  let release: (() => void) | undefined;
  try {
    const references = Array.isArray(opts.image) ? opts.image : [opts.image];
    const weight = largeOrUnknownReferences(references) ? 2 : 1;
    release = await perf.measure("queue", () => imageConcurrency.acquire(opts.queueSignal, weight));
    const result = await editImageOnceImpl(opts, perf);
    perf.finish("success");
    return result;
  } catch (error) {
    perf.finish("failure");
    throw error;
  } finally { release?.(); }
}

async function editImageOnceImpl(opts: {
  userId: string;
  role?: string;
  /** data URL（data:image/...;base64,...）或 http(s) 图片 URL，支持多张（最多 5 张） */
  image: string | string[];
  prompt: string;
  modelOverride?: string;
  size?: string;
  idempotencyKey?: string;
  operationIndex?: number;
  queueSignal?: AbortSignal;
  /** 内部批量调用复用同一次请求解析出的费用 */
  creditCostOverride?: number;
  source?: { sourceImageId: string; versionGroupId: string } | null;
  uploadVersionGroupId?: string;
  /** 多图「参考修改」模式：第 1 张为目标底图，其余为参考素材图 */
  anchorTargetFirst?: boolean;
}, perf: ImagePerformance): Promise<EditImageResult> {
  const {
    userId,
    role = "user",
    image,
    prompt,
    modelOverride,
    size: requestedSize = "1024x1024",
  } = opts;
  if (opts.queueSignal?.aborted) {
    throw new ApiError("图片生成已取消", 499, "IMAGE_GENERATION_CANCELLED");
  }
  await assertImageGenerationAllowed(role);
  const images = Array.isArray(image)
    ? image.filter((s) => s?.trim())
    : image?.trim()
      ? [image]
      : [];
  if (images.length === 0) throw new ApiError("image 为必填项", 400);
  if (images.length > 5) throw new ApiError("参考图最多 5 张", 400);
  if (!prompt?.trim()) throw new ApiError("prompt 为必填项", 400);
  if (prompt.length > MAX_PROMPT_LENGTH) {
    throw new ApiError(`提示词不能超过 ${MAX_PROMPT_LENGTH} 字`, 400);
  }

  const config = await getConfig();
  const model =
    modelOverride || config?.imageModel || "gpt-image-2";

  // 越权防护：模型必须属于管理员启用的列表
  if (!(await isConfiguredModelEnabled(config || {}, "image", model))) {
    throw new ApiError("指定的模型不可用", 400);
  }
  perf.setModel(model);

  const size = assertImageSize(requestedSize, model);
  const imageCreditCost =
    opts.creditCostOverride ?? (await getImageModelCreditCost(model));
  const chargeCredits = role !== "admin";

  const { apiKey, baseUrl, maxRetries, enforcePublicHttps } = await resolveConfiguredEndpoint(
    "image",
    model,
    config || {},
  );
  if (!apiKey) throw new ApiError("请先在设置中配置 API Key", 400);
  if (!baseUrl) throw new ApiError("未配置 API Base URL", 400);

  // gpt-image 系列：上游按请求尺寸原生出图，落盘前等比缩放到目标像素
  const needsResize = isGptImageModel(model);
  const isGemini = isGeminiImageModel(model);
  // grok2api /v1/images/edits 要求 image 为 {url: dataURL} 对象（不接受裸字符串/URL），
  // 且当前 grok 代理不支持多参考图 → 多图时明确报错
  const isGrok = isGrokImageModel(model);
  if (isGrok && images.length > 1) {
    throw new ApiError("当前模型仅支持单张参考图，请切换模型或减少参考图", 400);
  }
  const normalizedImages = await perf.measure("reference", () => normalizeReferenceImages(images, userId));
  const editPayload = isGemini
    ? buildGeminiImagePayload({
        prompt,
        aspectRatio: geminiAspectRatio(size),
        model,
        referenceImages: normalizedImages,
        anchorTargetFirst: opts.anchorTargetFirst,
      })
    : isGrok
      ? {
          model,
          prompt,
          // 同步文生图：grok2api 只认 aspect_ratio，并要求内联返回图片
          aspect_ratio: grokAspectRatio(size),
          response_format: "b64_json",
          n: 1,
          image: { url: normalizedImages[0] },
        }
      : {
          model,
          prompt,
          size,
          n: 1,
          quality: "high",
          // chatgpt2api /v1/images/edits 支持 JSON 单图或多图引用。
          image:
            normalizedImages.length === 1
              ? normalizedImages[0]
              : normalizedImages,
        };
  let reservation: CreditReservation | null = null;
  if (userId && chargeCredits) {
    reservation = await reserveCredits(
      userId,
      imageCreditCost,
      `预扣图生图: ${prompt.slice(0, 50)}`,
      { requestId: opts.idempotencyKey },
    );
  }
  let lastEditError: unknown;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    perf.attempt();
    const writtenPaths: string[] = [];
    try {
      const requestUrl = isGemini
        ? geminiGenerateUrl(baseUrl, model)
        : `${baseUrl}/images/edits`;
      const requestHeaders: Record<string, string> = isGemini
        ? {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            "x-goog-api-key": apiKey,
          }
        : {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
            ...(opts.idempotencyKey
              ? {
                  "Idempotency-Key": providerIdempotencyKey(
                    "image-edit",
                    `${opts.idempotencyKey}:${opts.operationIndex ?? 0}`,
                    attempt,
                  ),
                }
              : {}),
          };
      const res = await perf.measure("upstream", () => postJsonUpstream(
        requestUrl,
        requestHeaders,
        JSON.stringify(editPayload),
        enforcePublicHttps,
        opts.queueSignal,
      ));

      if (!res.ok) {
        if (res.status === 400 || res.status === 403 || res.status === 422) {
          const body = await perf.measure("upstream", () => readBoundedJsonResponse<unknown>(res, 64 * 1024)).catch(() => null);
          const policyError =
            (isGemini ? geminiPolicyError(body, "edit") : null) ??
            imagePolicyError(body, "edit");
          if (policyError) throw policyError;
        }
        if (res.status === 408 || res.status === 429 || res.status >= 500) {
          throw new RetryableImageUpstreamError(
            `上游图片服务返回 HTTP ${res.status}`,
          );
        }
        throw new ApiError("上游图片服务请求失败", 502, "UPSTREAM_IMAGE_ERROR");
      }

      let buffer: Buffer;
      let storedSize = size;
      if (isGemini) {
        const inline = await perf.measure("upstream", () =>
          readGeminiSseImage(res.body, {
            mode: "edit",
            signal: opts.queueSignal,
          }),
        );
        buffer = decodeBase64(inline.data);
        await inspectImage(buffer, inline.mimeType, {
          maxEdge: MAX_GEMINI_IMAGE_EDGE,
          maxPixels: MAX_GEMINI_IMAGE_PIXELS,
        });
        storedSize = (await readImageDimensions(buffer)) || size;
      } else {
        const result = await perf.measure("upstream", () => readBoundedJsonResponse<{
          data?: Array<{ b64_json?: string; url?: string }>;
        }>(res));
        const item = result.data?.[0];

        buffer = await perf.measure("image_load", () => readUpstreamImage(item || {}, baseUrl, opts.queueSignal));

        // 缩放到目标像素（fit cover 居中，无变形）；gpt-image 系列
        buffer = await perf.measure("processing", () => preserveOrCropImage(buffer, size, needsResize));
      }

      const artifacts = await writeImageArtifacts(buffer, perf);
      writtenPaths.push(...artifacts.writtenPaths);

      const imageId = crypto.randomUUID();
      const versionGroupId = resolveImageEditVersionGroup(
        opts.source?.versionGroupId,
        opts.uploadVersionGroupId ??
          (opts.source ? undefined : crypto.randomUUID()),
        imageId,
      );
      const [row] = await perf.measure("database", () =>
        db.transaction(async (tx) => {
          const inserted = await tx
            .insert(imageGenerations)
            .values({
              id: imageId,
              sourceImageId: opts.source?.sourceImageId ?? null,
              versionGroupId,
              sourceMode: "edit",
              prompt,
              model,
              imageUrl: artifacts.imageUrl,
              storageKey: artifacts.storageKey,
              thumbStorageKey: artifacts.thumbStorageKey,
              size: storedSize,
              userId,
            })
            .returning({ id: imageGenerations.id });
          await reservation?.settle?.(tx);
          return inserted;
        }),
      );

      console.log(
        `Image edit success (attempt ${attempt}/${maxRetries}): ${model}`,
      );
      return {
        id: row.id,
        sourceImageId: opts.source?.sourceImageId ?? null,
        versionGroupId,
        imageUrl: artifacts.imageUrl,
        thumbUrl: artifacts.thumbUrl,
        storageKey: artifacts.storageKey,
        prompt,
        model,
        size: storedSize,
        sourceMode: "edit",
      };
    } catch (err) {
      lastEditError = err;
      await cleanupWrittenPaths(writtenPaths);
      console.error(
        `Image edit error (attempt ${attempt}/${maxRetries}):`,
        err instanceof Error ? err.message : err,
      );
      if (opts.queueSignal?.aborted) {
        break;
      } else if (attempt < maxRetries && shouldRetryImageError(err)) {
        await new Promise((r) => setTimeout(r, 1000));
      } else {
        break;
      }
    }
  }

  let refundPending = false;
  if (reservation) {
    try {
      await refundImageReservation(
        reservation,
        `图生图失败退回积分: ${prompt.slice(0, 50)}`,
      );
    } catch (refundError) {
      refundPending = true;
      console.error("CRITICAL: 图生图退款失败，需要人工补偿", refundError);
    }
  }
  if (refundPending) {
    throw new ApiError(
      "图生图失败，积分退款未完成，请联系客服处理",
      503,
      "CREDIT_REFUND_PENDING",
    );
  }
  if (
    opts.queueSignal?.aborted ||
    (lastEditError instanceof ApiError &&
      lastEditError.code === "IMAGE_GENERATION_CANCELLED")
  ) {
    throw new ApiError("图片生成已取消", 499, "IMAGE_GENERATION_CANCELLED");
  }
  if (
    lastEditError instanceof ApiError &&
    (lastEditError.code === "IMAGE_CONTENT_POLICY" ||
      lastEditError.code === "IDEMPOTENCY_STALE_REQUEST")
  ) {
    throw lastEditError;
  }
  throw new ApiError(PUBLIC_IMAGE_EDIT_ERROR, 502, "UPSTREAM_IMAGE_ERROR");
}

/**
 * 兼容旧调用方：数组图片仍然逐张独立生成。
 * 参考模式由 runImageEditTasks 直接把多图数组交给 editImageOnce。
 */
export async function editImage(opts: {
  userId: string;
  role?: string;
  image: string | string[];
  prompt: string;
  modelOverride?: string;
  size?: string;
  idempotencyKey?: string;
  operationIndex?: number;
  creditCostOverride?: number;
}): Promise<EditImageResult | EditImageResult[]> {
  const images = Array.isArray(opts.image)
    ? opts.image.filter((value) => value?.trim())
    : opts.image?.trim()
      ? [opts.image]
      : [];
  if (images.length > 5) {
    throw new ApiError("参考图最多 5 张", 400);
  }
  if (images.length <= 1) {
    return editImageOnce(opts);
  }

  const results: EditImageResult[] = [];
  for (let index = 0; index < images.length; index += 1) {
    results.push(
      await editImageOnce({
        ...opts,
        image: images[index],
        operationIndex: (opts.operationIndex || 0) + index,
      }),
    );
  }
  return results;
}

export async function runImageEditTasks(opts: {
  userId: string;
  role?: string;
  request: ImageEditRequest;
  modelOverride?: string;
  size?: string;
  count?: number;
  idempotencyKey?: string;
  queueSignal?: AbortSignal;
}) {
  const {
    userId,
    role = "user",
    request,
    modelOverride,
    size = "1024x1024",
    count = 1,
  } = opts;

  await assertImageGenerationAllowed(role);
  const config = await getConfig();
  const model =
    modelOverride || config?.imageModel || "gpt-image-2";
  if (!(await isConfiguredModelEnabled(config || {}, "image", model))) {
    throw new ApiError("指定的模型不可用", 400);
  }

  const tasks = normalizeImageEditRequest(request, model);
  const uploadVersionGroupIds = tasks.map(() => crypto.randomUUID());
  // Resolve before charging or dispatching: never trust a client-supplied parent.
  const resolvedSources = await Promise.all(tasks.map(task => resolveImageEditSource(
    userId, task.sourceImageId, task.targetImage,
    async (owner, id) => {
      const [record] = await db.select({
        id: imageGenerations.id,
        userId: imageGenerations.userId,
        imageUrl: imageGenerations.imageUrl,
        storageKey: imageGenerations.storageKey,
        versionGroupId: imageGenerations.versionGroupId,
      }).from(imageGenerations).where(and(eq(imageGenerations.id, id), eq(imageGenerations.userId, owner))).limit(1);
      return record;
    },
  )));
  const sources = await snapshotImageEditSources(resolvedSources, values => normalizeReferenceImages(values, userId));
  const normalizedCount = normalizeImageEditCount(count);
  const imageCreditCost = await getImageModelCreditCost(model);
  const chargeCredits = role !== "admin";
  if (userId && chargeCredits) {
    await assertEnoughCredits(
      userId,
      calculateImageCreditCost(imageCreditCost, normalizedCount) * tasks.length,
    );
  }

  const execution = await executeImageEditTasks<EditImageResult>(
    tasks,
    normalizedCount,
    async (task, taskIndex, variantIndex) =>
      editImageOnce({
        userId,
        role,
        image:
          task.mode === "reference"
            ? [sources[taskIndex]?.image ?? task.targetImage, ...task.referenceImages]
            : sources[taskIndex]?.image ?? task.targetImage,
        anchorTargetFirst: task.mode === "reference",
        source: sources[taskIndex],
        uploadVersionGroupId: sources[taskIndex] ? undefined : uploadVersionGroupIds[taskIndex],
        prompt: task.prompt,
        modelOverride: model,
        size,
        idempotencyKey: opts.idempotencyKey,
        operationIndex: taskIndex * normalizedCount + variantIndex,
        queueSignal: opts.queueSignal,
        creditCostOverride: imageCreditCost,
      }),
    opts.queueSignal,
  );

  return {
    images: execution.images.map(({ result, taskIndex, targetIndex }) => ({
      ...result,
      taskIndex,
      targetIndex,
    })),
    total: execution.total,
    succeeded: execution.succeeded,
    failed: execution.failed,
    lastError: execution.lastError,
    ...(execution.refundPending ? { refundPending: true as const } : {}),
    ...(execution.queueFull ? { queueFull: true as const } : {}),
    ...(execution.contentPolicyRejected ? { contentPolicyRejected: true as const } : {}),
    ...(execution.cancelled ? { cancelled: true as const } : {}),
  };
}

export async function listImageHistory(
  userId: string,
  limit = 50,
  offset = 0,
  query = "",
  publishedOnly = false,
) {
  const rows = await db
    .select()
    .from(imageGenerations)
    .where(buildImageHistorySearchFilter(userId, query, publishedOnly))
    .orderBy(desc(imageGenerations.createdAt), desc(imageGenerations.id))
    .offset(offset)
    .limit(limit);

  return formatImageHistoryRows(rows);
}

/** Resolve stored paths to user-facing protected URLs, including legacy records. */
async function formatImageHistoryRows(rows: (typeof imageGenerations.$inferSelect)[]) {
  const formatted = await Promise.all(
    rows.map(async (row) => {
      if (row.storageKey) {
        const imageUrl = protectedImageUrl(row.storageKey);
        if (row.thumbStorageKey) {
          try {
            await access(privateThumbnailPath(privateImageRoot(), row.storageKey));
            return {
              ...row,
              imageUrl,
              thumbUrl: protectedImageUrl(row.storageKey, true),
            };
          } catch {
            return { ...row, imageUrl };
          }
        }
        return { ...row, imageUrl };
      }

      // 兼容迁移前的历史记录；middleware 会阻断其直接静态访问。
      const legacyKeyMatch =
        /^\/images\/([A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|webp))$/i.exec(
          row.imageUrl,
        );
      if (!legacyKeyMatch) return row;
      const legacyKey = legacyKeyMatch[1]!;
      const thumbDir = path.join(process.cwd(), "public", "images", "thumbs");
      const thumbFile = path.join(
        thumbDir,
        legacyKey.replace(/\.(png|jpe?g)$/i, ".webp"),
      );
      try {
        await access(thumbFile);
        return {
          ...row,
          imageUrl: protectedLegacyImageUrl(legacyKey),
          thumbUrl: protectedLegacyImageUrl(legacyKey, true),
        };
      } catch {
        return { ...row, imageUrl: protectedLegacyImageUrl(legacyKey) };
      }
    }),
  );
  return formatted.map((row, index) => ({
    ...row,
    sourceMode: inferImageSourceMode(rows[index]!),
  }));
}

/** Fetch exact owned canvas images, independently of the recent-history limit. */
export async function listOwnedImagesById(userId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await db.select().from(imageGenerations).where(and(
    eq(imageGenerations.userId, userId), inArray(imageGenerations.id, ids),
  ));
  return formatImageHistoryRows(rows);
}

export async function deleteImageRecord(userId: string, id: string) {
  const result = await deleteImageRecords(userId, [id]);
  if (!result.deletedIds.includes(id)) throw new ApiError("记录不存在", 404);
  return { success: true };
}

type DeletableImageRow = DeletableImage & typeof imageGenerations.$inferSelect;

async function deleteImageArtifacts(record: typeof imageGenerations.$inferSelect) {
  try {
    const filePath = record.storageKey
      ? privateImagePath(privateImageRoot(), record.storageKey)
      : path.join(process.cwd(), "public", record.imageUrl);
    await unlink(filePath);
  } catch {
    /* file may already be gone */
  }
  try {
    const thumbPath = record.storageKey
      ? privateThumbnailPath(privateImageRoot(), record.storageKey)
      : path.join(
          process.cwd(),
          "public",
          "images",
          "thumbs",
          record.imageUrl.split("/").pop()!.replace(/\.(png|jpe?g)$/i, ".webp"),
        );
    await unlink(thumbPath);
  } catch {
    /* thumbnail may not exist */
  }
}

export async function deleteImageRecords(userId: string, ids: string[]) {
  const requestedIds = [...new Set(ids.filter((id) => typeof id === "string" && id.trim()))];
  if (!requestedIds.length) return { deletedIds: [], failedIds: [] };
  const records = await db.select().from(imageGenerations).where(and(
    eq(imageGenerations.userId, userId),
    inArray(imageGenerations.id, requestedIds),
  ));
  const selected = planImageDeletions(records as DeletableImageRow[], requestedIds, { mode: "selected", userId });
  const selectedIds = selected.map((record) => record.id);
  if (selectedIds.length) {
    await db.delete(imageGenerations).where(and(
      eq(imageGenerations.userId, userId),
      inArray(imageGenerations.id, selectedIds),
    ));
    await Promise.all(selected.map((record) => deleteImageArtifacts(record)));
  }
  return {
    deletedIds: selectedIds,
    failedIds: requestedIds.filter((id) => !selectedIds.includes(id)),
  };
}

const VERSION_GROUP_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function countImageVersionGroup(userId: string, versionGroupId: string) {
  const trimmed = versionGroupId?.trim();
  if (!trimmed || !VERSION_GROUP_UUID_RE.test(trimmed)) {
    throw new ApiError("版本组无效", 400, "INVALID_VERSION_GROUP");
  }
  const records = await db
    .select({
      id: imageGenerations.id,
      userId: imageGenerations.userId,
      versionGroupId: imageGenerations.versionGroupId,
    })
    .from(imageGenerations)
    .where(and(
      eq(imageGenerations.userId, userId),
      eq(imageGenerations.versionGroupId, trimmed),
    ));
  const selected = planImageDeletions(records as DeletableImageRow[], [], { mode: "version-group", userId, versionGroupId: trimmed });
  return { count: selected.length };
}

export async function deleteImageVersionGroup(userId: string, versionGroupId: string) {
  const trimmed = versionGroupId?.trim();
  if (!trimmed || !VERSION_GROUP_UUID_RE.test(trimmed)) {
    throw new ApiError("版本组不能为空", 400, "INVALID_VERSION_GROUP");
  }
  const records = await db.select().from(imageGenerations).where(and(
    eq(imageGenerations.userId, userId),
    eq(imageGenerations.versionGroupId, trimmed),
  ));
  const selected = planImageDeletions(records as DeletableImageRow[], [], { mode: "version-group", userId, versionGroupId: trimmed });
  if (!selected.length) throw new ApiError("版本组不存在", 404, "VERSION_GROUP_NOT_FOUND");
  const deletedIds = selected.map((record) => record.id);
  await db.delete(imageGenerations).where(and(
    eq(imageGenerations.userId, userId),
    eq(imageGenerations.versionGroupId, trimmed),
  ));
  await Promise.all(selected.map((record) => deleteImageArtifacts(record)));
  return { deletedIds, failedIds: [] };
}

/**
 * 批量图生图（同参考图 + 描述，生成 N 张变体，最大 5 张）。
 * 积分策略（无竞态）：
 * 1. 生成前一次性校验余额 >= 当前模型费用 × n，不足直接拒绝（不扣款）
 * 2. 逐张生成，每次用一次性积分预扣；失败时幂等退款
 * 3. 单张失败跳过继续，返回成功/失败计数；最终扣款 = 成功张数
 */
export async function editImageBatch(opts: {
  userId: string;
  role?: string;
  image: string | string[];
  prompt: string;
  modelOverride?: string;
  size?: string;
  count?: number;
}) {
  const {
    userId,
    role = "user",
    image,
    prompt,
    modelOverride,
    size = "1024x1024",
    count = 1,
  } = opts;

  await assertImageGenerationAllowed(role);

  const images = Array.isArray(image)
    ? image.filter((s) => s?.trim())
    : image?.trim()
      ? [image]
      : [];
  if (images.length === 0) throw new ApiError("image 为必填项", 400);
  if (images.length > 5) throw new ApiError("参考图最多 5 张", 400);
  if (!prompt?.trim()) throw new ApiError("prompt 为必填项", 400);
  const n = Math.min(Math.max(Math.floor(count) || 1, 1), 5);
  if (n > 1 && prompt.length > MAX_PROMPT_LENGTH) {
    throw new ApiError(`提示词不能超过 ${MAX_PROMPT_LENGTH} 字`, 400);
  }

  const chargeCredits = role !== "admin";
  const config = await getConfig();
  const model =
    modelOverride || config?.imageModel || "gpt-image-2";
  if (!(await isConfiguredModelEnabled(config || {}, "image", model))) {
    throw new ApiError("指定的模型不可用", 400);
  }
  const imageCreditCost = await getImageModelCreditCost(model);
  // 预校验总额度（不足直接拒绝，不扣款）：参考图张数 × 每张变体数
  if (userId && chargeCredits) {
    await assertEnoughCredits(
      userId,
      calculateImageCreditCost(imageCreditCost, n) * images.length,
    );
  }

  const results: Awaited<ReturnType<typeof editImage>>[] = [];
  let failed = 0;
  let lastError: string | null = null;

  // 串行生成：每张参考图独立生成 n 张变体（避免并发打爆上游配额；每张独立原子扣款）
  for (const img of images) {
    for (let i = 0; i < n; i++) {
      try {
        const r = await editImage({
          userId,
          role,
          image: img,
          prompt,
          modelOverride: model,
          size,
          creditCostOverride: imageCreditCost,
        });
        // 单图调用总是返回单个结果对象
        results.push(r as EditImageResult);
      } catch (err) {
        failed += 1;
        lastError = err instanceof Error ? err.message : "生成失败";
      }
    }
  }

  return {
    images: results,
    total: n * images.length,
    succeeded: results.length,
    failed,
    lastError,
  };
}
