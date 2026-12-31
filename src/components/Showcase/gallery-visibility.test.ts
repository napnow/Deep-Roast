import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GALLERY_VISIBILITY_REFRESH_MS,
  shouldRefreshOnReturn,
} from "./gallery-visibility";

describe("gallery visibility refresh", () => {
  it("ignores a return without a known hidden duration", () => {
    assert.equal(shouldRefreshOnReturn(null), false);
    assert.equal(shouldRefreshOnReturn(Number.NaN), false);
  });

  it("skips short switches away", () => {
    assert.equal(shouldRefreshOnReturn(5_000), false);
    assert.equal(shouldRefreshOnReturn(GALLERY_VISIBILITY_REFRESH_MS - 1), false);
  });

  it("refreshes once the tab has been hidden long enough", () => {
    assert.equal(shouldRefreshOnReturn(GALLERY_VISIBILITY_REFRESH_MS), true);
    assert.equal(shouldRefreshOnReturn(10 * 60_000), true);
  });
});
