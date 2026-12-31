"use client";

import { useState } from "react";
import type { ImageRecord } from "@/types";
import { apiJson, jsonBody } from "@/lib/client-api";
import { useToast } from "@/components/Toast";

export default function PublishToGalleryButton({
  image,
  onChanged,
  compact = false,
}: {
  image: ImageRecord;
  onChanged?: () => void;
  /** 紧凑模式：只渲染按钮，不带下方说明（用于图库大图的工具条） */
  compact?: boolean;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [publishedAt, setPublishedAt] = useState(image.publishedAt ?? null);
  const takenDown = Boolean(image.takedownAt);

  if (takenDown) {
    return (
      <span className="text-[11px]" style={{ color: "var(--warning)" }}>
        已被管理员下架{image.takedownReason ? `：${image.takedownReason}` : ""}
      </span>
    );
  }

  async function toggle() {
    if (busy) return;
    setBusy(true);
    try {
      if (publishedAt) {
        await apiJson("/api/gallery/withdraw", {
          method: "POST",
          ...jsonBody({ imageId: image.id }),
        });
        setPublishedAt(null);
        toast("已从画廊撤回");
      } else {
        const result = await apiJson<{ publishedAt: string }>(
          "/api/gallery/publish",
          {
            method: "POST",
            ...jsonBody({ imageId: image.id }),
          },
        );
        setPublishedAt(result.publishedAt);
        toast("已发布到画廊");
      }
      onChanged?.();
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  if (compact) {
    return (
      <button
        type="button"
        className="rd-bb is-visible"
        disabled={busy}
        title="提示词与图片对所有登录用户可见"
        onClick={() => void toggle()}
      >
        {publishedAt ? "已在画廊 · 撤回" : "发布到画廊"}
      </button>
    );
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        className="rd-bb is-visible"
        disabled={busy}
        onClick={() => void toggle()}
      >
        {publishedAt ? "已在画廊 · 撤回" : "发布到画廊"}
      </button>
      <span className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
        提示词与图片对所有登录用户可见
      </span>
    </span>
  );
}
