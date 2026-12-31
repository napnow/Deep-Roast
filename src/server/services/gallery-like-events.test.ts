import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseGalleryLikeEvent, assertLikeIdsParam } from "./gallery-like-events";
import { ApiError } from "@/server/http";

describe("gallery like events", () => {
  it("parses a valid notification payload", () => {
    assert.deepEqual(parseGalleryLikeEvent('{"imageId":"a","likeCount":7}'), {
      imageId: "a",
      likeCount: 7,
    });
  });

  it("ignores malformed payloads instead of throwing", () => {
    for (const bad of [undefined, "", "not-json", "{}", '{"imageId":"a"}', '{"likeCount":3}', '{"imageId":"a","likeCount":"3"}']) {
      assert.equal(parseGalleryLikeEvent(bad), null);
    }
  });
});

describe("likes polling ids", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";

  it("accepts and de-duplicates uuid lists", () => {
    assert.deepEqual(assertLikeIdsParam(`${id},${other},${id}`), [id, other]);
  });

  it("rejects missing, empty, oversized and non-uuid input", () => {
    const tooMany = Array.from(
      { length: 61 },
      (_, index) => `${String(index).padStart(8, "0")}-1111-4111-8111-111111111111`,
    ).join(",");
    for (const bad of [null, "", " , ", "abc", tooMany]) {
      assert.throws(
        () => assertLikeIdsParam(bad),
        (error: unknown) =>
          error instanceof ApiError && error.code === "INVALID_GALLERY_LIKE_IDS",
      );
    }
  });
});
