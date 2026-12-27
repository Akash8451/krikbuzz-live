import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { ChatMessage } from "../services/chatService.js";
import { MatchError, type MatchService } from "../services/matchService.js";
import type { LeaderboardEntry } from "../services/predictionService.js";
import {
  type BallRecord,
  calculateRunRate,
  formatOvers,
  type Scorecard,
} from "../services/scorecardService.js";
import type { EmittedBallEvent } from "../services/simulatorService.js";

const MAX_MATCH_ID_LEN = 100;
const MAX_CATCHUP_BUFFER = 5000;
const HEARTBEAT_INTERVAL_MS = 30_000;
export const MATCH_EVENTS_CHANNEL = "krikbuzz:match:events";

export interface WsBallEnvelope {
  type: "ball";
  seq: number;
  matchId: string;
  emittedAt?: number;
  replayed?: true;
  ball: BallRecord;
  scorecard: Scorecard;
}

export interface PubSubClient {
  publish(channel: string, message: string): Promise<number>;
}

export interface PubSubSubscriber {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  off?(event: "message", listener: (channel: string, message: string) => void): unknown;
  removeListener?(event: "message", listener: (channel: string, message: string) => void): unknown;
}

export interface WsPubSubAdapter {
  pub: PubSubClient;
  sub: PubSubSubscriber;
  channel?: string;
}

type PubSubEnvelope =
  | { originId: string; type: "ball"; matchId: string; seq: number; raw: string }
  | {
      originId: string;
      type: "commentary" | "chat" | "leaderboard" | "innings_summary";
      matchId: string;
      raw: string;
    };

interface PreSerializedFrame {
  seq: number;
  raw: string;
}

type ClientPhase = "catching_up" | "live" | "closed";

interface ClientConn {
  ws: WebSocket;
  matchId: string;
  phase: ClientPhase;
  buffer: PreSerializedFrame[];
  lastSentSeq: number;
  isAlive: boolean;
}

export interface WsHubOptions {
  server: Server;
  matchService: MatchService;
  path?: string;
  heartbeatIntervalMs?: number;
  instanceId?: string;
  pubSub?: WsPubSubAdapter;
  // Test hook allowing deterministic verification of buffer-before-query interleaving.
  onBeforeCatchupQuery?: (matchId: string, since: number) => void | Promise<void>;
}

function isClosed(conn: ClientConn): boolean {
  return conn.phase === "closed";
}

function parseConnectionParams(
  req: IncomingMessage,
): { ok: true; matchId: string; since: number } | { ok: false; code: string; message: string } {
  const host = req.headers.host || "localhost";
  let url: URL;
  try {
    url = new URL(req.url || "/ws", `http://${host}`);
  } catch {
    return { ok: false, code: "INVALID_URL", message: "Invalid WebSocket request URL" };
  }

  const rawMatchId = (url.searchParams.get("matchId") ?? "demo").trim();
  if (rawMatchId.length === 0 || rawMatchId.length > MAX_MATCH_ID_LEN) {
    return { ok: false, code: "INVALID_MATCH_ID", message: "Invalid matchId parameter" };
  }

  const rawSince = url.searchParams.get("since");
  let since = 0;
  if (rawSince !== null && rawSince !== "") {
    if (!/^\d+$/.test(rawSince)) {
      return {
        ok: false,
        code: "INVALID_SINCE",
        message: "since must be a non-negative integer",
      };
    }
    const parsed = Number.parseInt(rawSince, 10);
    if (!Number.isSafeInteger(parsed)) {
      return { ok: false, code: "INVALID_SINCE", message: "since is out of safe integer range" };
    }
    since = parsed;
  }

  return { ok: true, matchId: rawMatchId, since };
}

class RunningScorecard {
  private runs = 0;
  private extras = 0;
  private wickets = 0;
  private legalBalls = 0;

  reset(): void {
    this.runs = 0;
    this.extras = 0;
    this.wickets = 0;
    this.legalBalls = 0;
  }

  add(ball: Pick<BallRecord, "isLegal" | "runsBatter" | "runsExtras" | "isWicket">): Scorecard {
    this.runs += ball.runsBatter + ball.runsExtras;
    this.extras += ball.runsExtras;
    if (ball.isWicket) this.wickets += 1;
    if (ball.isLegal) this.legalBalls += 1;
    return {
      runs: this.runs,
      wickets: this.wickets,
      overs: formatOvers(this.legalBalls),
      runRate: calculateRunRate(this.runs, this.legalBalls),
      legalBalls: this.legalBalls,
      extras: this.extras,
    };
  }
}

