"use client";

import { useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import Dialog from "@/components/ui/Dialog";
import { AppIcon } from "@/components/ui/icons";
import { resolveSwipeDirection } from "./lightbox-navigation";

interface LightboxProps {
  open: boolean;
  label: string;
  onClose: () => void;
  children: ReactNode;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  historyGuard?: boolean;
}

/**
 * 大图外壳：Dialog 顶层 + 背景点击关闭 + 关闭按钮 + ←/→ 与左右滑动。
 * 内容（图片、说明、操作条）由调用方通过 children 传入。
 * 注意背景关闭只在“按下起点就是背景”时生效，否则拖选文字会被误关。
 */
export default function Lightbox({
  open,
  label,
  onClose,
  children,
  onPrev,
  onNext,
  hasPrev = false,
  hasNext = false,
  historyGuard = false,
}: LightboxProps) {
  const backdropDownRef = useRef(false);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  const canGoPrev = hasPrev && Boolean(onPrev);
  const canGoNext = hasNext && Boolean(onNext);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "ArrowLeft" && canGoPrev) {
      event.preventDefault();
      onPrev?.();
    } else if (event.key === "ArrowRight" && canGoNext) {
      event.preventDefault();
      onNext?.();
    }
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "touch") {
      swipeStartRef.current = { x: event.clientX, y: event.clientY };
    }
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start || event.pointerType !== "touch") return;
    const direction = resolveSwipeDirection(
      event.clientX - start.x,
      event.clientY - start.y,
    );
    if (direction === 1 && canGoNext) onNext?.();
    if (direction === -1 && canGoPrev) onPrev?.();
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      label={label}
      className="rd-lightbox-dialog"
      historyGuard={historyGuard}
    >
      <div
        className="rd-lightbox"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        onPointerDown={(event) => {
          backdropDownRef.current = event.target === event.currentTarget;
          handlePointerDown(event);
        }}
        onPointerUp={handlePointerUp}
        onClick={(event) => {
          if (backdropDownRef.current && event.target === event.currentTarget) {
            onClose();
          }
          backdropDownRef.current = false;
        }}
      >
        <figure>
          <button
            type="button"
            className="rd-lb-close"
            onClick={onClose}
            aria-label="关闭大图预览"
            title="关闭"
          >
            <AppIcon name="close" size={16} />
          </button>
          {canGoPrev && (
            <button
              type="button"
              className="rd-lb-nav is-prev"
              onClick={onPrev}
              aria-label="上一张"
            >
              <AppIcon name="chevron-left" size={18} />
            </button>
          )}
          {canGoNext && (
            <button
              type="button"
              className="rd-lb-nav is-next"
              onClick={onNext}
              aria-label="下一张"
            >
              <AppIcon name="chevron-right" size={18} />
            </button>
          )}
          {children}
        </figure>
      </div>
    </Dialog>
  );
}
