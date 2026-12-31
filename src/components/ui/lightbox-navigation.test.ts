import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveSwipeDirection } from "./lightbox-navigation";

describe("lightbox swipe", () => {
  it("ignores short or mostly vertical gestures", () => {
    assert.equal(resolveSwipeDirection(20, 0), 0);
    assert.equal(resolveSwipeDirection(80, 80), 0);
    assert.equal(resolveSwipeDirection(80, 60), 0);
  });

  it("maps a long horizontal drag to a direction", () => {
    assert.equal(resolveSwipeDirection(-140, 10), 1);
    assert.equal(resolveSwipeDirection(140, 10), -1);
  });
});
