"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import TakedownDialog from "@/components/Showcase/TakedownDialog";
import { apiJson, jsonBody } from "@/lib/client-api";

import { sizeAspect } from "@/components/Redesign/redesign-ui";

interface AdminGalleryItem {
  id: string;
  thumbUrl: string;
  prompt: string;
  model: string;
  size: string;
  authorName?: string;
  /** 已撤回但仍带下架记录的作品为 null */
  publishedAt: string | null;
  takedownAt: string | null;
  takedownReason: string | null;
  /** 到期自动下架的时刻；为 null 表示不是自动下架的 */
  autoRetiredAt: string | null;
}

type Status = "published" | "removed" | "all";

const STATUS_OPTIONS: ReadonlyArray<[Status, string]> = [
  ["published", "已上架"],
  ["removed", "已下架"],
  ["all", "全部"],
];

// 恢复接口要求 reason 为 1-200 字，恢复本身不需要作者可见的原因
const RESTORE_REASON = "管理员恢复";

/** 复用图库的尺寸解析，避免第三份同等逻辑。 */
function aspectFromSize(size: string) {
  const { w, h } = sizeAspect(size);
  return `${w} / ${h}`;
}

function formatTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function AdminGalleryTab() {
  const [status, setStatus] = useState<Status>("published");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<AdminGalleryItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<AdminGalleryItem | null>(null);
  const [retentionDays, setRetentionDays] = useState<string>("0");
  const [savingRetention, setSavingRetention] = useState(false);
  const [retentionNote, setRetentionNote] = useState("");
  const [failedIds, setFailedIds] = useState<Set<string>>(new Set());
  /** 请求序号：搜索时输入很快，防止旧响应覆盖新结果 */
  const seqRef = useRef(0);

  const load = useCallback(
    async (nextStatus: Status, nextQuery: string, nextCursor: string | null) => {
      const seq = ++seqRef.current;
      setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams({ status: nextStatus });
        if (nextQuery.trim()) params.set("q", nextQuery.trim());
        if (nextCursor) params.set("cursor", nextCursor);
        const data = await apiJson<{
          items: AdminGalleryItem[];
          nextCursor: string | null;
        }>(`/api/admin/gallery?${params.toString()}`);
        if (seq !== seqRef.current) return;
        setItems((current) =>
          nextCursor ? [...current, ...data.items] : data.items,
        );
        setCursor(data.nextCursor);
      } catch (cause) {
        if (seq !== seqRef.current) return;
        setError(cause instanceof Error ? cause.message : "加载失败");
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void load(status, query, null);
  }, [load, status, query]);

  useEffect(() => {
    void (async () => {
      try {
        const data = await apiJson<{ galleryRetentionDays?: number }>(
          "/api/admin/site-settings",
        );
        setRetentionDays(String(data.galleryRetentionDays ?? 0));
      } catch {
        // 读不到就保持 0，不影响审核列表
      }
    })();
  }, []);

  async function saveRetention() {
    setSavingRetention(true);
    setRetentionNote("");
    try {
      const data = await apiJson<{ galleryRetentionDays?: number }>(
        "/api/admin/site-settings",
        { method: "PUT", ...jsonBody({ galleryRetentionDays: retentionDays }) },
      );
      setRetentionDays(String(data.galleryRetentionDays ?? 0));
      setRetentionNote("已保存");
    } catch (cause) {
      setRetentionNote(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setSavingRetention(false);
    }
  }

  async function restore(item: AdminGalleryItem) {
    setError("");
    try {
      await apiJson("/api/admin/gallery/takedown", {
        method: "POST",
        ...jsonBody({
          imageId: item.id,
          reason: RESTORE_REASON,
          action: "restore",
        }),
      });
      // 恢复是一步操作，直接重拉当前筛选：在「已下架」列表里它会消失
      void load(status, query, null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "恢复失败");
    }
  }

  return (
    <section>
      <div className="flex items-baseline justify-between mb-3">
        <div>
          <p className="admin-kicker">Gallery</p>
          <h2 className="admin-title text-base mt-1">画廊审核</h2>
        </div>
        <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
          {items.length}
        </span>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-[11.5px]">
        <span style={{ color: "var(--text-muted)" }}>画廊作品自动下架</span>
        <input
          className="rd-input"
          type="number"
          min={0}
          max={3650}
          value={retentionDays}
          aria-label="画廊作品保留天数"
          style={{ width: 88 }}
          onChange={(event) => setRetentionDays(event.target.value)}
        />
        <span style={{ color: "var(--text-muted)" }}>
          天（0 = 关闭）。到期只从画廊下架，作者图库与点赞保留；删除仍由你手动操作。
        </span>
        <button
          type="button"
          className="rd-bb is-visible"
          disabled={savingRetention}
          onClick={() => void saveRetention()}
        >
          {savingRetention ? "保存中…" : "保存"}
        </button>
        {retentionNote && (
          <span
            style={{
              color: retentionNote === "已保存" ? "var(--success)" : "var(--danger)",
            }}
          >
            {retentionNote}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <div className="rd-seg" role="group" aria-label="画廊状态筛选">
          {STATUS_OPTIONS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={status === value}
              onClick={() => setStatus(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          className="rd-input"
          type="search"
          value={query}
          placeholder="搜索提示词 / 作者 / 模型"
          aria-label="搜索画廊作品"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      {error ? (
        <p className="text-xs mb-3 text-[var(--danger)]" role="alert">
          {error}{" "}
          <button
            type="button"
            className="rd-bb is-visible"
            onClick={() => void load(status, query, null)}
          >
            重试
          </button>
        </p>
      ) : null}

      {loading && !items.length ? (
        <div
          className="rounded-[var(--radius-lg)] px-4 py-10 text-center text-xs"
          style={{
            background: "var(--bg-surface)",
            border: "1px dashed var(--border-strong)",
            color: "var(--text-muted)",
          }}
        >
          正在加载…
        </div>
      ) : !items.length ? (
        <div
          className="rounded-[var(--radius-lg)] px-4 py-10 text-center text-xs"
          style={{
            background: "var(--bg-surface)",
            border: "1px dashed var(--border-strong)",
            color: "var(--text-muted)",
          }}
        >
          {status === "removed"
            ? "没有被下架的作品"
            : status === "published"
              ? "还没有已上架的作品"
              : "画廊还空着"}
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 items-start">
          {items.map((item) => (
            <article key={item.id} className="rd-card" style={{ cursor: "default" }}>
              {failedIds.has(item.id) ? (
                <p
                  className="grid place-items-center min-h-[120px] m-0 text-[11.5px]"
                  style={{
                    color: "var(--text-muted)",
                    background: "var(--bg-canvas)",
                  }}
                >
                  作品已不可见
                </p>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={item.thumbUrl}
                  alt={item.prompt || "画廊作品"}
                  loading="lazy"
                  decoding="async"
                  className="rd-showcase-img"
                  style={{ aspectRatio: aspectFromSize(item.size) }}
                  onError={() =>
                    setFailedIds((current) => new Set(current).add(item.id))
                  }
                />
              )}
              <div className="flex flex-col gap-1 px-2.5 py-2 text-[11px]">
                <span className="truncate" title={item.prompt}>
                  {item.prompt || "无提示词"}
                </span>
                <span style={{ color: "var(--text-muted)" }}>
                  {item.authorName ?? "未知作者"} · {item.model}
                </span>
                <span className="tabular-nums" style={{ color: "var(--text-muted)" }}>
                  {item.publishedAt
                    ? `发布于 ${formatTime(item.publishedAt)}`
                    : "作者已撤回（曾被下架）"}
                </span>
                {item.takedownAt ? (
                  <span style={{ color: "var(--warning)" }}>
                    已下架 {formatTime(item.takedownAt)}
                    {item.takedownReason ? `：${item.takedownReason}` : ""}
                  </span>
                ) : item.autoRetiredAt ? (
                  <span style={{ color: "var(--text-muted)" }}>
                    到期自动下架 {formatTime(item.autoRetiredAt)}
                  </span>
                ) : null}
                <div className="flex gap-2 pt-1">
                  {item.takedownAt || item.autoRetiredAt ? (
                    <button
                      type="button"
                      className="rd-bb is-visible"
                      onClick={() => void restore(item)}
                    >
                      恢复
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="rd-bb is-visible is-danger"
                      onClick={() => setPending(item)}
                    >
                      下架
                    </button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {cursor ? (
        <div className="rd-more-wrap">
          <button
            type="button"
            className="rd-bb is-visible"
            disabled={loading}
            onClick={() => void load(status, query, cursor)}
          >
            {loading ? "加载中…" : "加载更多"}
          </button>
        </div>
      ) : null}

      <TakedownDialog
        image={pending}
        onClose={() => setPending(null)}
        onDone={() => {
          setPending(null);
          void load(status, query, null);
        }}
      />
    </section>
  );
}
