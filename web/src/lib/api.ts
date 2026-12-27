import type {
  AuthSession,
  BallRecord,
  ChatMessage,
  InningsSummaryRecord,
  LeaderboardEntry,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  SimulatePayload,
} from "../types";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: {
      category?: string;
      reason?: string;
      retryAfterMs?: number;
    },
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(
  path: string,
  options: { method?: string; token?: string | null; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError(
      0,
      "NETWORK_ERROR",
      "Unable to reach the server. Check your connection and try again.",
    );
  }

  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    const retryHeader = res.headers.get("retry-after");
    const retryAfterMs =
      typeof data?.retryAfterMs === "number"
        ? data.retryAfterMs
        : retryHeader
          ? Number(retryHeader) * 1000
          : undefined;
    const fallbackMessage =
      res.status === 502 || res.status === 503 || res.status === 504
        ? "Server is temporarily unavailable. Please try again shortly."
        : `Request failed (${res.status})`;
    throw new ApiError(
      res.status,
      typeof data?.code === "string" ? data.code : `HTTP_${res.status}`,
      typeof data?.error === "string" ? data.error : fallbackMessage,
      {
        category: typeof data?.category === "string" ? data.category : undefined,
        reason: typeof data?.reason === "string" ? data.reason : undefined,
        retryAfterMs: Number.isFinite(retryAfterMs) ? retryAfterMs : undefined,
      },
    );
  }
  return data as T;
}

export const api = {
  signup(email: string, password: string, name: string) {
    return request<AuthSession>("/api/auth/signup", {
      method: "POST",
      body: { email, password, name },
    });
  },
  login(email: string, password: string) {
    return request<AuthSession>("/api/auth/login", {
      method: "POST",
      body: { email, password },
    });
  },
  getMatches() {
    return request<{ matches: MatchSummary[] }>("/api/matches");
  },
  getBalls(matchId: string, since = 0) {
    return request<{ balls: BallRecord[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`,
    );
  },
  getLeaderboard(matchId: string) {
    return request<{ leaderboard: LeaderboardEntry[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
    );
  },
  getChat(matchId: string) {
    return request<{ messages: ChatMessage[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
    );
  },
  getSummaries(matchId: string) {
    return request<{ summaries: InningsSummaryRecord[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/summaries`,
    );
  },
  submitPrediction(
    matchId: string,
    token: string,
    payload: { innings: 1 | 2; over: number; bucket: PredictionBucket },
  ) {
    return request<{ prediction: PredictionRecord }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      { method: "POST", token, body: payload },
    );
  },
  postChat(matchId: string, token: string, text: string) {
    return request<{ message: ChatMessage }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      { method: "POST", token, body: { text } },
    );
  },
  askMatch(matchId: string, question: string, token?: string | null) {
    return request<{ answer: string }>(
      `/api/matches/${encodeURIComponent(matchId)}/ask`,
      { method: "POST", token, body: { question } },
    );
  },
  simulateBall(matchId: string, token: string, payload: SimulatePayload = {}) {
    return request<{
      status: string;
      seq: number;
      ball: BallRecord;
      scorecard: { runs: number; wickets: number; overs: string; runRate: number };
    }>(`/api/matches/${encodeURIComponent(matchId)}/simulate`, {
      method: "POST",
      token,
      body: payload,
    });
  },
};
