import { useEffect, useRef, useState } from "react";
import type {
  BallRecord,
  ChatMessage,
  ConnectionStatus,
  InningsSummaryRecord,
  LeaderboardEntry,
  Scorecard,
  WsMessage,
} from "../types";

export interface UseMatchStreamOptions {
  matchId: string;
  initialSince: number;
  onBall: (payload: {
    seq: number;
    ball: BallRecord;
    scorecard: Scorecard;
    replayed: boolean;
  }) => void;
  onCommentary: (seq: number, text: string) => void;
  onChat: (message: ChatMessage) => void;
  onLeaderboard: (leaderboard: LeaderboardEntry[]) => void;
  onInningsSummary: (summary: InningsSummaryRecord) => void;
}

export function useMatchStream(options: UseMatchStreamOptions) {
  const { matchId, initialSince } = options;
  const [status, setStatus] = useState<ConnectionStatus>(() =>
    typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "connecting",
  );
  const [retryInSec, setRetryInSec] = useState<number | null>(null);

  const sinceRef = useRef<number>(initialSince);
  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  // Keep latestSeq cursor synced from external hydration without tearing down an open socket.
  useEffect(() => {
    if (initialSince > sinceRef.current) {
      sinceRef.current = initialSince;
    }
  }, [initialSince]);

  useEffect(() => {
    let disposed = false;
    let attempt = 0;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let countdownTimer: number | null = null;

    const clearTimers = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (countdownTimer !== null) {
        window.clearInterval(countdownTimer);
        countdownTimer = null;
      }
      setRetryInSec(null);
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      if (!navigator.onLine) {
        setStatus("offline");
        clearTimers();
        return;
      }
      attempt += 1;
      const baseDelay = Math.min(15_000, 500 * 2 ** Math.min(attempt - 1, 5));
      const jitter = Math.floor(Math.random() * 600);
      const delayMs = baseDelay + jitter;
      setStatus("reconnecting");
      setRetryInSec(Math.ceil(delayMs / 1000));

      const targetTime = Date.now() + delayMs;
      countdownTimer = window.setInterval(() => {
        const remaining = Math.max(0, Math.ceil((targetTime - Date.now()) / 1000));
        setRetryInSec(remaining);
      }, 500);

      reconnectTimer = window.setTimeout(() => {
        clearTimers();
        connect();
      }, delayMs);
    };

    const connect = () => {
      if (disposed) return;
      if (!navigator.onLine) {
        setStatus("offline");
        return;
      }

      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(
        matchId,
      )}&since=${sinceRef.current}`;

      setStatus((prev) => (prev === "reconnecting" ? "reconnecting" : "connecting"));
      let socket: WebSocket;
      try {
        socket = new WebSocket(wsUrl);
      } catch {
        scheduleReconnect();
        return;
      }
      ws = socket;

      socket.addEventListener("open", () => {
        if (disposed || ws !== socket) return;
        attempt = 0;
        clearTimers();
        setStatus("live");
      });

      socket.addEventListener("message", (event) => {
        if (disposed || ws !== socket) return;
        let msg: WsMessage;
        try {
          msg = JSON.parse(String(event.data)) as WsMessage;
        } catch {
          return;
        }

        if (msg.type === "ball") {
          if (msg.seq > sinceRef.current) {
            sinceRef.current = msg.seq;
          }
          callbacksRef.current.onBall({
            seq: msg.seq,
            ball: msg.ball,
            scorecard: msg.scorecard,
            replayed: Boolean(msg.replayed),
          });
          return;
        }

        if (msg.type === "commentary") {
          callbacksRef.current.onCommentary(msg.seq, msg.text);
          return;
        }

        if (msg.type === "chat") {
          callbacksRef.current.onChat(msg.message);
          return;
        }

        if (msg.type === "leaderboard") {
          callbacksRef.current.onLeaderboard(msg.leaderboard);
          return;
        }

        if (msg.type === "innings_summary") {
          callbacksRef.current.onInningsSummary({
            matchId: msg.matchId,
            innings: msg.innings,
            highlights: msg.highlights,
          });
        }
      });

      socket.addEventListener("close", () => {
        if (disposed || ws !== socket) return;
        ws = null;
        scheduleReconnect();
      });

      socket.addEventListener("error", () => {
        if (disposed || ws !== socket) return;
        try {
          socket.close();
        } catch {
          // Socket already closed; close handler or reconnect will recover.
        }
      });
    };

    const handleOnline = () => {
      clearTimers();
      attempt = 0;
      if (!ws) connect();
    };

    const handleOffline = () => {
      clearTimers();
      setStatus("offline");
      if (ws) {
        const current = ws;
        ws = null;
        current.close();
      }
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    connect();

    return () => {
      disposed = true;
      clearTimers();
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (ws) {
        const current = ws;
        ws = null;
        current.close();
      }
    };
  }, [matchId]);

  const advanceCursor = (seq: number) => {
    if (seq > sinceRef.current) {
      sinceRef.current = seq;
    }
  };

  return { status, retryInSec, advanceCursor };
}
