"use client";
/* eslint-disable @next/next/no-img-element */

import { useCallback, useEffect, useRef, useState } from "react";
import Lightbox from "@/components/ui/Lightbox";
import { AppIcon } from "@/components/ui/icons";
import { useToast } from "@/components/Toast";
import { sizeAspect } from "@/components/Redesign/redesign-ui";
import { apiJson, jsonBody } from "@/lib/client-api";
import TakedownDialog from "./TakedownDialog";
import { shouldRefreshOnReturn } from "./gallery-visibility";
import { useGalleryFeed, type GalleryFeedItem } from "./useGalleryFeed";

interface ShowcaseViewProps {
  isAdmin: boolean;
  /** 画廊是否在前台；每次切回都会重新拉取第一页 */
  active?: boolean;
}

interface LikeState {
  likeCount: number;
  liked: boolean;
}

/**
 * 画廊主视图：瀑布流卡片 + 无限滚动 + 大图预览 + 管理员就地下架。
 * 自己是滚动容器（外层 `.workspace-view` 是 overflow:hidden，用默认视口做观察根永远不触发）。
 */
export default function ShowcaseView({ isAdmin, active = true }: ShowcaseViewProps) {
  const {
    items,
    loading,
    loadingMore,
    error,
    hasMore,
    loadMore,
    reload,
    removeItem,
  } = useGalleryFeed(active);
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [pending, setPending] = useState<GalleryFeedItem | null>(null);
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(new Set());
  // 点赞覆盖层：服务端返回的初值只在首次渲染时用，之后以这里为准。
  // 单独存一份而不是改 items，避免乐观更新破坏分页数组（append/removeItem 时不会带回旧值）。
  const [likeState, setLikeState] = useState<ReadonlyMap<string, LikeState>>(
    new Map(),
  );
  // ref 做即时去重（同一帧连点两次时 state 还没刷新），state 只负责渲染 aria-busy。
  const likeBusy = useRef<Set<string>>(new Set());
  const [likeBusyIds, setLikeBusyIds] = useState<ReadonlySet<string>>(new Set());
  const { toast } = useToast();
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  // 切回标签页刷新：记住切走时刻与「第一张可见卡片」的位置，刷新后把滚动位置还原回去
  const hiddenAtRef = useRef<number | null>(null);
  const anchorRef = useRef<{ id: string; offset: number } | null>(null);

  // 观察根是滚动容器本身；sentinel 在本组件内部，ref 在首次 effect 时已就绪。
  // 依赖里带上 items.length：每拉完一页重新 observe 一次，保证 sentinel 一直可见时也能继续触发。
  useEffect(() => {
    const root = scrollRef.current;
    const sentinel = sentinelRef.current;
    if (!root || !sentinel || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMore();
      },
      { root, rootMargin: "400px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, loadMore, items.length]);

  useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") {
        hiddenAtRef.current = Date.now();
        return;
      }
      const hiddenAt = hiddenAtRef.current;
      hiddenAtRef.current = null;
      if (!active || !shouldRefreshOnReturn(hiddenAt === null ? null : Date.now() - hiddenAt)) {
        return;
      }
      // 看大图或填下架原因时不打断
      if (openIndex !== null || pending !== null) return;

      const container = scrollRef.current;
      if (container) {
        const top = container.getBoundingClientRect().top;
        const first = [...container.querySelectorAll<HTMLElement>("[data-gallery-id]")]
          .find((el) => el.getBoundingClientRect().bottom > top);
        anchorRef.current = first?.dataset.galleryId
          ? {
              id: first.dataset.galleryId,
              offset: first.getBoundingClientRect().top - top,
            }
          : null;
      }
      void reload();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [active, openIndex, pending, reload]);

  // 列表刷新后把锚点卡片放回原来的屏幕位置，避免「切回来就跳回顶部」
  useEffect(() => {
    const anchor = anchorRef.current;
    const container = scrollRef.current;
    anchorRef.current = null;
    if (!anchor || !container) return;
    const el = container.querySelector<HTMLElement>(
      `[data-gallery-id="${anchor.id}"]`,
    );
    if (!el) return;
    const top = container.getBoundingClientRect().top;
    const delta = el.getBoundingClientRect().top - top - anchor.offset;
    if (Math.abs(delta) > 1) container.scrollTop += delta;
  }, [items]);

  // 点赞数实时：优先 SSE 推送，连不上（或流被代理缓冲）时退回 30 秒轮询
  useEffect(() => {
    if (!active) return;
    let source: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let watchdog: ReturnType<typeof setInterval> | null = null;
    let lastSeenAt = Date.now();

    function applyLikeCount(id: string, likeCount: number) {
      setLikeState((current) => {
        const prev = current.get(id);
        if (prev) {
          if (prev.likeCount === likeCount) return current;
          return new Map(current).set(id, { ...prev, likeCount });
        }
        const item = itemsRef.current.find((entry) => entry.id === id);
        if (!item || item.likeCount === likeCount) return current;
        return new Map(current).set(id, { likeCount, liked: item.liked });
      });
    }

    async function pollOnce() {
      const ids = itemsRef.current.map((item) => item.id);
      if (!ids.length) return;
      try {
        const data = await apiJson<{ items: { id: string; likeCount: number }[] }>(
          `/api/gallery/likes?ids=${encodeURIComponent(ids.join(","))}`,
        );
        for (const row of data.items) applyLikeCount(row.id, row.likeCount);
      } catch {
        // 兜底也失败就等下一轮，不影响浏览
      }
    }

    function startPolling() {
      if (pollTimer) return;
      void pollOnce();
      pollTimer = setInterval(() => {
        if (document.visibilityState === "visible") void pollOnce();
      }, 30_000);
    }

    function stopStream() {
      source?.close();
      source = null;
      if (watchdog) clearInterval(watchdog);
      watchdog = null;
    }

    if (typeof EventSource === "undefined") {
      startPolling();
    } else {
      source = new EventSource("/api/gallery/likes/stream");
      lastSeenAt = Date.now();
      source.onmessage = (event) => {
        lastSeenAt = Date.now();
        try {
          const data = JSON.parse(event.data) as {
            imageId?: string;
            likeCount?: number;
          };
          if (typeof data.imageId === "string" && typeof data.likeCount === "number") {
            applyLikeCount(data.imageId, data.likeCount);
          }
        } catch {
          // 心跳等非 JSON 负载直接忽略
        }
      };
      source.onerror = () => {
        // 断开了：EventSource 会自己重连，但若从未收到过消息，说明代理在缓冲，直接退回轮询
        if (Date.now() - lastSeenAt > 40_000) {
          stopStream();
          startPolling();
        }
      };
      // 看门狗：45 秒没收到任何消息（服务端每 25 秒心跳一次）就认为流不可用
      watchdog = setInterval(() => {
        if (Date.now() - lastSeenAt > 45_000) {
          stopStream();
          startPolling();
        }
      }, 15_000);
    }

    return () => {
      stopStream();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [active]);

  const closeLightbox = useCallback(() => setOpenIndex(null), []);
  const current = openIndex === null ? null : (items[openIndex] ?? null);
  const currentLike = current ? likeOf(current) : null;
  const currentLikePending = current ? likeBusyIds.has(current.id) : false;

  function markFailed(id: string) {
    setFailedIds((currentIds) => {
      if (currentIds.has(id)) return currentIds;
      const next = new Set(currentIds);
      next.add(id);
      return next;
    });
  }

  function likeOf(item: GalleryFeedItem): LikeState {
    return likeState.get(item.id) ?? { likeCount: item.likeCount, liked: item.liked };
  }

  function markLikeBusy(id: string, busy: boolean) {
    if (busy) likeBusy.current.add(id);
    else likeBusy.current.delete(id);
    setLikeBusyIds(new Set(likeBusy.current));
  }

  async function toggleLike(item: GalleryFeedItem) {
    if (likeBusy.current.has(item.id)) return;
    const before = likeOf(item);
    const nextLiked = !before.liked;
    // 先本地翻转，请求回来再用服务端数字校准（别人同时点赞时数量会对齐）。
    const optimistic: LikeState = {
      likeCount: Math.max(0, before.likeCount + (nextLiked ? 1 : -1)),
      liked: nextLiked,
    };
    markLikeBusy(item.id, true);
    setLikeState((current) => new Map(current).set(item.id, optimistic));
    try {
      const data = await apiJson<LikeState>("/api/gallery/like", {
        method: "POST",
        ...jsonBody({ imageId: item.id, liked: nextLiked }),
      });
      setLikeState((current) =>
        new Map(current).set(item.id, {
          likeCount: data.likeCount,
          liked: data.liked,
        }),
      );
    } catch {
      setLikeState((current) => new Map(current).set(item.id, before));
      toast("点赞失败");
    } finally {
      markLikeBusy(item.id, false);
    }
  }

  function likeLabel(item: GalleryFeedItem, liked: boolean) {
    return `${liked ? "取消赞" : "赞"}：${(item.prompt || "无提示词").slice(0, 10)}`;
  }

  function aspectOf(size: string) {
    const { w, h } = sizeAspect(size);
    return `${w} / ${h}`;
  }

  return (
    <div ref={scrollRef} className="showcase-view">
      <div className="rd-wrap">
        <div className="rd-gbar">
          <div className="rd-gbar__title">
            <h2>画廊</h2>
            <span>
              {loading ? "正在加载…" : `${items.length}${hasMore ? "+" : ""} 张作品`}
            </span>
          </div>
        </div>

        {loading && !items.length ? (
          <div className="rd-empty is-small">
            <p>正在加载画廊…</p>
          </div>
        ) : error && !items.length ? (
          <div className="rd-empty is-small">
            <p>{error}</p>
            <button type="button" className="rd-bb is-visible" onClick={reload}>
              重新加载
            </button>
          </div>
        ) : !items.length ? (
          <div className="rd-empty is-small">
            <p>画廊还空着，去图库发布第一张作品吧</p>
          </div>
        ) : (
          <div className="rd-grid">
            {items.map((item, index) => {
              const failed = failedIds.has(item.id);
              const like = likeOf(item);
              const likePending = likeBusyIds.has(item.id);
              return (
                <div
                  key={item.id}
                  className="rd-card is-showcase"
                  data-gallery-id={item.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`查看作品：${item.prompt || "无提示词"}`}
                  onClick={() => setOpenIndex(index)}
                  onKeyDown={(event) => {
                    // 卡片里有「下架」按钮，键盘事件会冒泡上来，只认卡片本身的按键。
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setOpenIndex(index);
                    }
                  }}
                >
                  {failed ? (
                    <p
                      className="rd-showcase-missing"
                      style={{ aspectRatio: aspectOf(item.size) }}
                    >
                      作品已不可见
                    </p>
                  ) : (
                    <img
                      src={item.thumbUrl}
                      alt={item.prompt || "画廊作品"}
                      loading="lazy"
                      decoding="async"
                      className="rd-showcase-img"
                      style={{ aspectRatio: aspectOf(item.size) }}
                      onError={() => markFailed(item.id)}
                    />
                  )}
                  <p className="rd-showcase-caption">
                    <span>{item.prompt || "无提示词"}</span>
                    <small>{item.model}</small>
                  </p>
                  {isAdmin && (
                    <button
                      type="button"
                      className="rd-bb is-visible is-danger rd-showcase-takedown"
                      onClick={(event) => {
                        event.stopPropagation();
                        setPending(item);
                      }}
                    >
                      下架
                    </button>
                  )}
                  <button
                    type="button"
                    className={`rd-showcase-like${like.liked ? " is-liked" : ""}`}
                    aria-pressed={like.liked}
                    aria-busy={likePending}
                    aria-label={likeLabel(item, like.liked)}
                    onClick={(event) => {
                      // 卡片本身是 role=button（打开大图），点赞不能顺带把大图打开。
                      event.stopPropagation();
                      void toggleLike(item);
                    }}
                  >
                    <AppIcon name="heart" size={13} />
                    <span>{like.likeCount}</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {items.length > 0 && (
          <div className="rd-more-wrap" aria-live="polite">
            {loadingMore ? (
              "正在加载更多…"
            ) : error ? (
              <button type="button" className="rd-bb is-visible" onClick={loadMore}>
                加载失败，重试
              </button>
            ) : hasMore ? (
              <button type="button" className="rd-bb is-visible" onClick={loadMore}>
                加载更多
              </button>
            ) : (
              "没有更多了"
            )}
          </div>
        )}

        <div ref={sentinelRef} style={{ height: 1 }} />
      </div>

      <Lightbox
        open={Boolean(current)}
        label="画廊作品"
        historyGuard
        onClose={closeLightbox}
        hasPrev={(openIndex ?? 0) > 0}
        hasNext={openIndex !== null && openIndex < items.length - 1}
        onPrev={() =>
          setOpenIndex((index) => (index === null ? null : Math.max(0, index - 1)))
        }
        onNext={() =>
          setOpenIndex((index) =>
            index === null ? null : Math.min(items.length - 1, index + 1),
          )
        }
      >
        {current && (
          <>
            <div className="rd-lb-media">
              <img src={current.imageUrl} alt={current.prompt || "画廊作品"} />
            </div>
            <figcaption>
              <div className="rd-lb-prompt">
                <p>{current.prompt || "未命名作品"}</p>
              </div>
              <div className="rd-lb-footer">
                <span className="rd-lb-meta">
                  {current.model} · {current.size}
                </span>
                <div className="rd-lb-actions">
                  <a
                    className="rd-bb is-visible"
                    href={current.imageUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <AppIcon name="maximize" size={13} />
                    查看原图
                  </a>
                  <button
                    type="button"
                    className="rd-bb is-visible"
                    onClick={() => void navigator.clipboard?.writeText(current.prompt)}
                  >
                    <AppIcon name="copy" size={13} />
                    复制提示词
                  </button>
                  <button
                    type="button"
                    className={`rd-bb is-visible${currentLike?.liked ? " is-liked" : ""}`}
                    aria-pressed={currentLike?.liked ?? false}
                    aria-busy={currentLikePending}
                    aria-label={likeLabel(current, currentLike?.liked ?? false)}
                    onClick={() => void toggleLike(current)}
                  >
                    <AppIcon name="heart" size={13} />
                    {currentLike?.liked ? "已赞" : "赞"} {currentLike?.likeCount ?? 0}
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      className="rd-bb is-visible is-danger"
                      onClick={() => setPending(current)}
                    >
                      下架
                    </button>
                  )}
                </div>
              </div>
            </figcaption>
          </>
        )}
      </Lightbox>

      <TakedownDialog
        image={pending}
        onClose={() => setPending(null)}
        onDone={(id) => {
          removeItem(id);
          setPending(null);
          setOpenIndex(null);
        }}
      />
    </div>
  );
}
