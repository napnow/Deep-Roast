import assert from "node:assert/strict";
import test from "node:test";
import type { ImageRecord } from "@/types";
import {
  addGallerySelection,
  createGallerySelection,
  refreshGallerySelection,
  removeGallerySelection,
  selectedGalleryImages,
  toggleGallerySelection,
} from "./gallery-selection";

function image(id: string): ImageRecord {
  return {
    id,
    prompt: id,
    model: "gpt-image-2",
    imageUrl: `/${id}.png`,
    size: "1024x1024",
    createdAt: "2026-11-30T00:00:00.000Z",
  };
}

test("keeps selections that came from a later search page", () => {
  const pageTwo = image("page-two");
  let selection = toggleGallerySelection(createGallerySelection(), pageTwo);

  selection = refreshGallerySelection(selection, new Map());

  assert.deepEqual(selection.ids.has(pageTwo.id), true);
  assert.deepEqual(selectedGalleryImages(selection).map((item) => item.id), [pageTwo.id]);
});

test("removing visible results preserves selections from earlier queries", () => {
  const earlier = image("earlier-query");
  const visible = image("visible-now");
  let selection = addGallerySelection(createGallerySelection(), [earlier, visible]);

  selection = removeGallerySelection(selection, new Set([visible.id]));

  assert.deepEqual([...selection.ids], [earlier.id]);
  assert.deepEqual([...selection.images.keys()], [earlier.id]);
});

test("refreshes selected metadata without dropping later-page records", () => {
  const old = image("shared");
  const later = image("later");
  let selection = addGallerySelection(createGallerySelection(), [old, later]);
  const fresh = { ...old, prompt: "fresh metadata" };

  selection = refreshGallerySelection(selection, new Map([[old.id, fresh]]));

  assert.equal(selection.images.get(old.id)?.prompt, "fresh metadata");
  assert.equal(selection.images.get(later.id)?.prompt, "later");
});
