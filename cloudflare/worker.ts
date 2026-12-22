import { createApp, type AppDeps } from "../server/app.ts";
import { Slides } from "../server/repo/slides.ts";
import { Talks } from "../server/repo/talks.ts";
import { Timelines } from "../server/repo/timelines.ts";
import {
  cloudflareKvFactory,
  type CloudflareKvNamespace,
} from "../server/repo/cloudflare_kv.ts";
import type { PendingPost } from "../server/relay/hub.ts";
import type { Down } from "../packages/zenpre/schemas.ts";
import { type } from "arktype";
import {
  ActionSchema,
  POST_TEXT_MAX_GRAPHEMES,
} from "../packages/zenpre/schemas.ts";
import { genPublicId } from "../packages/zenpre/keys.ts";
import { TokenBucket } from "../server/relay/rate_limit.ts";

declare class WebSocketPair {
  0: WebSocket;
  1: WebSocket;
}

declare const WebSocketPair: {
  new (): WebSocketPair;
};

type Env = {
  ZENPRE_KV: CloudflareKvNamespace;
  TALK_ROOM: DurableObjectNamespace;
  ASSETS?: { fetch(request: Request): Promise<Response> };
};

type DurableObjectNamespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
};

class CloudflareHubRegistry {
  constructor(private env: Env) {}

  async pendingPosts(talkId: string): Promise<PendingPost[]> {
    const stub = this.env.TALK_ROOM.get(
      this.env.TALK_ROOM.idFromName(talkId),
    );
    const response = await stub.fetch(
      new Request(`https://talk.internal/${talkId}/pending`),
    );
    if (!response.ok) return [];
    return await response.json() as PendingPost[];
  }

  async publishStage(talkId: string, down: Down): Promise<void> {
    const stub = this.env.TALK_ROOM.get(
      this.env.TALK_ROOM.idFromName(talkId),
    );
    await stub.fetch(
      new Request(`https://talk.internal/${talkId}/publish`, {
        method: "POST",
        body: JSON.stringify(down),
        headers: { "content-type": "application/json" },
      }),
    );
  }
}

function graphemeLength(value: string): number {
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (Segmenter) {
    return [...new Segmenter(undefined, { granularity: "grapheme" }).segment(value)]
      .length;
  }
  return [...value].length;
}

export class TalkDurableObject {
  private sockets = new Set<WebSocket>();
  private modSockets = new Set<WebSocket>();
  private pending: PendingPost[] = [];
  private env: Env;

