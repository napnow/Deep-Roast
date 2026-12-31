import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "@/server/http";
import { assertGalleryLiked } from "./gallery-likes";

describe("gallery like flag", () => {
  it("passes booleans through unchanged", () => {
    assert.equal(assertGalleryLiked(true), true);
    assert.equal(assertGalleryLiked(false), false);
  });

  it("rejects anything that is not a boolean", () => {
    for (const bad of ["true", "false", 1, 0, null, undefined, {}, []]) {
      assert.throws(
        () => assertGalleryLiked(bad),
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 400 &&
          error.code === "INVALID_GALLERY_LIKE",
      );
    }
  });
});
