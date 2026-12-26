import type { AuthSession, CachedMatchSnapshot } from "../types";

const AUTH_KEY = "krikbuzz:auth:v1";
const WICKET_ALERT_KEY = "krikbuzz:wicketAlerts:v1";
const matchCacheKey = (matchId: string) => `krikbuzz:match:${matchId}:v1`;

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage restrictions.
  }
}

export function loadAuthSession(): AuthSession | null {
  const raw = safeGet(AUTH_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as AuthSession;
    if (parsed && typeof parsed.token === "string" && parsed.user?.id) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveAuthSession(session: AuthSession | null): void {
  if (!session) {
    safeRemove(AUTH_KEY);
    return;
  }
  safeSet(AUTH_KEY, JSON.stringify(session));
}

export function loadCachedMatch(matchId: string): CachedMatchSnapshot | null {
  const raw = safeGet(matchCacheKey(matchId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CachedMatchSnapshot;
    if (!parsed || typeof parsed.lastSeq !== "number") return null;
    return {
      match: parsed.match ?? null,
      lastSeq: parsed.lastSeq,
      scorecard: parsed.scorecard ?? null,
      balls: Array.isArray(parsed.balls) ? parsed.balls : [],
      summaries: Array.isArray(parsed.summaries) ? parsed.summaries : [],
      cachedAt: parsed.cachedAt ?? new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveCachedMatch(matchId: string, snapshot: CachedMatchSnapshot): void {
  // Keep latest 120 balls in cache so localStorage stays compact and fast offline.
  const trimmed: CachedMatchSnapshot = {
    ...snapshot,
    balls: snapshot.balls.slice(-120),
  };
  safeSet(matchCacheKey(matchId), JSON.stringify(trimmed));
}

export function loadWicketAlertOptIn(): boolean {
  return safeGet(WICKET_ALERT_KEY) === "true";
}

export function saveWicketAlertOptIn(enabled: boolean): void {
  safeSet(WICKET_ALERT_KEY, enabled ? "true" : "false");
}
