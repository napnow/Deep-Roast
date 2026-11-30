import type { ImageRecord } from "@/types";

export interface GallerySelection {
  ids: Set<string>;
  images: Map<string, ImageRecord>;
}

export function createGallerySelection(): GallerySelection {
  return { ids: new Set(), images: new Map() };
}

export function toggleGallerySelection(
  current: GallerySelection,
  image: ImageRecord,
): GallerySelection {
  const ids = new Set(current.ids);
  const images = new Map(current.images);
  if (ids.delete(image.id)) {
    images.delete(image.id);
  } else {
    ids.add(image.id);
    images.set(image.id, image);
  }
  return { ids, images };
}

export function addGallerySelection(
  current: GallerySelection,
  additions: readonly ImageRecord[],
): GallerySelection {
  const ids = new Set(current.ids);
  const images = new Map(current.images);
  for (const image of additions) {
    ids.add(image.id);
    images.set(image.id, image);
  }
  return { ids, images };
}

export function removeGallerySelection(
  current: GallerySelection,
  removedIds: ReadonlySet<string>,
): GallerySelection {
  const ids = new Set(current.ids);
  const images = new Map(current.images);
  for (const id of removedIds) {
    ids.delete(id);
    images.delete(id);
  }
  return { ids, images };
}

export function refreshGallerySelection(
  current: GallerySelection,
  knownImages: ReadonlyMap<string, ImageRecord>,
): GallerySelection {
  const images = new Map(current.images);
  let changed = false;
  for (const id of current.ids) {
    const image = knownImages.get(id);
    if (image && image !== images.get(id)) {
      images.set(id, image);
      changed = true;
    }
  }
  return changed ? { ids: current.ids, images } : current;
}

export function selectedGalleryImages(selection: GallerySelection): ImageRecord[] {
  return [...selection.ids]
    .map((id) => selection.images.get(id))
    .filter((image): image is ImageRecord => Boolean(image));
}