  constructor(_state: unknown, env: Env) {
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const talkId = parts[0];

    if (parts[1] === "pending") {
      return Response.json([...this.pending]);
    }

    if (parts[1] === "publish" && request.method === "POST") {
      const down = await request.json() as Down;
      this.broadcast(down);
      return new Response("ok");
    }

    if (parts[1] !== "ws") return new Response("not found", { status: 404 });

    const role = url.searchParams.get("role") ?? "audience";
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const audienceId = role === "presenter"
      ? "presenter"
      : role === "moderator"
      ? `mod:${genPublicId()}`
      : genPublicId();

    this.sockets.add(server);
    if (role !== "audience") this.modSockets.add(server);

    const now = Date.now();
    const reactionBucket = new TokenBucket(5, 5, now);
    const focusBucket = new TokenBucket(10, 10, now);
    const postBucket = new TokenBucket(1, 0.1, now);
    const voteBucket = new TokenBucket(1, 1, now);

    const send = (down: Down) => {
      if (server.readyState === WebSocket.OPEN) {
        server.send(JSON.stringify(down));
      }
    };

    const cleanup = () => {
      this.sockets.delete(server);
      this.modSockets.delete(server);
      this.broadcastCount();
    };

    server.addEventListener("open", () => {
      this.broadcastCount();
    });
    server.addEventListener("close", cleanup);
    server.addEventListener("error", cleanup);
    server.addEventListener("message", async (event: MessageEvent) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(
          typeof event.data === "string" ? event.data : "",
        );
      } catch {
        send({ kind: "error", code: "invalid", detail: "bad json" });
        return;
      }
      const action = ActionSchema(parsed);
      if (action instanceof type.errors) {
        send({
          kind: "error",
          code: "invalid",
          detail: action.summary,
        });
        return;
      }

      switch (action.type) {
        case "join": {
          let lastFocus: unknown = null;
          const stored = await this.env.ZENPRE_KV.get(
            `last_focus:${talkId}`,
            "text",
          );
          if (typeof stored === "string") {
            try {
              lastFocus = JSON.parse(stored);
            } catch {
              lastFocus = null;
            }
          }
          send({
            kind: "welcome",
            audience_id: audienceId,
            role: role as "presenter" | "moderator" | "audience",
            count: this.sockets.size,
            ...(lastFocus &&
                (lastFocus as { type?: string }).type === "focus"
              ? { last_focus: lastFocus }
              : {}),
          });
          break;
        }
        case "focus":
          if (role !== "presenter") {
            send({ kind: "error", code: "forbidden" });
            break;
          }
          if (!focusBucket.take(Date.now())) {
            send({ kind: "error", code: "rate_limited" });
            break;
          }
          await this.env.ZENPRE_KV.put(
            `last_focus:${talkId}`,
            JSON.stringify(action),
            { expirationTtl: 24 * 60 * 60 },
          );
          this.broadcast({
            kind: "action",
            action,
            from: audienceId,
            ts: Date.now(),
          });
          break;
        case "reaction":
          if (!reactionBucket.take(Date.now())) {
            send({ kind: "error", code: "rate_limited" });
          } else {
            this.broadcast({
              kind: "action",
              action,
              from: audienceId,
              ts: Date.now(),
            });
          }
          break;
        case "post":
          if (graphemeLength(action.text) > POST_TEXT_MAX_GRAPHEMES) {
            send({
              kind: "error",
              code: "invalid",
              detail: `text exceeds ${POST_TEXT_MAX_GRAPHEMES} graphemes`,
            });
            break;
          }
          if ("post_id" in action) {
            if (role === "audience") {
              send({ kind: "error", code: "forbidden" });
            } else {
              this.broadcast({
                kind: "action",
                action,
                from: audienceId,
                ts: Date.now(),
              });
            }
          } else {
            if (!postBucket.take(Date.now())) {
              send({ kind: "error", code: "rate_limited" });
            } else {
              const down: Down = {
                kind: "action",
                action,
                from: audienceId,
                ts: Date.now(),
              };
              this.pending.push({
                text: action.text,
                from: audienceId,
                ts: down.ts,
              });
              if (this.pending.length > 100) this.pending.shift();
              this.broadcastMod(down);
            }
          }
          break;
        case "vote":
          if (!voteBucket.take(Date.now())) {
            send({ kind: "error", code: "rate_limited" });
          } else {
            this.broadcast({
              kind: "action",
              action,
              from: audienceId,
              ts: Date.now(),
            });
          }
          break;
      }
    });

    return new Response(null, {
      status: 101,
      webSocket: client,
    } as ResponseInit & { webSocket: WebSocket });
  }

  private broadcast(down: Down) {
    for (const socket of this.sockets) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(down));
      }
    }
  }

  private broadcastMod(down: Down) {
    for (const socket of this.modSockets) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(down));
      }
    }
  }

  private broadcastCount() {
    this.broadcast({
      kind: "count",
      count: this.sockets.size,
    });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (
      env.ASSETS &&
      (url.pathname.startsWith("/_next/") ||
        /\/[^/]+\.(?:js|css|png|svg|ico|webmanifest)$/.test(url.pathname) ||
        url.pathname === "/AGENTS.md")
    ) {
      return await env.ASSETS.fetch(request);
    }

    const wsMatch = /^\/api\/talks\/([^/]+)\/ws$/.exec(url.pathname);
    if (wsMatch) {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response("expected websocket", { status: 426 });
      }
      const namespace = cloudflareKvFactory(env.ZENPRE_KV);
      const talks = new Talks(namespace);
      const talkId = wsMatch[1];
      if (!(await talks.get(talkId))) {
        return new Response("talk not found", { status: 404 });
      }
      const key = url.searchParams.get("key");
      let role = "audience";
      if (key) {
        const keyed = await talks.roleOf(talkId, key);
        if (!keyed) return new Response("forbidden", { status: 403 });
        role = keyed;
      }
      const stub = env.TALK_ROOM.get(
        env.TALK_ROOM.idFromName(talkId),
      );
      const forwardUrl = new URL(request.url);
      forwardUrl.pathname = `/${talkId}/ws`;
      forwardUrl.searchParams.set("role", role);
      return await stub.fetch(new Request(forwardUrl, request));
    }

    const factory = cloudflareKvFactory(env.ZENPRE_KV);
    const deps: AppDeps = {
      slides: new Slides(factory),
      talks: new Talks(factory),
      timelines: new Timelines(factory),
    };
    const hubs = new CloudflareHubRegistry(env);
    const app = createApp(deps, { hubs, staticFiles: false });
    return await app(request);
  },
};
