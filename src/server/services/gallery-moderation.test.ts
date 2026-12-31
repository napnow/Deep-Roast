import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertTakedownReason } from "./gallery-moderation";
import { ApiError } from "@/server/http";

describe("takedown reason", () => {
  it("accepts and trims a normal reason", () => {
    assert.equal(assertTakedownReason("  含暴力内容  "), "含暴力内容");
  });

  it("rejects empty, whitespace-only, oversized and non-string input", () => {
    for (const bad of ["", "   ", "x".repeat(201), null, 42, undefined]) {
      assert.throws(
        () => assertTakedownReason(bad),
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === "INVALID_GALLERY_REASON",
      );
    }
  });

  it("accepts exactly 200 characters", () => {
    assert.equal(assertTakedownReason("x".repeat(200)).length, 200);
  });
});
