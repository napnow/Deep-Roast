import assert from "node:assert/strict";
import test from "node:test";

import {
  GEMINI_IMAGE_1K_SIZE_OPTIONS,
  GEMINI_IMAGE_2K_SIZE_OPTIONS,
  GEMINI_IMAGE_MODEL_1K,
  GEMINI_IMAGE_MODEL_2K,
  GPT_IMAGE_SIZE_OPTIONS,
  NANO_BANANA_3_1K_SIZE_OPTIONS,
  NANO_BANANA_3_2K_SIZE_OPTIONS,
  NANO_BANANA_3_MODEL_1K,
  NANO_BANANA_3_MODEL_2K,
  geminiAspectRatio,
  geminiImageSize,
  geminiUpstreamModel,
  getImageSizeOptions,
  isGeminiImageModel,
  isGptImageModel,
  isNanoBanana3ImageModel,
} from "./image-model-capabilities";

test("all gpt-image-2 minor versions use the GPT exact-size workflow", () => {
  for (const model of [
    "gpt-image-2",
    "gpt-image-2.5-flare",
    "gpt-image-2.5-sunburst",
    "gpt-image-2.6-flare",
    "gpt-image-2.6-sunburst",
    "gpt-image-2.7",
  ]) {
    assert.equal(isGptImageModel(model), true, model);
  }
});

test("non GPT image models are not treated as crop models", () => {
  for (const model of [
    "gpt-image-1",
    "gpt-image-20",
    "gpt-6",
    "seedream-4",
    "grok-imagine",
    "gemini-3.1-flash-image-2k",
  ]) {
    assert.equal(isGptImageModel(model), false, model);
  }
});

test("image 2.6 models expose the GPT ratio presets", () => {
  assert.deepEqual(getImageSizeOptions("gpt-image-2.6-flare"), GPT_IMAGE_SIZE_OPTIONS);
  assert.deepEqual(getImageSizeOptions("gpt-image-2.6-sunburst"), GPT_IMAGE_SIZE_OPTIONS);
});

test("gemini image models expose 1K and 2K ratio presets and map ratios accurately", () => {
  assert.equal(isGeminiImageModel(GEMINI_IMAGE_MODEL_1K), true);
  assert.equal(isGeminiImageModel(GEMINI_IMAGE_MODEL_2K), true);
  assert.equal(isGeminiImageModel("gemini-3.1-flash-image"), false);
  assert.equal(geminiImageSize(GEMINI_IMAGE_MODEL_1K), "1K");
  assert.equal(geminiImageSize(GEMINI_IMAGE_MODEL_2K), "2K");
  assert.deepEqual(getImageSizeOptions(GEMINI_IMAGE_MODEL_1K), GEMINI_IMAGE_1K_SIZE_OPTIONS);
  assert.deepEqual(getImageSizeOptions(GEMINI_IMAGE_MODEL_2K), GEMINI_IMAGE_2K_SIZE_OPTIONS);
  assert.equal(geminiAspectRatio("1024x1024"), "1:1");
  assert.equal(geminiAspectRatio("1376x768"), "16:9");
  assert.equal(geminiAspectRatio("768x1376"), "9:16");
  assert.equal(geminiAspectRatio("2400x1792"), "4:3");
  assert.equal(geminiAspectRatio("1792x2400"), "3:4");
});

test("nano banana 3 models use their own measured 1K/2K presets", () => {
  assert.equal(isGeminiImageModel(NANO_BANANA_3_MODEL_1K), true);
  assert.equal(isGeminiImageModel(NANO_BANANA_3_MODEL_2K), true);
  assert.equal(isNanoBanana3ImageModel(NANO_BANANA_3_MODEL_1K), true);
  assert.equal(isNanoBanana3ImageModel(NANO_BANANA_3_MODEL_2K), true);
  assert.equal(isNanoBanana3ImageModel(GEMINI_IMAGE_MODEL_1K), false);
  assert.equal(geminiImageSize(NANO_BANANA_3_MODEL_1K), "1K");
  assert.equal(geminiImageSize(NANO_BANANA_3_MODEL_2K), "2K");
  assert.deepEqual(
    getImageSizeOptions(NANO_BANANA_3_MODEL_1K),
    NANO_BANANA_3_1K_SIZE_OPTIONS,
  );
  assert.deepEqual(
    getImageSizeOptions(NANO_BANANA_3_MODEL_2K),
    NANO_BANANA_3_2K_SIZE_OPTIONS,
  );
});

test("nano banana 3 exposes exactly five measured ratios and no 4K tier", () => {
  assert.deepEqual(
    NANO_BANANA_3_1K_SIZE_OPTIONS.map((option) => option.value),
    ["1024x1024", "1344x756", "756x1344", "1152x864", "864x1152"],
  );
  assert.deepEqual(
    NANO_BANANA_3_2K_SIZE_OPTIONS.map((option) => option.value),
    ["2048x2048", "2688x1512", "1512x2688", "2304x1728", "1728x2304"],
  );
  for (const option of [
    ...NANO_BANANA_3_1K_SIZE_OPTIONS,
    ...NANO_BANANA_3_2K_SIZE_OPTIONS,
  ]) {
    assert.doesNotMatch(option.label, /4K/i);
    assert.match(option.label, /^(1:1|16:9|9:16|4:3|3:4) \(/);
  }
  assert.equal(geminiAspectRatio("1344x756"), "16:9");
  assert.equal(geminiAspectRatio("756x1344"), "9:16");
  assert.equal(geminiAspectRatio("1152x864"), "4:3");
  assert.equal(geminiAspectRatio("864x1152"), "3:4");
  assert.equal(geminiAspectRatio("2688x1512"), "16:9");
  assert.equal(geminiAspectRatio("1512x2688"), "9:16");
  assert.equal(geminiAspectRatio("2304x1728"), "4:3");
  assert.equal(geminiAspectRatio("1728x2304"), "3:4");
  assert.equal(geminiAspectRatio("2048x2048"), "1:1");
});

test("gemini upstream aliases resolve per model family", () => {
  assert.equal(geminiUpstreamModel(GEMINI_IMAGE_MODEL_1K), "gemini-3.1-flash-image");
  assert.equal(geminiUpstreamModel(GEMINI_IMAGE_MODEL_2K), "gemini-3.1-flash-image");
  assert.equal(geminiUpstreamModel(NANO_BANANA_3_MODEL_1K), "gemini-nano-banana-3");
  assert.equal(geminiUpstreamModel(NANO_BANANA_3_MODEL_2K), "gemini-nano-banana-3");
  assert.throws(() => geminiUpstreamModel("gpt-image-2"), /未知的 Gemini 生图模型/);
});
