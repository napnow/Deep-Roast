import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertModerationTarget, assertTakedownReason } from "./gallery-moderation";
import { ApiError } from "@/server/http";

const published = new Date("2026-12-31T09:00:00.000Z");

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

describe("moderation target", () => {
  it("refuses to take down an image that is not in the gallery", () => {
    for (const row of [
      { publishedAt: null, takedownAt: null },
      { publishedAt: null, takedownAt: published },
    ]) {
      assert.throws(
        () => assertModerationTarget(row, "takedown"),
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 400 &&
          error.code === "GALLERY_NOT_PUBLISHED",
      );
    }
  });

  it("allows takedown for a published image", () => {
    assert.doesNotThrow(() =>
      assertModerationTarget({ publishedAt: published, takedownAt: null }, "takedown"),
    );
  });

  it("lifts the lock on a withdrawn image that still has a takedown record", () => {
    assert.doesNotThrow(() =>
      assertModerationTarget({ publishedAt: null, takedownAt: published }, "restore"),
    );
  });

  it("restores an image that was never taken down without complaining", () => {
    for (const row of [
      { publishedAt: published, takedownAt: null },
      { publishedAt: null, takedownAt: null },
    ]) {
      assert.doesNotThrow(() => assertModerationTarget(row, "restore"));
    }
  });
});
