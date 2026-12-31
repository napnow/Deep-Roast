import {
  geminiImageSize,
  geminiUpstreamModel,
} from "@/lib/image-model-capabilities";
import { ApiError } from "@/server/http";

export interface GeminiInlineImage {
  mimeType: string;
  data: string;
}

const DATA_URL_PATTERN = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i;
const DEFAULT_SSE_MAX_BYTES = 40 * 1024 * 1024;
const GEMINI_SAFETY_PATTERN =
  /PUBLIC_ERROR_[A-Z0-9_]*FILTER_FAILED|PUBLIC_ERROR_(?:UNSAFE_GENERATION|MINOR|SEXUAL|VIOLENCE|SAFETY|POLICY)|IMAGE_SAFETY|PROHIBITED|BLOCKLIST|RECITATION|content_policy_violation|安全过滤|内容安全/i;

/**
 * 渠道里保存的 Base URL 可能已经带了 /v1（OpenAI 兼容写法），
 * Gemini 原生接口挂在 /v1beta 下，需要先退回站点根路径。
 */
export function geminiImageRoot(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/(v1|v1beta)$/i, "");
}

/** Flow2API 只有流式接口能跑完长任务，非流式会被预览隧道提前掐断。 */
export function geminiGenerateUrl(baseUrl: string, model: string): string {
  return `${geminiImageRoot(baseUrl)}/v1beta/models/${geminiUpstreamModel(model)}:streamGenerateContent?alt=sse`;
}

function parseReferenceInlinePart(dataUrl: string): {
  inlineData: { mimeType: string; data: string };
} {
  const match = DATA_URL_PATTERN.exec(dataUrl.trim());
  if (!match) {
    throw new ApiError("参考图数据无效", 400, "INVALID_IMAGE");
  }
  return {
    inlineData: {
      mimeType: match[1]!.toLowerCase(),
      data: match[2]!,
    },
  };
}

export function buildGeminiImagePayload(opts: {
  prompt: string;
  aspectRatio: string;
  model: string;
  referenceImages?: string[];
  /** 多图「参考修改」模式：第 1 张为目标底图，其余为参考素材图 */
  anchorTargetFirst?: boolean;
}): unknown {
  const imageConfig: { aspectRatio: string; imageSize?: "1K" | "2K" } = {
    aspectRatio: opts.aspectRatio,
  };
  const size = geminiImageSize(opts.model);
  if (size === "2K") imageConfig.imageSize = size;

  const inlineParts = (opts.referenceImages ?? []).map(parseReferenceInlinePart);
  const effectivePrompt =
    opts.anchorTargetFirst && inlineParts.length > 1
      ? `第 1 张图为需要修改的目标原图，第 2${inlineParts.length > 2 ? ` 至 ${inlineParts.length}` : ""} 张图为参考素材图。请以第 1 张图为主体和基础构图，结合参考图按以下要求修改：\n${opts.prompt}`
      : opts.prompt;

  return {
    contents: [{ parts: [...inlineParts, { text: effectivePrompt }] }],
    generationConfig: {
      responseModalities: ["IMAGE"],
      imageConfig,
    },
  };
}

function firstInlineImage(value: unknown): GeminiInlineImage | null {
  const candidates = (value as { candidates?: unknown })?.candidates;
  if (!Array.isArray(candidates)) return null;
  for (const candidate of candidates) {
    const parts = (candidate as { content?: { parts?: unknown } })?.content?.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      const inline =
        (part as {
          inlineData?: { data?: unknown; mimeType?: unknown };
          inline_data?: { data?: unknown; mime_type?: unknown };
        })?.inlineData ?? (part as { inline_data?: unknown })?.inline_data;
      const data = (inline as { data?: unknown })?.data;
      if (typeof data !== "string" || !data) continue;
      const mimeType =
        (inline as { mimeType?: unknown; mime_type?: unknown })?.mimeType ??
        (inline as { mime_type?: unknown })?.mime_type;
      return {
        mimeType: typeof mimeType === "string" && mimeType ? mimeType : "image/png",
        data,
      };
    }
  }
  return null;
}

function buildSafetyApiError(mode: "generate" | "edit"): ApiError {
  const input = mode === "edit" ? "提示词或参考图" : "提示词";
  return new ApiError(
    `图片未通过上游内容审核，可能涉及上游内容限制。请检查并调整${input}后重试。`,
    400,
    "IMAGE_CONTENT_POLICY",
  );
}

function errorDetailText(rawError: unknown): string {
  if (typeof rawError === "string") return rawError;
  if (!rawError || typeof rawError !== "object") return "";
  const err = rawError as { code?: unknown; status?: unknown; message?: unknown };
  return [err.code, err.status, err.message]
    .filter((v): v is string => typeof v === "string" && v.length > 0)
    .join(" ");
}

