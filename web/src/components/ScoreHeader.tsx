import type {
  AuthUser,
  BallRecord,
  ConnectionStatus,
  MatchSummary,
  Scorecard,
} from "../types";
import { BellIcon, CricketBallIcon, RadioPulseIcon, UserIcon } from "./Icons";

export interface TopHeaderProps {
  status: ConnectionStatus;
  retryInSec: number | null;
  user: AuthUser | null;
  wicketAlertsEnabled: boolean;
  notificationsSupported: boolean;
  notificationDenied: boolean;
  onToggleWicketAlerts: () => void;
  onOpenAuth: () => void;
}

export function formatBallBadge(ball: BallRecord): { label: string; tone: string } {
  if (ball.isWicket) return { label: "W", tone: "wicket" };
  if (ball.extraType === "wide")
    return { label: ball.runsExtras > 1 ? `${ball.runsExtras}wd` : "WD", tone: "extra" };
  if (ball.extraType === "noball")
    return { label: ball.runsBatter > 0 ? `NB+${ball.runsBatter}` : "NB", tone: "extra" };
  if (ball.extraType === "bye") return { label: `${ball.runsExtras}b`, tone: "extra" };
  if (ball.extraType === "legbye") return { label: `${ball.runsExtras}lb`, tone: "extra" };
  if (ball.runsBatter === 6) return { label: "6", tone: "six" };
  if (ball.runsBatter === 4) return { label: "4", tone: "four" };
  return { label: String(ball.runsBatter), tone: ball.runsBatter === 0 ? "dot" : "run" };
}

export function ScoreHeader({
  status,
  retryInSec,
  user,
  wicketAlertsEnabled,
  notificationsSupported,
  notificationDenied,
  onToggleWicketAlerts,
  onOpenAuth,
}: TopHeaderProps) {
  const statusMeta = (() => {
    if (status === "live") return { label: "LIVE", cls: "status-live" };
    if (status === "offline") return { label: "OFFLINE (CACHED)", cls: "status-offline" };
    if (status === "reconnecting") {
      return {
        label:
          retryInSec !== null && retryInSec > 0
            ? `RECONNECTING (${retryInSec}s)`
            : "RECONNECTING",
        cls: "status-reconnecting",
      };
    }
    return { label: "CONNECTING", cls: "status-reconnecting" };
  })();

  const alertLabel = !notificationsSupported
    ? "Alerts N/A"
    : notificationDenied
      ? "Alerts blocked"
      : wicketAlertsEnabled
        ? "Alerts on"
        : "Alerts";

  return (
    <header className="utility-bar">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to match centre
      </a>

      <div className="utility-bar-inner">
        <div className="brand-group">
          <CricketBallIcon size={24} />
          <span className="brand-name">Krikbuzz Live</span>
          <span className={`live-pill ${statusMeta.cls}`} role="status" aria-live="polite">
            <RadioPulseIcon size={13} className={status === "live" ? "pulse-icon" : undefined} />
            <span>{statusMeta.label}</span>
          </span>
        </div>

        <div className="utility-actions">
          <button
            type="button"
            className={`util-btn ${wicketAlertsEnabled ? "is-alert-on" : ""}`}
            onClick={onToggleWicketAlerts}
            disabled={!notificationsSupported || notificationDenied}
            aria-pressed={wicketAlertsEnabled}
            aria-label={alertLabel}
            title={alertLabel}
          >
            <BellIcon size={16} />
            <span className="hide-xs">{alertLabel}</span>
          </button>

          <button type="button" className="util-btn user-chip-btn" onClick={onOpenAuth}>
            {user ? (
              <>
                <span className="user-avatar" aria-hidden="true">
                  {user.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="user-chip-name">{user.name}</span>
                {user.role === "admin" && <span className="admin-badge">Admin</span>}
              </>
            ) : (
              <>
                <UserIcon size={16} />
                <span>Sign in</span>
              </>
            )}
          </button>
        </div>
      </div>
    </header>
  );
}

export interface MatchSummaryBandProps {
  match: MatchSummary | null;
  scorecard: Scorecard;
  recentBalls: BallRecord[];
  status: ConnectionStatus;
  cachedAt: string | null;
  announcement: string;
}

export function MatchSummaryBand({
  match,
  scorecard,
  recentBalls,
  status,
  cachedAt,
  announcement,
}: MatchSummaryBandProps) {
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

  const latestBall = recentBalls.length
    ? recentBalls.reduce<BallRecord>((best, b) => (b.seq > best.seq ? b : best), recentBalls[0])
    : null;

  return (
    <section className="hero-scoreband" aria-label="Live broadcast scoreboard">
      {/* Subtle diagonal stadium pitch-stripe accent */}
      <svg
        className="hero-stripes"
        aria-hidden="true"
        viewBox="0 0 1200 120"
        preserveAspectRatio="none"
      >
        <defs>
          <pattern id="pitchStripes" width="44" height="44" patternUnits="userSpaceOnUse" patternTransform="rotate(-24)">
            <rect width="20" height="44" fill="rgba(167, 243, 208, 0.045)" />
          </pattern>
        </defs>
        <rect width="1200" height="120" fill="url(#pitchStripes)" />
      </svg>

      <div className="hero-inner">
        <div className="hero-left">
          <p className="hero-breadcrumb">
            <span>{match?.title ?? "India vs Australia · Demo T20"}</span>
            <span aria-hidden="true">·</span>
            <span>
              Inn {match?.currentInnings ?? 1} ({battingTeam} vs {bowlingTeam})
            </span>
          </p>
          <div className="hero-score-line">
            <h1 className="hero-score">
              {battingTeam} {scorecard.runs}/{scorecard.wickets}
            </h1>
            <span className="hero-overs">({scorecard.overs} ov)</span>
            <span className="hero-rr-pill">RR {scorecard.runRate.toFixed(2)}</span>
            {match?.target !== null && match?.target !== undefined && (
              <span className="hero-target-pill">Target {match.target}</span>
            )}
          </div>
        </div>

        <div className="hero-center" aria-label="Current crease matchup">
          {latestBall ? (
            <>
              <div className="matchup-item">
                <span className="matchup-label">Batting</span>
                <span className="matchup-value">
                  {latestBall.batter}*
                  {latestBall.nonStriker ? ` & ${latestBall.nonStriker}` : ""}
                </span>
              </div>
              <div className="matchup-item">
                <span className="matchup-label">Bowling</span>
                <span className="matchup-value">{latestBall.bowler}</span>
              </div>
            </>
          ) : (
            <span className="hero-muted">Awaiting opening delivery</span>
          )}
        </div>

        <div className="hero-right" aria-label="Recent deliveries">
          <span className="hero-recent-label">Recent</span>
          <div className="hero-recent-ribbon">
            {recentBalls.length === 0 ? (
              <span className="hero-muted">–</span>
            ) : (
              recentBalls.slice(-8).map((ball) => {
                const badge = formatBallBadge(ball);
                return (
                  <span
                    key={ball.seq}
                    className={`ball-circle ball-badge-${badge.tone}`}
                    title={`Over ${ball.overNumber}.${ball.ballInOver}: ${badge.label}`}
                  >
                    {badge.label}
                  </span>
                );
              })
            )}
          </div>
        </div>
      </div>

      {status === "offline" && cachedAt && (
        <div className="hero-offline-strip" role="status">
          Offline — showing cached scorecard from {new Date(cachedAt).toLocaleTimeString()}.
        </div>
      )}

      {/* Centralized polite live region for screen reader score and commentary announcements */}
      <p className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
    </section>
  );
}
