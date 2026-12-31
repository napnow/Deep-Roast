import assert from "node:assert/strict";
import test from "node:test";
import {
  GEMINI_ASPECT_RATIOS,
  GEMINI_IMAGE_MODEL_1K,
  GEMINI_IMAGE_MODEL_2K,
  NANO_BANANA_3_MODEL_1K,
  NANO_BANANA_3_MODEL_2K,
} from "../../lib/image-model-capabilities";
import {
  buildGeminiImagePayload,
  extractGeminiInlineImage,
  geminiGenerateUrl,
  geminiImageRoot,
  geminiPolicyError,
  readGeminiSseImage,
} from "./gemini-image";

test("gemini url drops the openai style /v1 prefix", () => {
  assert.equal(
    geminiImageRoot("https://gateway.example/v1"),
    "https://gateway.example",
  );
  assert.equal(
    geminiImageRoot("https://gateway.example/v1beta/"),
    "https://gateway.example",
  );
  assert.equal(
    geminiGenerateUrl("https://gateway.example/v1", GEMINI_IMAGE_MODEL_1K),
    "https://gateway.example/v1beta/models/gemini-3.1-flash-image:streamGenerateContent?alt=sse",
  );
});

test("nano banana 3 generation urls use the nano banana upstream alias", () => {
  for (const model of [NANO_BANANA_3_MODEL_1K, NANO_BANANA_3_MODEL_2K]) {
    assert.equal(
      geminiGenerateUrl("https://gateway.example/v1beta/", model),
      "https://gateway.example/v1beta/models/gemini-nano-banana-3:streamGenerateContent?alt=sse",
    );
  }
});

test("1k payload omits imageSize while 2k requests it", () => {
  const one = buildGeminiImagePayload({
    prompt: "a red apple",
    aspectRatio: "9:16",
    model: GEMINI_IMAGE_MODEL_1K,
  }) as {
    contents: Array<{ parts: Array<{ text: string }> }>;
    generationConfig: {
      responseModalities: string[];
      imageConfig: { aspectRatio: string; imageSize?: string };
    };
  };
  assert.equal(one.contents[0]?.parts[0]?.text, "a red apple");
  assert.deepEqual(one.generationConfig.responseModalities, ["IMAGE"]);
  assert.deepEqual(one.generationConfig.imageConfig, { aspectRatio: "9:16" });

  const two = buildGeminiImagePayload({
    prompt: "a red apple",
    aspectRatio: "1:1",
    model: GEMINI_IMAGE_MODEL_2K,
  }) as { generationConfig: { imageConfig: Record<string, string> } };
  assert.deepEqual(two.generationConfig.imageConfig, {
    aspectRatio: "1:1",
    imageSize: "2K",
  });
});

test("nano banana 3 1k omits imageSize and 2k requests it for all five ratios", () => {
  for (const aspectRatio of GEMINI_ASPECT_RATIOS) {
    const one = buildGeminiImagePayload({
      prompt: "a red apple",
      aspectRatio,
      model: NANO_BANANA_3_MODEL_1K,
    }) as {
      contents: Array<{ parts: Array<{ text: string }> }>;
      generationConfig: {
        responseModalities: string[];
        imageConfig: { aspectRatio: string; imageSize?: string };
      };
    };
    assert.deepEqual(one.contents, [{ parts: [{ text: "a red apple" }] }]);
    assert.deepEqual(one.generationConfig.responseModalities, ["IMAGE"]);
    assert.deepEqual(one.generationConfig.imageConfig, { aspectRatio });

    const two = buildGeminiImagePayload({
      prompt: "a red apple",
      aspectRatio,
      model: NANO_BANANA_3_MODEL_2K,
    }) as { generationConfig: { imageConfig: Record<string, string> } };
    assert.deepEqual(two.generationConfig.imageConfig, {
      aspectRatio,
      imageSize: "2K",
    });
  }
});