/** 识别 Gemini / Flow2API 响应体（含非 200 JSON 与 SSE chunk）中的内容安全拦截。 */
export function geminiPolicyError(
  value: unknown,
  mode: "generate" | "edit",
): ApiError | null {
  if (!value || typeof value !== "object") return null;
  const blockReason = (
    value as { promptFeedback?: { blockReason?: unknown } }
  )?.promptFeedback?.blockReason;
  if (typeof blockReason === "string" && blockReason) {
    return buildSafetyApiError(mode);
  }
  const candidates = (value as { candidates?: unknown })?.candidates;
  if (Array.isArray(candidates)) {
    for (const candidate of candidates) {
      const finishReason = (candidate as { finishReason?: unknown })?.finishReason;
      if (
        typeof finishReason === "string" &&
        /SAFETY|PROHIBITED|BLOCKLIST|RECITATION/i.test(finishReason)
      ) {
        return buildSafetyApiError(mode);
      }
    }
  }
  const rawError = (value as { error?: unknown })?.error;
  if (rawError !== undefined && rawError !== null) {
    if (GEMINI_SAFETY_PATTERN.test(errorDetailText(rawError))) {
      return buildSafetyApiError(mode);
    }
  }
  return null;
}

/**
 * 上游 error 里少数可归因的环节问题，翻译成用户能读懂的中文。
 * 未命中时保留通用文案，避免把上游实现细节直接漏给前端。
 */
const UPSTREAM_CAUSE_MESSAGES: Array<{ pattern: RegExp; message: string }> = [
  {
    pattern: /Failed to obtain reCAPTCHA token/i,
    message: "上游打码服务暂时不可用，请稍后重试；持续失败请联系管理员",
  },
  {
    pattern: /BrowserContext\.new_page|Target closed|Browser has been closed/i,
    message: "上游浏览器实例已失效，请稍后重试；持续失败请联系管理员",
  },
  {
    pattern: /timed?\s?out|deadline exceeded/i,
    message: "上游生成超时，请稍后重试",
  },
];

/** 把上游 error 转成 ApiError：细节只进服务端日志，前端只拿到文案。 */
function buildUpstreamImageError(
  rawError: unknown,
  mode: "generate" | "edit",
): ApiError {
  const detail = errorDetailText(rawError).trim().slice(0, 300);
  if (detail) {
    console.error(`[gemini-image] 上游生成失败 (${mode}): ${detail}`);
  }
  const cause = UPSTREAM_CAUSE_MESSAGES.find(({ pattern }) => pattern.test(detail));
  return new ApiError(
    cause?.message ?? "上游图片服务请求失败",
    502,
    "UPSTREAM_IMAGE_ERROR",
  );
}

function extractGeminiStreamError(
  value: unknown,
  mode: "generate" | "edit",
): ApiError | null {
  const policy = geminiPolicyError(value, mode);
  if (policy) return policy;
  const rawError = (value as { error?: unknown })?.error;
  if (rawError !== undefined && rawError !== null) {
    return buildUpstreamImageError(rawError, mode);
  }
  return null;
}

export function extractGeminiInlineImage(value: unknown): GeminiInlineImage | null {
  return firstInlineImage(value);
}

/** 解析 SSE 事件流，返回最后一张完整图片。 */
export async function readGeminiSseImage(
  stream: ReadableStream<Uint8Array> | null,
  opts?: {
    mode?: "generate" | "edit";
    signal?: AbortSignal;
    maxBytes?: number;
  },
): Promise<GeminiInlineImage> {
  const mode = opts?.mode ?? "generate";
  const signal = opts?.signal;
  const maxBytes = opts?.maxBytes ?? DEFAULT_SSE_MAX_BYTES;
  if (signal?.aborted) {
    void stream?.cancel().catch(() => undefined);
    throw new ApiError("图片生成已取消", 499, "IMAGE_GENERATION_CANCELLED");
  }
  if (!stream) {
    throw new ApiError("上游图片服务未返回内容", 502, "UPSTREAM_IMAGE_ERROR");
  }
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let totalBytes = 0;
  let image: GeminiInlineImage | null = null;
  let policyBlock: ApiError | null = null;
  let upstreamError: ApiError | null = null;

  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const consumeLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    try {
      const parsed = JSON.parse(payload) as unknown;
      const found = firstInlineImage(parsed);
      if (found) image = found;
      const streamError = extractGeminiStreamError(parsed, mode);
      if (streamError) {
        if (streamError.code === "IMAGE_CONTENT_POLICY") {
          policyBlock = streamError;
        } else {
          upstreamError = streamError;
        }
      }
    } catch {
      /* 忽略非 JSON 的心跳行 */
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal?.aborted) {
        throw new ApiError("图片生成已取消", 499, "IMAGE_GENERATION_CANCELLED");
      }
      if (done) {
        buffer += decoder.decode();
        if (buffer.trim()) consumeLine(buffer);
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        void reader.cancel().catch(() => undefined);
        throw new ApiError("上游响应过大", 502, "UPSTREAM_RESPONSE_TOO_LARGE");
      }
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        consumeLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    }
  } catch (err) {
    if (signal?.aborted) {
      throw new ApiError("图片生成已取消", 499, "IMAGE_GENERATION_CANCELLED");
    }
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
  if (signal?.aborted) {
    throw new ApiError("图片生成已取消", 499, "IMAGE_GENERATION_CANCELLED");
  }
  if (!image) {
    if (policyBlock) throw policyBlock;
    if (upstreamError) throw upstreamError;
    throw new ApiError("上游未返回图片", 502, "UPSTREAM_IMAGE_ERROR");
  }
  return image;
}
