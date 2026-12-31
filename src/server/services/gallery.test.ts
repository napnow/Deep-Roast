import assert from "node:assert/strict";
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