export function serializeLiveBallEvent(event: EmittedBallEvent): string {
  const envelope: WsBallEnvelope = {
    type: "ball",
    seq: event.seq,
    matchId: event.matchId,
    emittedAt: event.emittedAt,
    ball: event.ball,
    scorecard: event.scorecard,
  };
  return JSON.stringify(envelope);
}

export function createWsHub(options: WsHubOptions) {
  const {
    server,
    matchService,
    path = "/ws",
    heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
    instanceId = "ws-node",
    pubSub,
    onBeforeCatchupQuery,
  } = options;

  // Append a unique suffix per hub instance so two nodes sharing the same .env INSTANCE_ID
  // never accidentally filter out each other's Redis Pub/Sub messages.
  const originId = `${instanceId}-${randomUUID().slice(0, 8)}`;
  const channel = pubSub?.channel ?? MATCH_EVENTS_CHANNEL;

  // Disable perMessageDeflate so pre-serialized frames fan out across 50+ sockets with minimal CPU overhead.
  const wss = new WebSocketServer({ server, path, perMessageDeflate: false });
  const rooms = new Map<string, Set<ClientConn>>();
  let serializeCount = 0;

  function addToRoom(conn: ClientConn): void {
    let room = rooms.get(conn.matchId);
    if (!room) {
      room = new Set();
      rooms.set(conn.matchId, room);
    }
    room.add(conn);
  }

  function removeFromRoom(conn: ClientConn): void {
    conn.phase = "closed";
    conn.buffer.length = 0;
    const room = rooms.get(conn.matchId);
    if (!room) return;
    room.delete(conn);
    if (room.size === 0) {
      rooms.delete(conn.matchId);
    }
  }

  function safeSend(conn: ClientConn, raw: string): boolean {
    if (conn.phase === "closed" || conn.ws.readyState !== WebSocket.OPEN) {
      removeFromRoom(conn);
      return false;
    }
    try {
      conn.ws.send(raw, (err) => {
        if (err) {
          removeFromRoom(conn);
        }
      });
      return true;
    } catch {
      removeFromRoom(conn);
      return false;
    }
  }

  function sendErrorAndClose(ws: WebSocket, code: string, message: string): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "error", code, message }));
    }
    ws.close(1008, message);
  }

  function deliverBallLocal(matchId: string, seq: number, raw: string): void {
    const room = rooms.get(matchId);
    if (!room || room.size === 0) return;

    const frame: PreSerializedFrame = { seq, raw };
    for (const conn of room) {
      if (conn.phase === "closed" || conn.ws.readyState !== WebSocket.OPEN) {
        removeFromRoom(conn);
        continue;
      }

      if (conn.phase === "catching_up") {
        if (conn.buffer.length >= MAX_CATCHUP_BUFFER) {
          removeFromRoom(conn);
          conn.ws.terminate();
          continue;
        }
        conn.buffer.push(frame);
        continue;
      }

      if (frame.seq <= conn.lastSentSeq) continue;
      if (safeSend(conn, frame.raw)) {
        conn.lastSentSeq = frame.seq;
      }
    }
  }

  function deliverLiveOnlyLocal(matchId: string, raw: string): void {
    const room = rooms.get(matchId);
    if (!room || room.size === 0) return;

    for (const conn of room) {
      if (conn.phase === "closed" || conn.ws.readyState !== WebSocket.OPEN) {
        removeFromRoom(conn);
        continue;
      }
      if (conn.phase !== "live") continue;
      safeSend(conn, raw);
    }
  }

  function publishEvent(envelope: PubSubEnvelope): void {
    if (!pubSub) return;
    void pubSub.pub.publish(channel, JSON.stringify(envelope)).catch((err) => {
      console.warn(
        `[krikbuzz-ws] Redis publish failed on ${channel}:`,
        err instanceof Error ? err.message : err,
      );
    });
  }

  const handlePubSubMessage = (msgChannel: string, message: string): void => {
    if (msgChannel !== channel) return;
    let parsed: PubSubEnvelope;
    try {
      parsed = JSON.parse(message) as PubSubEnvelope;
    } catch {
      return;
    }
    if (!parsed || parsed.originId === originId || typeof parsed.raw !== "string") return;

    if (parsed.type === "ball" && typeof parsed.seq === "number") {
      deliverBallLocal(parsed.matchId, parsed.seq, parsed.raw);
      return;
    }
    deliverLiveOnlyLocal(parsed.matchId, parsed.raw);
  };

  const pubSubReady: Promise<void> = pubSub
    ? (async () => {
        try {
          pubSub.sub.on("message", handlePubSubMessage);
          await pubSub.sub.subscribe(channel);
        } catch (err) {
          console.warn(
            `[krikbuzz-ws] Redis subscribe failed on ${channel}; continuing with local-only delivery:`,
            err instanceof Error ? err.message : err,
          );
        }
      })()
    : Promise.resolve();

  async function runCatchup(conn: ClientConn, since: number): Promise<void> {
    try {
      if (onBeforeCatchupQuery) {
        await onBeforeCatchupQuery(conn.matchId, since);
      }

      if (isClosed(conn)) return;

      const match = await matchService.getMatchById(conn.matchId);
      if (!match) {
        removeFromRoom(conn);
        sendErrorAndClose(conn.ws, "MATCH_NOT_FOUND", `Match '${conn.matchId}' not found`);
        return;
      }

      const missedBalls = await matchService.getBallsSince(conn.matchId, since);
      if (isClosed(conn)) return;

      const acc = new RunningScorecard();
      let currentInnings: 1 | 2 | null = null;
      const cycleStartSeq =
        typeof match.metadata.cycleStartSeq === "number" ? match.metadata.cycleStartSeq : 0;

      // Seed running scorecard with prior balls from the same innings/cycle when replaying mid-innings.
      if (missedBalls.length > 0 && since > cycleStartSeq) {
        const firstMissed = missedBalls[0];
        if (firstMissed.seq > cycleStartSeq) {
          const prior = await matchService.getPriorInningsBalls(match, firstMissed.innings, since);
          if (isClosed(conn)) return;
          currentInnings = firstMissed.innings;
          for (const b of prior) {
            acc.add(b);
          }
        }
      }

      // 1. Flush PostgreSQL rows in strictly ascending seq order.
      // Replayed rows carry `replayed: true` and preserve original ISO `ball.emittedAt`,
      // omitting top-level numeric `emittedAt` so live broadcast latency metrics aren't skewed by past disconnect time.
      for (const ball of missedBalls) {
        if (isClosed(conn)) return;
        if (ball.seq <= conn.lastSentSeq) continue;

        if (
          currentInnings === null ||
          ball.innings !== currentInnings ||
          (cycleStartSeq > 0 && ball.seq === cycleStartSeq + 1)
        ) {
          acc.reset();
          currentInnings = ball.innings;
        }

        const scorecard = acc.add(ball);
        const replayEnvelope: WsBallEnvelope = {
          type: "ball",
          seq: ball.seq,
          matchId: conn.matchId,
          replayed: true,
          ball,
          scorecard,
        };
        if (!safeSend(conn, JSON.stringify(replayEnvelope))) {
          return;
        }
        conn.lastSentSeq = ball.seq;
      }

      // 2. Atomically drain buffered live frames (no await here, so broadcastBall cannot interleave)
      // and promote the socket to live fan-out.
      if (conn.buffer.length > 1) {
        conn.buffer.sort((a, b) => a.seq - b.seq);
      }
      for (const frame of conn.buffer) {
        if (frame.seq <= conn.lastSentSeq) continue;
        if (!safeSend(conn, frame.raw)) {
          return;
        }
        conn.lastSentSeq = frame.seq;
      }
      conn.buffer.length = 0;
      conn.phase = "live";
    } catch (err) {
      if (err instanceof MatchError) {
        removeFromRoom(conn);
        sendErrorAndClose(conn.ws, err.code, err.message);
        return;
      }
      removeFromRoom(conn);
      console.warn(
        `[krikbuzz-ws] catch-up replay failed for ${conn.matchId} since=${since}:`,
        err instanceof Error ? err.message : err,
      );
      sendErrorAndClose(conn.ws, "REPLAY_ERROR", "Failed to replay match events");
    }
  }

  wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
    const parsed = parseConnectionParams(req);
    if (!parsed.ok) {
      sendErrorAndClose(ws, parsed.code, parsed.message);
      return;
    }

    const conn: ClientConn = {
      ws,
      matchId: parsed.matchId,
      phase: "catching_up",
      buffer: [],
      lastSentSeq: parsed.since,
      isAlive: true,
    };

    // Register per-socket live buffer synchronously BEFORE any async DB query.
    addToRoom(conn);

    ws.on("pong", () => {
      conn.isAlive = true;
    });
    ws.on("close", () => removeFromRoom(conn));
    ws.on("error", () => removeFromRoom(conn));

    safeSend(
      conn,
      JSON.stringify({ type: "connected", matchId: parsed.matchId, since: parsed.since }),
    );

    void runCatchup(conn, parsed.since);
  });

  function hasLocalClients(matchId: string): boolean {
    const room = rooms.get(matchId);
    return Boolean(room && room.size > 0);
  }

  function broadcastBall(event: EmittedBallEvent): void {
    // Always serialize and publish when Redis Pub/Sub is active even if this node has 0 local clients.
    if (!hasLocalClients(event.matchId) && !pubSub) return;

    const raw = serializeLiveBallEvent(event);
    serializeCount += 1;

    deliverBallLocal(event.matchId, event.seq, raw);
    publishEvent({ originId, type: "ball", matchId: event.matchId, seq: event.seq, raw });
  }

  function broadcastLeaderboard(matchId: string, leaderboard: LeaderboardEntry[]): void {
    if (!hasLocalClients(matchId) && !pubSub) return;

    const raw = JSON.stringify({
      type: "leaderboard",
      matchId,
      leaderboard,
    });
    serializeCount += 1;

    deliverLiveOnlyLocal(matchId, raw);
    publishEvent({ originId, type: "leaderboard", matchId, raw });
  }

  function broadcastChat(matchId: string, message: ChatMessage): void {
    if (!hasLocalClients(matchId) && !pubSub) return;

    const raw = JSON.stringify({
      type: "chat",
      matchId,
      message,
    });
    serializeCount += 1;

    deliverLiveOnlyLocal(matchId, raw);
    publishEvent({ originId, type: "chat", matchId, raw });
  }

  function broadcastCommentary(matchId: string, seq: number, text: string): void {
    if (!hasLocalClients(matchId) && !pubSub) return;

    const raw = JSON.stringify({
      type: "commentary",
      seq,
      matchId,
      text,
    });
    serializeCount += 1;

    deliverLiveOnlyLocal(matchId, raw);
    publishEvent({ originId, type: "commentary", matchId, raw });
  }

  function broadcastInningsSummary(
    matchId: string,
    innings: 1 | 2,
    highlights: [string, string, string],
  ): void {
    if (!hasLocalClients(matchId) && !pubSub) return;

    const raw = JSON.stringify({
      type: "innings_summary",
      matchId,
      innings,
      highlights,
    });
    serializeCount += 1;

    deliverLiveOnlyLocal(matchId, raw);
    publishEvent({ originId, type: "innings_summary", matchId, raw });
  }

  const heartbeat = setInterval(() => {
    for (const room of rooms.values()) {
      for (const conn of room) {
        if (!conn.isAlive) {
          removeFromRoom(conn);
          conn.ws.terminate();
          continue;
        }
        conn.isAlive = false;
        if (conn.ws.readyState === WebSocket.OPEN) {
          conn.ws.ping();
        }
      }
    }
  }, heartbeatIntervalMs);
  heartbeat.unref?.();

  function getClientCount(matchId?: string): number {
    if (matchId !== undefined) {
      return rooms.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const room of rooms.values()) {
      total += room.size;
    }
    return total;
  }

  function getSerializeCount(): number {
    return serializeCount;
  }

  async function close(): Promise<void> {
    clearInterval(heartbeat);
    if (pubSub) {
      pubSub.sub.off?.("message", handlePubSubMessage);
      pubSub.sub.removeListener?.("message", handlePubSubMessage);
      await pubSub.sub.unsubscribe(channel).catch(() => {});
    }
    for (const room of rooms.values()) {
      for (const conn of room) {
        conn.phase = "closed";
        conn.buffer.length = 0;
        conn.ws.terminate();
      }
    }
    rooms.clear();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }

  return {
    originId,
    pubSubReady,
    broadcastBall,
    broadcastLeaderboard,
    broadcastChat,
    broadcastCommentary,
    broadcastInningsSummary,
    getClientCount,
    getSerializeCount,
    close,
  };
}

export type WsHub = ReturnType<typeof createWsHub>;
