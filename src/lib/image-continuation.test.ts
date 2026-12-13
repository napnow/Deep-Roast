import assert from "node:assert/strict";
import test from "node:test";

import type { ImageRecord } from "@/types";
import { createImageContinuationDraft } from "./image-continuation";

test("续作保留原提示词作为参考，但不把它当成修改指令", () => {
  const image: ImageRecord = {
    id: "image-1",
    prompt: "雨后的木质咖啡馆，暖色胶片风格",
    model: "gemini-nano-banana-3-2k",
    imageUrl: "https://example.com/generated.webp",
    size: "2688x1512",
    createdAt: "2026-08-26T09:00:00.000Z",
  };

  assert.deepEqual(createImageContinuationDraft(image), {
    prompt: "",
    sourcePrompt: image.prompt,
    sourceModel: "gemini-nano-banana-3-2k",
    size: image.size,
    count: 1,
    styleId: "",
    styleColor: "",
    styleTexture: "",
    refs: [{ preview: image.imageUrl, base64: image.imageUrl, sourceImageId: image.id }],
  });
});
