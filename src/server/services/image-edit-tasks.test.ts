import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  calculateImageEditCost,
  normalizeImageEditRequest,
} from "./image-edit-tasks";

describe("image edit task normalization", () => {
  it("normalizes the legacy multi-image request into independent tasks", () => {
    const tasks = normalizeImageEditRequest(
      { image: ["a", "b"], prompt: "换背景" },
      "gpt-image-2",
    );
    assert.deepEqual(tasks, [
      {
        mode: "per-image",
        targetImage: "a",
        prompt: "换背景",
        targetIndex: 0,
      },
      {
        mode: "per-image",
        targetImage: "b",
        prompt: "换背景",
        targetIndex: 1,
      },
    ]);
  });

  it("keeps one target and one or more references for reference mode", () => {
    const tasks = normalizeImageEditRequest(
      {
        mode: "reference",
        targetImage: "target",
        referenceImages: ["ref-a", "ref-b"],
        prompt: "参考风格修改",
      },
      "gpt-image-2",
    );
    assert.deepEqual(tasks[0], {
      mode: "reference",
      targetImage: "target",
      referenceImages: ["ref-a", "ref-b"],
      prompt: "参考风格修改",
      targetIndex: 0,
    });
  });

  it("rejects self-reference and unsupported reference models", () => {
    assert.throws(
      () =>
        normalizeImageEditRequest(
          {
            mode: "reference",
            targetImage: "same",
            referenceImages: ["same"],
            prompt: "修改",
          },
          "gpt-image-2",
        ),
      /不能作为参考图/,
    );
    assert.throws(
      () =>
        normalizeImageEditRequest(
          {
            mode: "reference",
            targetImage: "target",
            referenceImages: ["ref"],
            prompt: "修改",
          },
          "grok-imagine-image",
        ),
      /参考图模式/,
    );

    for (const geminiModel of [
      "gemini-nano-banana-3-1k",
      "gemini-nano-banana-3-2k",
      "gemini-3.1-flash-image-1k",
      "gemini-3.1-flash-image-2k",
    ]) {
      const tasks = normalizeImageEditRequest(
        {
          mode: "reference",
          targetImage: "target",
          referenceImages: ["ref-1", "ref-2"],
          prompt: "参考融合",
        },
        geminiModel,
      );
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]?.mode, "reference");
    }
  });

  it("charges per task rather than per reference image", () => {
    const tasks = normalizeImageEditRequest(
      {
        mode: "reference",
        targetImage: "target",
        referenceImages: ["ref-a", "ref-b"],
        prompt: "修改",
      },
      "gpt-image-2",
    );
    assert.equal(calculateImageEditCost(tasks, 3), 3);
  });
});


it("preserves only the source of each edit target", () => {
  const tasks = normalizeImageEditRequest({ mode: "per-image", items: [
    { image: "a", sourceImageId: "source-a" },
    { image: "b", sourceImageId: "source-b" },
    { image: "upload" },
  ] }, "gpt-image-2");
  assert.deepEqual(tasks.map(task => task.sourceImageId), ["source-a", "source-b", undefined]);
  const [task] = normalizeImageEditRequest({ mode: "reference", targetImage: "b", referenceImages: ["a"], sourceImageId: "source-b" }, "gpt-image-2");
  assert.equal(task?.sourceImageId, "source-b");
});
