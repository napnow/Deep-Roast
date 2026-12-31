import { requireActiveUser } from "@/server/auth";
import { handleRoute } from "@/server/http";
import {
  GALLERY_LIKE_HEARTBEAT_MS,
  GALLERY_LIKE_STREAM_MAX_MS,
  subscribeGalleryLikeEvents,
} from "@/server/services/gallery-like-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/gallery/likes/stream — 点赞数实时推送（SSE）
export const GET = handleRoute(async (req) => {
  await requireActiveUser(req);

  const encoder = new TextEncoder();
  let unsubscribe = () => {};
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let lifetime: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const finish = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        if (heartbeat) clearInterval(heartbeat);
        if (lifetime) clearTimeout(lifetime);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          finish();
        }
      };

      write(`retry: 5000\n\n`);
      write(`event: ready\ndata: {}\n\n`);

      unsubscribe = subscribeGalleryLikeEvents((event) => {
        write(`data: ${JSON.stringify(event)}\n\n`);
      });

      // 心跳：既防 Caddy / Cloudflare 掐空闲连接，也让前端能判断「流是否被缓冲了」
      // （用真实事件而不是注释，否则 EventSource 的 onmessage 收不到，看门狗无从判断）
      heartbeat = setInterval(
        () => write(`data: {"heartbeat":true}\n\n`),
        GALLERY_LIKE_HEARTBEAT_MS,
      );
      // 上限存活时间，避免长期挂着的连接越积越多（前端会自动重连）
      lifetime = setTimeout(finish, GALLERY_LIKE_STREAM_MAX_MS);

      req.signal.addEventListener("abort", finish);
    },
    cancel() {
      closed = true;
      unsubscribe();
      if (heartbeat) clearInterval(heartbeat);
      if (lifetime) clearTimeout(lifetime);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // no-transform：禁止 Cloudflare 压缩/缓冲，否则流会被攒起来变成不实时
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
      Connection: "keep-alive",
    },
  });
});
