import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "@/server/http";
import {
  galleryRetirementCutoff,
  parseGalleryRetentionDays,
} from "./gallery-retention-input";
import {
  RETENTION_SWEEP_INTERVAL_MS,
  shouldRunRetentionSweep,
} from "./gallery-retention-clock";

describe("gallery retention input", () => {
  it("accepts 0-3650 integers as number or numeric string", () => {
    assert.equal(parseGalleryRetentionDays(0), 0);
    assert.equal(parseGalleryRetentionDays(7), 7);
    assert.equal(parseGalleryRetentionDays("30"), 30);
    assert.equal(parseGalleryRetentionDays(3650), 3650);
  });

  it("rejects negatives, decimals, garbage and out-of-range values", () => {
    for (const bad of [-1, 1.5, "abc", "", null, undefined, 3651, "07a"]) {
      assert.throws(
        () => parseGalleryRetentionDays(bad),
        (error: unknown) =>
          error instanceof ApiError && error.code === "INVALID_GALLERY_RETENTION",
      );
    }
  });

  it("disables retirement when the value is 0 and computes the cutoff otherwise", () => {
    assert.equal(galleryRetirementCutoff(0), null);
    assert.equal(galleryRetirementCutoff(-1), null);

    const now = new Date("2026-12-31T00:00:00.000Z");
    const cutoff = galleryRetirementCutoff(7, now);
    assert.ok(cutoff);
    assert.equal(
      (now.getTime() - cutoff.getTime()) / 86_400_000,
      7,
      "cutoff must sit exactly N days before now",
    );
  });
});

describe("retention sweep throttle", () => {
  it("always runs the first time", () => {
    assert.equal(shouldRunRetentionSweep(0, 1_000), true);
  });

  it("skips within the interval and runs once it has elapsed", () => {
    const now = 10_000_000;
    assert.equal(shouldRunRetentionSweep(now - 1_000, now), false);
    assert.equal(
      shouldRunRetentionSweep(now - RETENTION_SWEEP_INTERVAL_MS, now),
      true,
    );
  });
});
