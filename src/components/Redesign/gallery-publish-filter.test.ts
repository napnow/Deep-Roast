import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { filterPublishedImages, imagePublishBadge } from "./redesign-ui";
import type { ImageRecord } from "@/types";

function image(overrides: Partial<ImageRecord>): ImageRecord {
  return {
    id: "i1",
    prompt: "p",
    model: "m",
    imageUrl: "/i.png",
    size: "1024x1024",
    createdAt: "2026-12-31T09:00:00.000Z",
    ...overrides,
  };
}

describe("gallery publish filter", () => {
  it("keeps everything when the toggle is off", () => {
    const list = [image({}), image({ id: "i2", publishedAt: "2026-12-31T09:00:00.000Z" })];
    assert.equal(filterPublishedImages(list, false).length, 2);
  });

  it("keeps only published images when the toggle is on", () => {
    const list = [image({}), image({ id: "i2", publishedAt: "2026-12-31T09:00:00.000Z" })];
    const result = filterPublishedImages(list, true);
    assert.deepEqual(result.map((item) => item.id), ["i2"]);
  });

  it("keeps a withdrawn-but-taken-down image under the published filter", () => {
    const list = [image({ id: "i3", publishedAt: null, takedownAt: "2026-12-31T10:00:00.000Z" })];
    assert.equal(filterPublishedImages(list, true).length, 1);
  });
});

describe("gallery publish badge", () => {
  it("labels taken-down images first", () => {
    assert.equal(imagePublishBadge(image({ publishedAt: "x", takedownAt: "y" })), "removed");
    assert.equal(imagePublishBadge(image({ takedownAt: "y" })), "removed");
  });

  it("labels published images", () => {
    assert.equal(imagePublishBadge(image({ publishedAt: "x" })), "gallery");
  });

  it("labels nothing for private images", () => {
    assert.equal(imagePublishBadge(image({})), null);
  });
});
