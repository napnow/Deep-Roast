"use client";

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { lockPageScroll, unlockPageScroll } from "@/lib/scroll-lock";

const subscribe = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

interface DialogProps {
  open: boolean;
  onClose: () => void;
  label: string;
  className?: string;
  keepMounted?: boolean;
  /** Consume the system back gesture (Android/WeChat) to close this dialog instead of leaving the page. */
  historyGuard?: boolean;
  children: ReactNode;
}

/** Native top-layer modal: the browser owns inertness, focus and Escape order. */
export default function Dialog({
  open,
  onClose,
  label,
  className = "",
  keepMounted = false,
  historyGuard = false,
  children,
}: DialogProps) {
  const mounted = useSyncExternalStore(
    subscribe,
    clientSnapshot,
    serverSnapshot,
  );
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  const historyKeyRef = useRef<string | null>(null);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!mounted || !open || !dialog) return;
    const previous = document.activeElement;
    dialog.showModal();
    lockPageScroll();
    return () => {
      dialog.close();
      unlockPageScroll();
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [mounted, open]);

  // Optional history entry: on Android/HarmonyOS/WeChat the edge-swipe back
  // gesture otherwise navigates away from the page instead of closing the dialog.
  useEffect(() => {
    if (!mounted || !historyGuard) return;
    if (!open) {
      const key = historyKeyRef.current;
      historyKeyRef.current = null;
      // Closed by the UI (button/Escape): drop the entry we pushed on open.
      if (key && window.history.state?.__dialogHistoryKey === key) {
        window.history.back();
      }
      return;
    }
    if (historyKeyRef.current) return;
    const key = `dialog-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    historyKeyRef.current = key;
    window.history.pushState(
      { ...(window.history.state ?? {}), __dialogHistoryKey: key },
      "",
    );
  }, [mounted, open, historyGuard]);

  useEffect(() => {
    if (!open || !historyGuard) return;
    const onPopState = () => {
      if (!historyKeyRef.current) return;
      // The browser already consumed our entry; just close the dialog.
      historyKeyRef.current = null;
      closeRef.current();
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [open, historyGuard]);

  if (!mounted || (!open && !keepMounted)) return null;
  return createPortal(
    <dialog
      ref={dialogRef}
      className={`ui-modal-dialog ${className}`}
      tabIndex={-1}
      aria-label={label}
      aria-modal="true"
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        event.stopPropagation();
        const dialog = event.currentTarget;
        const focusable = Array.from(
          dialog.querySelectorAll<HTMLElement>(
            "button, input, select, textarea, a[href], summary, [tabindex]",
          ),
        ).filter((element) => {
          if (
            element.tabIndex < 0 ||
            element.matches(":disabled") ||
            element.closest("[inert]")
          )
            return false;
          if (
            !element.getClientRects().length ||
            getComputedStyle(element).visibility === "hidden"
          )
            return false;
          // Closed details can retain layout rectangles in Chromium. Only their
          // first summary participates in sequential keyboard navigation.
          for (
            let parent = element.parentElement;
            parent && parent !== dialog;
            parent = parent.parentElement
          ) {
            if (parent instanceof HTMLDetailsElement && !parent.open) {
              const summary = parent.querySelector(":scope > summary");
              if (!summary?.contains(element)) return false;
            }
          }
          return true;
        });
        const first = focusable[0];
        const last = focusable.at(-1);
        if (!first || !last) {
          event.preventDefault();
          dialog.focus();
        } else if (
          event.shiftKey &&
          (document.activeElement === first ||
            !dialog.contains(document.activeElement))
        ) {
          event.preventDefault();
          last.focus();
        } else if (
          !event.shiftKey &&
          (document.activeElement === last ||
            !dialog.contains(document.activeElement))
        ) {
          event.preventDefault();
          first.focus();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
      }}
      onClick={(event) => {
        // React portal events still bubble through their logical parent.
        event.stopPropagation();
        if (event.target === event.currentTarget) closeRef.current();
      }}
    >
      {children}
    </dialog>,
    document.body,
  );
}
