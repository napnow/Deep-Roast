import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { assertGalleryImageId } from "./gallery";
import { ApiError } from "@/server/http";

const imageId = "33333333-3333-4333-8333-333333333333";

describe("gallery image id validation", () => {
  it("accepts a uuid", () => {
    assert.equal(assertGalleryImageId(imageId), imageId);
  });

  it("rejects anything else with a stable code", () => {
    for (const bad of ["", "abc", "../etc/passwd", null, 12, `${imageId}x`]) {
      assert.throws(
        () => assertGalleryImageId(bad),
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 400 &&
          error.code === "INVALID_GALLERY_IMAGE_ID",
      );
    }
  });

  it("trims surrounding whitespace before validating", () => {
    assert.equal(assertGalleryImageId(`  ${imageId} `), imageId);
  });
});

describe("gallery retention markers", () => {
  it("publishing clears any stale retirement marker", () => {
    const source = readFileSync("src/server/services/gallery.ts", "utf8");
    assert.match(
      source,
      /publishedAt: new Date\(\), autoRetiredAt: null/,
      "publishing must reset the auto-retire marker",
    );
    assert.match(
      source,
      /if \(row\.autoRetiredAt\)/,
      "the idempotent branch must also clear a stale marker",
    );
  });

  it("the moderation removed list only holds works that left the gallery", () => {
    const source = readFileSync("src/server/services/gallery-query.ts", "utf8");
    assert.match(
      source,
      /status === "removed"\s*\n\s*\? and\(\s*\n\s*isNull\(imageGenerations\.publishedAt\)/,
      "a published work must never be listed as removed",
    );
  });
});
