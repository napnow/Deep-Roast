/**
 * 点赞事件的进程内广播 + Postgres LISTEN 桥接。
 *
 * 写入侧用 `pg_notify` 发一条消息，这里用一个常驻连接 LISTEN，
 * 再扇出给本实例上所有 SSE 订阅者。这样多个 Next 实例各自 LISTEN 即可，
 * 不需要 Redis，也不需要在进程间做任何协调。
 */
import { Client } from "pg";
import { ApiError } from "@/server/http";

export const GALLERY_LIKE_CHANNEL = "deeproast_gallery_likes";
export const GALLERY_LIKE_HEARTBEAT_MS = 25_000;
export const GALLERY_LIKE_STREAM_MAX_MS = 30 * 60_000;

export interface GalleryLikeEvent {
  imageId: string;
  likeCount: number;
}

type Subscriber = (event: GalleryLikeEvent) => void;

interface ListenerState {
  subscribers: Set<Subscriber>;
  client: Client | null;
  connecting: boolean;
  retry: ReturnType<typeof setTimeout> | null;
  intervalMs: number;
}

const globalStore = globalThis as typeof globalThis & {
  __deeproastGalleryLikeListener?: ListenerState;
};

function state(): ListenerState {
  if (!globalStore.__deeproastGalleryLikeListener) {
    globalStore.__deeproastGalleryLikeListener = {
      subscribers: new Set(),
      client: null,
      connecting: false,
      retry: null,
      intervalMs: 1_000,
    };
  }
  return globalStore.__deeproastGalleryLikeListener;
}

export function parseGalleryLikeEvent(payload: string | undefined): GalleryLikeEvent | null {
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload) as Partial<GalleryLikeEvent>;
    if (typeof parsed.imageId !== "string" || !parsed.imageId) return null;
    if (typeof parsed.likeCount !== "number" || !Number.isFinite(parsed.likeCount)) return null;
    return { imageId: parsed.imageId, likeCount: parsed.likeCount };
  } catch {
    return null;
  }
}

function scheduleReconnect() {
  const s = state();
  if (s.retry) return;
  s.retry = setTimeout(() => {
    s.retry = null;
    void ensureListener();
  }, s.intervalMs);
  s.intervalMs = Math.min(s.intervalMs * 2, 30_000);
}

async function ensureListener() {
  const s = state();
  if (s.client || s.connecting) return;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return;

  s.connecting = true;
  const client = new Client({ connectionString });
  try {
    await client.connect();
    await client.query(`LISTEN ${GALLERY_LIKE_CHANNEL}`);
    client.on("notification", (message) => {
      const event = parseGalleryLikeEvent(message.payload);
      if (!event) return;
      for (const subscriber of [...s.subscribers]) {
        try {
          subscriber(event);
        } catch {
          s.subscribers.delete(subscriber);
        }
      }
    });
    const drop = () => {
      if (s.client === client) s.client = null;
      client.removeAllListeners();
      void client.end().catch(() => undefined);
      if (s.subscribers.size > 0) scheduleReconnect();
    };
    client.on("error", drop);
    client.on("end", drop);
    s.client = client;
    s.intervalMs = 1_000;
  } catch {
    void client.end().catch(() => undefined);
    scheduleReconnect();
  } finally {
    s.connecting = false;
  }
}

/** 订阅点赞事件；返回取消订阅函数（会自动启停 LISTEN 连接） */
export function subscribeGalleryLikeEvents(subscriber: Subscriber): () => void {
  const s = state();
  s.subscribers.add(subscriber);
  void ensureListener();
  return () => {
    s.subscribers.delete(subscriber);
  };
}

/** 测试用：读取当前状态 */
export function galleryLikeEventListenerState() {
  const s = state();
  return { subscribers: s.subscribers.size, connected: Boolean(s.client) };
}

export function assertLikeIdsParam(raw: string | null): string[] {
  if (!raw) {
    throw new ApiError("缺少作品编号", 400, "INVALID_GALLERY_LIKE_IDS");
  }
  const ids = [...new Set(raw.split(",").map((value) => value.trim()).filter(Boolean))];
  if (ids.length === 0 || ids.length > 60) {
    throw new ApiError("作品编号数量无效", 400, "INVALID_GALLERY_LIKE_IDS");
  }
  for (const id of ids) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      throw new ApiError("作品编号无效", 400, "INVALID_GALLERY_LIKE_IDS");
    }
  }
  return ids;
}
