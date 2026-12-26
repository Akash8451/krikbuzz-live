import type {
  AuthUser,
  BallRecord,
  ConnectionStatus,
  MatchSummary,
  Scorecard,
} from "../types";

export interface ScoreHeaderProps {
  match: MatchSummary | null;
  scorecard: Scorecard;
  recentBalls: BallRecord[];
  status: ConnectionStatus;
  retryInSec: number | null;
  cachedAt: string | null;
  user: AuthUser | null;
  wicketAlertsEnabled: boolean;
  notificationsSupported: boolean;
  notificationDenied: boolean;
  announcement: string;
  onToggleWicketAlerts: () => void;
  onOpenAuth: () => void;
}

export function formatBallBadge(ball: BallRecord): { label: string; tone: string } {
  if (ball.isWicket) return { label: "W", tone: "wicket" };
  if (ball.extraType === "wide") return { label: ball.runsExtras > 1 ? `${ball.runsExtras}wd` : "wd", tone: "extra" };
  if (ball.extraType === "noball") return { label: ball.runsBatter > 0 ? `nb+${ball.runsBatter}` : "nb", tone: "extra" };
  if (ball.extraType === "bye") return { label: `${ball.runsExtras}b`, tone: "extra" };
  if (ball.extraType === "legbye") return { label: `${ball.runsExtras}lb`, tone: "extra" };
  if (ball.runsBatter === 6) return { label: "6", tone: "six" };
  if (ball.runsBatter === 4) return { label: "4", tone: "four" };
  return { label: String(ball.runsBatter), tone: ball.runsBatter === 0 ? "dot" : "run" };
}

export function ScoreHeader({
  match,
  scorecard,
  recentBalls,
  status,
  retryInSec,
  cachedAt,
  user,
  wicketAlertsEnabled,
  notificationsSupported,
  notificationDenied,
  announcement,
  onToggleWicketAlerts,
  onOpenAuth,
}: ScoreHeaderProps) {
  const battingTeam = match
    ? match.currentInnings === 1
      ? match.teamA
      : match.teamB
    : "IND";
  const bowlingTeam = match
    ? match.currentInnings === 1
      ? match.teamB
      : match.teamA
    : "AUS";

  const statusMeta = (() => {
    if (status === "live") return { label: "Live", cls: "badge-live" };
    if (status === "offline") return { label: "Offline (Cached)", cls: "badge-offline" };
    if (status === "reconnecting") {
      return {
        label: retryInSec !== null && retryInSec > 0 ? `Reconnecting (${retryInSec}s)…` : "Reconnecting…",
        cls: "badge-reconnecting",
      };
    }
    return { label: "Connecting…", cls: "badge-reconnecting" };
  })();

  const alertLabel = !notificationsSupported
    ? "Alerts unsupported"
    : notificationDenied
      ? "Alerts blocked"
      : wicketAlertsEnabled
        ? "Wicket Alerts On"
        : "Wicket Alerts";

  return (
    <header className="score-header">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to match centre
      </a>

      <div className="header-inner">
        <div className="header-top-row">
          <div className="brand-group">
            <img src="/icon.svg" alt="" width="28" height="28" className="brand-icon" />
            <div>
              <h1 className="brand-title">Krikbuzz Live</h1>
              <p className="match-subtitle">{match?.title ?? "India vs Australia — Demo T20 Live"}</p>
            </div>
          </div>

          <div className="header-actions">
            <span className={`conn-badge ${statusMeta.cls}`} role="status" aria-live="polite">
              <span className="conn-dot" aria-hidden="true" />
              {statusMeta.label}
            </span>

            <button
              type="button"
              className={`ghost-btn ${wicketAlertsEnabled ? "is-active" : ""}`}
              onClick={onToggleWicketAlerts}
              disabled={!notificationsSupported || notificationDenied}
              aria-pressed={wicketAlertsEnabled}
              title={alertLabel}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
              <span className="btn-text-desktop">{alertLabel}</span>
            </button>

            <button type="button" className="auth-btn" onClick={onOpenAuth}>
              {user ? (
                <>
                  <span>{user.name}</span>
                  {user.role === "admin" && <span className="role-pill">Admin</span>}
                </>
              ) : (
                "Sign in"
              )}
            </button>
          </div>
        </div>

        <div className="scoreboard-row">
          <div className="score-main">
            <div className="teams-line">
              <span className="team-active">{battingTeam}</span>
              <span className="vs-sep">vs</span>
              <span className="team-other">{bowlingTeam}</span>
              <span className="innings-pill">Inn {match?.currentInnings ?? 1}</span>
              {match?.target !== null && match?.target !== undefined && (
                <span className="target-pill">Target {match.target}</span>
              )}
            </div>

            <div className="score-figures">
              <span className="score-total">
                {scorecard.runs}/{scorecard.wickets}
              </span>
              <span className="score-overs">({scorecard.overs} ov)</span>
              <span className="score-rr">
                RR <strong>{scorecard.runRate.toFixed(2)}</strong>
              </span>
            </div>
          </div>

          <div className="recent-ribbon" aria-label="Recent deliveries">
            {recentBalls.length === 0 ? (
              <span className="ribbon-empty">Waiting for first ball…</span>
            ) : (
              recentBalls.slice(-8).map((ball) => {
                const badge = formatBallBadge(ball);
                return (
                  <span
                    key={ball.seq}
                    className={`ball-chip ball-chip-${badge.tone}`}
                    title={`Over ${ball.overNumber}.${ball.ballInOver}: ${badge.label}`}
                  >
                    {badge.label}
                  </span>
                );
              })
            )}
          </div>
        </div>

        {status === "offline" && cachedAt && (
          <p className="offline-note">
            Showing last cached scorecard from {new Date(cachedAt).toLocaleTimeString()}.
          </p>
        )}

        {/* Centralized polite live region for screen reader score and commentary announcements */}
        <p className="visually-hidden" aria-live="polite" aria-atomic="true">
          {announcement}
        </p>
      </div>
    </header>
  );
}
