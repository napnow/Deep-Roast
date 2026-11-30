import assert from "node:assert/strict";
import test from "node:test";
import type { ImageRecord } from "@/types";
import { mergeGallerySearchRows } from "./use-gallery-search";

function image(id: string, prompt = id): ImageRecord {
  return {
    id,
    prompt,
    model: "gpt-image-2",
    imageUrl: `/${id}.png`,
    size: "1024x1024",
    createdAt: "2026-11-30T00:00:00.000Z",
  };
}

test("merges later search pages without duplicating records", () => {
  const merged = mergeGallerySearchRows(
    [image("first"), image("shared", "old")],
    [image("shared", "fresh"), image("second")],
  );

  assert.deepEqual(merged.map((item) => item.id), ["first", "shared", "second"]);
  assert.equal(merged[1]?.prompt, "fresh");
});
