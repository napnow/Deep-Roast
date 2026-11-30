"use client";

import { useEffect, useState } from "react";
import { apiJson } from "@/lib/client-api";
import type { ImageRecord } from "@/types";

const PAGE_SIZE = 50;

export function mergeGallerySearchRows(
  previous: readonly ImageRecord[],
  incoming: readonly ImageRecord[],
): ImageRecord[] {
  return [
    ...new Map(
      [...previous, ...incoming].map(image => [image.id, image]),
    ).values(),
  ];
}

export function useGallerySearch(
  term: string,
  account: string | null,
  refreshToken = "",
) {
  const [page, setPage] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState({ key: "", rows: [] as ImageRecord[], more: false, busy: false, error: false });
  const key = JSON.stringify([account, term, refreshToken]);
  useEffect(() => {
    setPage(0);
    setResult({ key, rows: [], more: false, busy: Boolean(term), error: false });
  }, [key, term]);

  useEffect(() => {
    if (!term || !account) return;
    const controller = new AbortController();
    // A reset can coincide with a page request. Never append to another query.
    const timer = window.setTimeout(async () => {
      setResult(current => ({ ...current, busy: true, error: false }));
      try {
        const params = new URLSearchParams({ q: term, limit: String(PAGE_SIZE + 1), offset: String(page * PAGE_SIZE) });
        const rows = await apiJson<ImageRecord[]>(`/api/image-history?${params}`, { signal: controller.signal, cache: "no-store" });
        if (controller.signal.aborted) return;
        setResult(current => {
          const previous = page && current.key === key ? current.rows : [];
          return {
            key,
            rows: mergeGallerySearchRows(previous, rows.slice(0, PAGE_SIZE)),
            more: rows.length > PAGE_SIZE,
            busy: false,
            error: false,
          };
        });
      } catch {
        if (!controller.signal.aborted) setResult(current => ({ ...current, busy: false, error: true }));
      }
    }, page ? 0 : 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, term, account, page, attempt]);
  return {
    rows: result.key === key ? result.rows : [],
    more: result.key === key && result.more,
    busy: Boolean(term) && (result.key !== key || result.busy),
    error: result.key === key && result.error,
    loadMore() { if (!result.busy && result.more) { setResult(current => ({ ...current, busy: true })); setPage(page + 1); } },
    retry() { setAttempt(value => value + 1); },
    refresh() {
      setPage(0);
      setResult(current => ({ ...current, rows: [], more: false, busy: Boolean(term), error: false }));
      setAttempt(value => value + 1);
    },
  };
}
