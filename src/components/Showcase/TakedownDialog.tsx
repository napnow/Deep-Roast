"use client";

import { useEffect, useState } from "react";
import Dialog from "@/components/ui/Dialog";
import { apiJson, jsonBody } from "@/lib/client-api";
import { useToast } from "@/components/Toast";

interface TakedownDialogProps {
  image: { id: string; prompt: string } | null;
  onClose: () => void;
  onDone: (id: string) => void;
}

/** 下架原因弹窗：画廊卡片、大图、后台三处共用。 */
export default function TakedownDialog({
  image,
  onClose,
  onDone,
}: TakedownDialogProps) {
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (image) setReason("");
  }, [image]);

  async function submit() {
    if (!image || busy) return;
    setBusy(true);
    try {
      await apiJson("/api/admin/gallery/takedown", {
        method: "POST",
        ...jsonBody({ imageId: image.id, reason, action: "takedown" }),
      });
      toast("已下架");
      onDone(image.id);
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "下架失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={Boolean(image)} onClose={onClose} label="下架作品">
      <div
        className="p-5"
        style={{ background: "var(--bg-surface)", minWidth: 320 }}
      >
        <h3 className="admin-title text-base">下架这张作品</h3>
        <p className="mt-2 text-xs" style={{ color: "var(--text-muted)" }}>
          下架后画廊不再展示，作者图库仍保留并会看到原因。
        </p>
        <textarea
          className="rd-input mt-3 w-full"
          rows={3}
          maxLength={200}
          value={reason}
          placeholder="填写下架原因（1-200 字，作者可见）"
          onChange={(event) => setReason(event.target.value)}
        />
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="rd-bb is-visible" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="rd-bb is-visible is-danger"
            disabled={busy || !reason.trim()}
            onClick={() => void submit()}
          >
            {busy ? "处理中…" : "确认下架"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
