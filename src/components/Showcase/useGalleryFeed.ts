"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiJson } from "@/lib/client-api";

export interface GalleryFeedItem {
  id: string;
  imageUrl: string;
  thumbUrl: string;
  prompt: string;
  model: string;
  size: string;
  publishedAt: string;
  takedownAt: string | null;
  takedownReason: string | null;
  likeCount: number;
  liked: boolean;
}

interface GalleryFeedResponse {
  items: GalleryFeedItem[];
  nextCursor: string | null;
}

/**
 * 画廊游标分页：首屏一次，之后按 nextCursor 追加。
 * 用 inFlight ref 挡住并发请求（IntersectionObserver 与「加载更多」按钮可能同时触发）。
 *
 * `active` 为真时自动重新拉第一页：画廊视图挂载后不会卸载，
 * 但用户每次切回画廊都应该看到最新内容（例如刚在别处下架的作品），
 * 而不是要求刷新整站。
 */
export function useGalleryFeed(active = true) {
  const [items, setItems] = useState<GalleryFeedItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const load = useCallback(async (cursor: string | null) => {
    if (inFlight.current) return;
    inFlight.current = true;
    const isFirstPage = cursor === null;
    if (isFirstPage) setLoading(true);
    else setLoadingMore(true);
    setError(null);
    try {
      const data = await apiJson<GalleryFeedResponse>(
        `/api/gallery${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      setItems((current) =>
        isFirstPage ? data.items : [...current, ...data.items],
      );
      setNextCursor(data.nextCursor);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "加载失败");
    } finally {
      inFlight.current = false;
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void load(null);
  }, [active, load]);

  const loadMore = useCallback(() => {
    if (!nextCursor || inFlight.current) return;
    void load(nextCursor);
  }, [load, nextCursor]);

  const removeItem = useCallback((id: string) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const reload = useCallback(() => {
    void load(null);
  }, [load]);

  return {
    items,
    loading,
    loadingMore,
    error,
    hasMore: Boolean(nextCursor),
    loadMore,
    reload,
    removeItem,
  };
}
