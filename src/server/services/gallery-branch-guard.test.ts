import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  shouldTryGalleryBranch,
  type GalleryBranchInput,
} from "./gallery-access";

/**
 * 穷举 4 个布尔的全部 16 种组合，期望值逐条写死（不用同一条公式现算，
 * 否则就是 eq(publishedAt, publishedAt) 那种同义反复）。
 * 只有「无本人记录 + 无 token + 无 owner + 私有 key」为 true。
 */
const TABLE: ReadonlyArray<{
  label: string;
  input: GalleryBranchInput;
  expected: boolean;
}> = [
  // hasOwnRecord = false
  { label: "0000 own=0 token=0 owner=0 private=0", input: { hasOwnRecord: false, hasToken: false, hasOwnerParam: false, isPrivateStorageKey: false }, expected: false },
  { label: "0001 own=0 token=0 owner=0 private=1", input: { hasOwnRecord: false, hasToken: false, hasOwnerParam: false, isPrivateStorageKey: true }, expected: true },
  { label: "0010 own=0 token=0 owner=1 private=0", input: { hasOwnRecord: false, hasToken: false, hasOwnerParam: true, isPrivateStorageKey: false }, expected: false },
  { label: "0011 own=0 token=0 owner=1 private=1", input: { hasOwnRecord: false, hasToken: false, hasOwnerParam: true, isPrivateStorageKey: true }, expected: false },
  { label: "0100 own=0 token=1 owner=0 private=0", input: { hasOwnRecord: false, hasToken: true, hasOwnerParam: false, isPrivateStorageKey: false }, expected: false },
  { label: "0101 own=0 token=1 owner=0 private=1", input: { hasOwnRecord: false, hasToken: true, hasOwnerParam: false, isPrivateStorageKey: true }, expected: false },
  { label: "0110 own=0 token=1 owner=1 private=0", input: { hasOwnRecord: false, hasToken: true, hasOwnerParam: true, isPrivateStorageKey: false }, expected: false },
  { label: "0111 own=0 token=1 owner=1 private=1", input: { hasOwnRecord: false, hasToken: true, hasOwnerParam: true, isPrivateStorageKey: true }, expected: false },
  // hasOwnRecord = true
  { label: "1000 own=1 token=0 owner=0 private=0", input: { hasOwnRecord: true, hasToken: false, hasOwnerParam: false, isPrivateStorageKey: false }, expected: false },
  { label: "1001 own=1 token=0 owner=0 private=1", input: { hasOwnRecord: true, hasToken: false, hasOwnerParam: false, isPrivateStorageKey: true }, expected: false },
  { label: "1010 own=1 token=0 owner=1 private=0", input: { hasOwnRecord: true, hasToken: false, hasOwnerParam: true, isPrivateStorageKey: false }, expected: false },
  { label: "1011 own=1 token=0 owner=1 private=1", input: { hasOwnRecord: true, hasToken: false, hasOwnerParam: true, isPrivateStorageKey: true }, expected: false },
  { label: "1100 own=1 token=1 owner=0 private=0", input: { hasOwnRecord: true, hasToken: true, hasOwnerParam: false, isPrivateStorageKey: false }, expected: false },
  { label: "1101 own=1 token=1 owner=0 private=1", input: { hasOwnRecord: true, hasToken: true, hasOwnerParam: false, isPrivateStorageKey: true }, expected: false },
  { label: "1110 own=1 token=1 owner=1 private=0", input: { hasOwnRecord: true, hasToken: true, hasOwnerParam: true, isPrivateStorageKey: false }, expected: false },
  { label: "1111 own=1 token=1 owner=1 private=1", input: { hasOwnRecord: true, hasToken: true, hasOwnerParam: true, isPrivateStorageKey: true }, expected: false },
];

describe("gallery branch guard", () => {
  it("covers all 16 combinations of the four booleans", () => {
    assert.equal(TABLE.length, 16);
    const keys = new Set(
      TABLE.map((row) =>
        [
          row.input.hasOwnRecord,
          row.input.hasToken,
          row.input.hasOwnerParam,
          row.input.isPrivateStorageKey,
        ].join("|"),
      ),
    );
    assert.equal(keys.size, 16, "every combination must appear exactly once");
  });

  it("only opens the branch for no own record, no token, no owner and a private key", () => {
    for (const row of TABLE) {
      assert.equal(shouldTryGalleryBranch(row.input), row.expected, row.label);
    }
    assert.equal(TABLE.filter((row) => row.expected).length, 1);
  });

  it("never opens the branch when the viewer already has a record", () => {
    for (const row of TABLE) {
      if (!row.input.hasOwnRecord) continue;
      assert.equal(shouldTryGalleryBranch(row.input), false, row.label);
    }
  });
});