test("inline image extraction understands camelCase and snake_case", () => {
  assert.deepEqual(
    extractGeminiInlineImage({
      candidates: [
        {
          content: {
            parts: [{ inlineData: { mimeType: "image/jpeg", data: "AAA" } }],
          },
        },
      ],
    }),
    { mimeType: "image/jpeg", data: "AAA" },
  );
  assert.deepEqual(
    extractGeminiInlineImage({
      candidates: [
        {
          content: {
            parts: [{ inline_data: { mime_type: "image/png", data: "BBB" } }],
          },
        },
      ],
    }),
    { mimeType: "image/png", data: "BBB" },
  );
  assert.equal(
    extractGeminiInlineImage({
      candidates: [{ content: { parts: [{ text: "working" }] } }],
    }),
    null,
  );
});

test("sse reader skips progress events and returns the final image", async () => {
  const chunks = [
    'data: {"candidates":[{"content":{"parts":[{"text":"started"}]}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"inlineData":{"mimeType":"image/jpeg","data":"AAAA"}}]}}]}',
  ];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(new TextEncoder().encode(chunk));
      }
      controller.close();
    },
  });
  assert.deepEqual(await readGeminiSseImage(stream), {
    mimeType: "image/jpeg",
    data: "AAAA",
  });
});

test("sse reader surfaces safety block and fails when upstream returns no image", async () => {
  const blockedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          'data: {"candidates":[{"finishReason":"IMAGE_SAFETY"}]}\n\n',
        ),
      );
      controller.close();
    },
  });
  await assert.rejects(readGeminiSseImage(blockedStream), /图片未通过上游内容审核/);

  const emptyStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          'data: {"candidates":[{"content":{"parts":[{"text":"started"}]}}]}\n\n',
        ),
      );
      controller.close();
    },
  });
  await assert.rejects(readGeminiSseImage(emptyStream), /上游未返回图片/);
});

test("buildGeminiImagePayload attaches inlineData parts in order and anchors multi-reference roles", () => {
  const single = buildGeminiImagePayload({
    prompt: "把背景改成海边日落",
    aspectRatio: "16:9",
    model: NANO_BANANA_3_MODEL_2K,
    referenceImages: ["data:image/jpeg;base64,QUFB"],
  }) as {
    contents: Array<{
      parts: Array<{
        text?: string;
        inlineData?: { mimeType: string; data: string };
      }>;
    }>;
    generationConfig: {
      imageConfig: { aspectRatio: string; imageSize?: string };
    };
  };
  assert.deepEqual(single.contents, [
    {
      parts: [
        { inlineData: { mimeType: "image/jpeg", data: "QUFB" } },
        { text: "把背景改成海边日落" },
      ],
    },
  ]);
  assert.deepEqual(single.generationConfig.imageConfig, {
    aspectRatio: "16:9",
    imageSize: "2K",
  });

  const multiRef = buildGeminiImagePayload({
    prompt: "换成参考图里的外套",
    aspectRatio: "3:4",
    model: NANO_BANANA_3_MODEL_1K,
    referenceImages: [
      "data:image/jpeg;base64,VEFSR0VU",
      "data:image/png;base64,UkVGMT==",
    ],
    anchorTargetFirst: true,
  }) as {
    contents: Array<{
      parts: Array<{
        text?: string;
        inlineData?: { mimeType: string; data: string };
      }>;
    }>;
  };
  assert.equal(multiRef.contents[0]?.parts.length, 3);
  assert.deepEqual(multiRef.contents[0]?.parts[0], {
    inlineData: { mimeType: "image/jpeg", data: "VEFSR0VU" },
  });
  assert.deepEqual(multiRef.contents[0]?.parts[1], {
    inlineData: { mimeType: "image/png", data: "UkVGMT==" },
  });
  assert.match(multiRef.contents[0]?.parts[2]?.text ?? "", /第\s*1\s*张图/);
  assert.match(multiRef.contents[0]?.parts[2]?.text ?? "", /换成参考图里的外套/);
});

