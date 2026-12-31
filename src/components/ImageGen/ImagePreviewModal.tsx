"use client";

import { useActionFeedback } from "@/hooks/useActionFeedback";
import { copyText } from "@/lib/browser-actions";

import { useState } from "react";
import type { ImageRecord } from "@/types";
import { downloadImage } from "./imageUtils";
import ConfirmDialog from "@/components/ConfirmDialog";
import Dialog from "@/components/ui/Dialog";
import { AppIcon } from "@/components/ui/icons";
import SmartResultImage from "./SmartResultImage";
import PublishToGalleryButton from "./PublishToGalleryButton";

interface ImagePreviewModalProps {
  image: ImageRecord | null;
  onClose: () => void;
  onContinueEditing: (image: ImageRecord) => void;
  onDelete: (id: string) => void;
}

/** 大图预览弹窗：下载 / 复制提示词 / 删除 */
export default function ImagePreviewModal({
  image,
  onClose,
  onContinueEditing,
  onDelete,
}: ImagePreviewModalProps) {
  const copy = useActionFeedback(`${image?.id || ""}:copy`);
  const download = useActionFeedback(`${image?.id || ""}:download`);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [originalFailed, setOriginalFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  if (!image) return null;

  return (
    <Dialog open={Boolean(image)} onClose={onClose} label="大图预览">
      <div
        className="image-preview-modal fixed inset-0 z-50 flex flex-col"
        style={{ background: "rgba(0,0,0,0.82)" }}
        onClick={onClose}
      >
        <button
          type="button"
          onClick={onClose}
          className="mobile-image-preview-close flex md:hidden"
          aria-label="关闭大图预览"
        >
          <AppIcon name="close" size={16} />
        </button>

        {/* 顶部操作条 */}
        <div
          className="flex items-center justify-between px-4 py-3 shrink-0"
          style={{ background: "rgba(0,0,0,0.35)" }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="min-w-0">
            <p
              className="text-[13px] font-semibold truncate"
              style={{ color: "#f5e6d3" }}
            >
              {image.model} · {image.size}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="hidden md:flex w-10 h-10 rounded-full items-center justify-center shrink-0 transition-all duration-150 hover:bg-white/10"
            style={{ color: "#f5e6d3" }}
            aria-label="关闭大图预览"
          >
            <AppIcon name="close" size={16} />
          </button>
        </div>

        {/* 大图 */}
        <div className="image-preview-modal__stage flex-1 min-h-0 flex items-center justify-center p-3 overflow-hidden">
          <div
            onClick={(e) => e.stopPropagation()}
            className="preview-image-container"
          >
            <SmartResultImage
              key={image.id}
              record={image}
              className="preview-progressive-image"
              retryToken={retryToken}
              onOriginalErrorChange={setOriginalFailed}
            />
          </div>
        </div>

        {/* 底部操作区 */}
        <div
          className="image-preview-modal__footer shrink-0 px-4 pb-5 pt-3 space-y-2"
          style={{ background: "rgba(0,0,0,0.35)" }}
          onClick={(e) => e.stopPropagation()}
        >
          {originalFailed && (
            <div className="image-preview-load-error">
              <span role="status">原图加载失败，请检查网络后重试。</span>
              <button type="button" onClick={(event) => {
                event.currentTarget.closest("dialog")?.focus({ preventScroll: true });
                setRetryToken((value) => value + 1);
              }}>
                重新加载原图
              </button>
            </div>
          )}
          <p
            className="text-[12px] leading-relaxed max-h-16 overflow-y-auto"
            style={{ color: "rgba(245,230,211,0.85)" }}
          >
            {image.prompt}
          </p>
          <p
            className="text-[10px]"
            style={{ color: "rgba(245,230,211,0.75)" }}
          >
            {new Date(image.createdAt).toLocaleString("zh-CN")}
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => onContinueEditing(image)}
              className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all duration-150 active:scale-95"
              style={{
                background: "var(--accent)",
                color: "var(--accent-on)",
              }}
            >
              继续修改
            </button>
            <button
              disabled={download.status === "pending"}
              aria-busy={download.status === "pending"}
              onClick={() => {
                void download.run(
                  (signal) => downloadImage(image, signal),
                  "已发起下载",
                  "下载未完成，请检查网络后重试。",
                );
              }}
              className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all duration-150 active:scale-95"
              style={{
                background: "rgba(255,255,255,0.08)",
                color: "#f5e6d3",
                border: "1px solid rgba(255,255,255,0.15)",
              }}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
              >
                <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3" />
              </svg>
              {download.status === "pending"
                ? "准备下载…"
                : download.status === "success"
                  ? "已发起下载"
                  : "下载"}
            </button>
            <button
              disabled={copy.status === "pending"}
              aria-busy={copy.status === "pending"}
              onClick={() => {
                void copy.run(() => copyText(image.prompt), "提示词已复制");
              }}
              className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-medium transition-all duration-150 active:scale-95"
              style={{
                background: "rgba(255,255,255,0.08)",
                color: "#f5e6d3",
                border: "1px solid rgba(255,255,255,0.15)",
              }}
            >
              <svg
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
              >
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
              </svg>
              {copy.status === "pending"
                ? "正在复制…"
                : copy.status === "success"
                  ? "已复制"
                  : "复制提示词"}
            </button>
            <button
              onClick={() => setConfirmOpen(true)}
              className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-medium transition-all duration-150 active:scale-95"
              style={{
                background: "rgba(201,68,60,0.15)",
                color: "#e8827b",
                border: "1px solid rgba(201,68,60,0.35)",
              }}
            >
              删除
            </button>
          </div>
          {/* 发布成功后保持弹窗打开：用户通常会接着下载或复制提示词 */}
          <PublishToGalleryButton image={image} />
        </div>

        <ConfirmDialog
          open={confirmOpen}
          title="删除图片"
          message="确定删除这张图片？此操作不可撤销。"
          confirmText="删除"
          onConfirm={() => {
            onDelete(image.id);
            onClose();
          }}
          onClose={() => setConfirmOpen(false)}
        />
      </div>
    </Dialog>
  );
}
