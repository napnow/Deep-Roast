import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decodeGalleryCursor,
  encodeGalleryCursor,
  normalizeGalleryLimit,
} from "./gallery-query";
import { ApiError } from "@/server/http";

const id = "44444444-4444-4444-8444-444444444444";

describe("gallery cursor", () => {
  it("round-trips a cursor", () => {
    const cursor = { publishedAt: "2026-12-31T09:00:00.000Z", id };
    assert.deepEqual(decodeGalleryCursor(encodeGalleryCursor(cursor)), cursor);
  });

  it("treats an absent cursor as the first page", () => {
    assert.equal(decodeGalleryCursor(null), null);
  });

  it("rejects malformed cursors with a stable code", () => {
    for (const bad of ["", "not-base64", Buffer.from("nope").toString("base64url")]) {
      assert.throws(
        () => decodeGalleryCursor(bad),
        (error: unknown) =>
          error instanceof ApiError && error.code === "INVALID_GALLERY_CURSOR",
      );
    }
  });

  it("rejects a cursor whose timestamp is not a date", () => {
    const raw = Buffer.from(`yesterday|${id}`).toString("base64url");
    assert.throws(
      () => decodeGalleryCursor(raw),
      (error: unknown) =>
        error instanceof ApiError && error.code === "INVALID_GALLERY_CURSOR",
    );
  });
});

describe("gallery limit", () => {
  it("defaults to 24", () => {
    assert.equal(normalizeGalleryLimit(null), 24);
  });

  it("accepts the 1-60 range", () => {
    assert.equal(normalizeGalleryLimit("1"), 1);
    assert.equal(normalizeGalleryLimit("60"), 60);
  });

  it("rejects out-of-range and non-integer values", () => {
    for (const bad of ["0", "61", "2.5", "abc", "-1"]) {
      assert.throws(
        () => normalizeGalleryLimit(bad),
        (error: unknown) =>
          error instanceof ApiError && error.code === "INVALID_GALLERY_PAGE",
      );
    }
  });
});