test("sse reader maps Flow2API error chunks for safety filters and aborts on signal", async () => {
  const flowSafetyStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          'data: {"candidates":[{"content":{"parts":[{"text":"上传 1 张参考图片...\\n"}]}}]}\n\n' +
            'data: {"error":{"code":500,"message":"Flow frontend RPC rejected: rpc=ogiZ0b, error=PUBLIC_ERROR_PROMINENT_PEOPLE_FILTER_FAILED","status":"INTERNAL"}}\n\n',
        ),
      );
      controller.close();
    },
  });
  await assert.rejects(
    readGeminiSseImage(flowSafetyStream, { mode: "edit" }),
    (err: unknown) =>
      err instanceof Error &&
      "code" in err &&
      (err as { code?: string }).code === "IMAGE_CONTENT_POLICY" &&
      /提示词或参考图/.test(err.message),
  );

  const controller = new AbortController();
  controller.abort();
  const neverClosingStream = new ReadableStream<Uint8Array>({
    start() {},
  });
  await assert.rejects(
    readGeminiSseImage(neverClosingStream, { signal: controller.signal }),
    /取消|abort/i,
  );

  // Mid-stream abort when underlying reader rejects with AbortError
  const midController = new AbortController();
  const midAbortStream = new ReadableStream<Uint8Array>({
    pull() {
      return new Promise((_, reject) => {
        midController.signal.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    },
  });
  const pendingMid = readGeminiSseImage(midAbortStream, {
    mode: "edit",
    signal: midController.signal,
  });
  midController.abort();
  await assert.rejects(
    pendingMid,
    (err: unknown) =>
      err instanceof Error &&
      "code" in err &&
      (err as { code?: string; status?: number }).code ===
        "IMAGE_GENERATION_CANCELLED" &&
      (err as { status?: number }).status === 499,
  );

  // Non-200 HTTP Gemini/Flow2API safety JSON payload helper
  const celebrityPolicy = geminiPolicyError(
    {
      error: {
        code: 400,
        status: "INVALID_ARGUMENT",
        message: "Flow frontend RPC rejected: error=PUBLIC_ERROR_CELEBRITY_FILTER_FAILED",
      },
    },
    "edit",
  );
  assert.equal(celebrityPolicy?.status, 400);
  assert.equal(celebrityPolicy?.code, "IMAGE_CONTENT_POLICY");
  assert.match(celebrityPolicy?.message ?? "", /提示词或参考图/);
});

test("sse reader turns known upstream failures into actionable messages", async () => {
  const errorStream = (message: string) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({ error: { code: 500, message, status: "INTERNAL" } })}\n\n`,
          ),
        );
        controller.close();
      },
    });

  const cases: Array<[string, RegExp]> = [
    ["生成失败: Failed to obtain reCAPTCHA token", /打码/],
    ["BrowserContext.new_page: Target closed", /浏览器实例/],
    ["生成失败: upstream deadline exceeded", /超时/],
  ];
  for (const [message, expected] of cases) {
    await assert.rejects(
      readGeminiSseImage(errorStream(message), { mode: "generate" }),
      (err: unknown) =>
        err instanceof Error &&
        (err as { code?: string }).code === "UPSTREAM_IMAGE_ERROR" &&
        (err as { status?: number }).status === 502 &&
        expected.test(err.message),
    );
  }

  // 无法归因的上游错误仍然回通用文案，不泄露上游实现细节
  await assert.rejects(
    readGeminiSseImage(errorStream("unexpected upstream failure"), {
      mode: "generate",
    }),
    (err: unknown) =>
      err instanceof Error &&
      (err as { code?: string }).code === "UPSTREAM_IMAGE_ERROR" &&
      err.message === "上游图片服务请求失败",
  );

  // 内容安全拦截不能被"上游失败"覆盖
  await assert.rejects(
    readGeminiSseImage(errorStream("error=PUBLIC_ERROR_CELEBRITY_FILTER_FAILED"), {
      mode: "generate",
    }),
    (err: unknown) =>
      err instanceof Error &&
      (err as { code?: string }).code === "IMAGE_CONTENT_POLICY",
  );
});
