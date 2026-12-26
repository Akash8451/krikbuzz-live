import { useState } from "react";
import { ApiError, api } from "../lib/api";
import type {
  AuthSession,
  BallRecord,
  InningsSummaryRecord,
  SimulatePayload,
} from "../types";
import { formatBallBadge } from "./ScoreHeader";

export interface FeedPanelProps {
  matchId: string;
  balls: BallRecord[];
  summaries: InningsSummaryRecord[];
  loading: boolean;
  error: string | null;
  session: AuthSession | null;
}

const ADMIN_ACTIONS: Array<{ label: string; payload: SimulatePayload; tone?: string }> = [
  { label: "Random Ball", payload: {} },
  { label: "4", payload: { runsBatter: 4 }, tone: "four" },
  { label: "6", payload: { runsBatter: 6 }, tone: "six" },
  { label: "Wide", payload: { extraType: "wide" }, tone: "extra" },
  { label: "No-Ball + 4", payload: { extraType: "noball", runsBatter: 4 }, tone: "extra" },
  { label: "Wicket", payload: { isWicket: true, wicketType: "bowled" }, tone: "wicket" },
];

export function FeedPanel({
  matchId,
  balls,
  summaries,
  loading,
  error,
  session,
}: FeedPanelProps) {
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);

  const orderedBalls = [...balls].sort((a, b) => b.seq - a.seq);
  const orderedSummaries = [...summaries].sort((a, b) => b.innings - a.innings);

  const triggerSimulate = async (payload: SimulatePayload) => {
    if (!session?.token || session.user.role !== "admin") return;
    setSimError(null);
    setSimulating(true);
    try {
      await api.simulateBall(matchId, session.token, payload);
    } catch (err) {
      setSimError(err instanceof ApiError ? err.message : "Failed to simulate ball");
    } finally {
      setSimulating(false);
    }
  };

  return (
    <div className="panel-body">
      {session?.user.role === "admin" && (
        <section className="card admin-bar" aria-label="Admin simulator controls">
          <div className="admin-bar-head">
            <h2 className="section-heading">Admin Simulator</h2>
            <span className="role-pill">Admin</span>
          </div>
          <div className="admin-actions">
            {ADMIN_ACTIONS.map((action) => (
              <button
                key={action.label}
                type="button"
                className={`sim-btn ${action.tone ? `sim-btn-${action.tone}` : ""}`}
                disabled={simulating}
                onClick={() => void triggerSimulate(action.payload)}
              >
                {action.label}
              </button>
            ))}
          </div>
          {simError && (
            <p role="alert" className="alert-box alert-error">
              {simError}
            </p>
          )}
        </section>
      )}

      {orderedSummaries.length > 0 && (
        <div className="summary-stack">
          {orderedSummaries.map((summary) => (
            <article key={`sum-${summary.innings}`} className="card summary-card">
              <div className="card-head-inline">
                <h2 className="section-heading">Innings {summary.innings} AI Summary</h2>
                <span className="innings-pill">3 Highlights</span>
              </div>
              <ul className="highlights-list">
                {summary.highlights.map((line, idx) => (
                  <li key={idx}>{line}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      )}

      <section aria-label="Ball-by-ball commentary">
        <div className="panel-heading-row">
          <h2 className="section-heading">Ball-by-Ball Commentary</h2>
          <span className="muted-count">{orderedBalls.length} deliveries</span>
        </div>

        {error && (
          <p role="alert" className="alert-box alert-error">
            {error}
          </p>
        )}

        {loading && orderedBalls.length === 0 ? (
          <div className="state-box">Loading live match feed…</div>
        ) : orderedBalls.length === 0 ? (
          <div className="state-box">
            No deliveries bowled yet. Live commentary will appear automatically as soon as play starts.
          </div>
        ) : (
          <ol className="ball-list">
            {orderedBalls.map((ball) => {
              const badge = formatBallBadge(ball);
              return (
                <li
                  key={ball.seq}
                  className={`ball-card ${ball.isWicket ? "is-wicket" : ""} ${ball.runsBatter >= 4 ? "is-boundary" : ""}`}
                >
                  <div className="ball-left">
                    <span className={`ball-chip ball-chip-${badge.tone}`}>{badge.label}</span>
                    <span className="ball-over">
                      {ball.overNumber}.{ball.ballInOver}
                    </span>
                    <span className="ball-seq">#{ball.seq}</span>
                  </div>
                  <div className="ball-right">
                    <p className="ball-matchup">
                      <strong>{ball.bowler}</strong> to <strong>{ball.batter}</strong>
                      <span className="ball-runs-tag">
                        {ball.runsTotal} {ball.runsTotal === 1 ? "run" : "runs"}
                        {!ball.isLegal ? " (extra delivery)" : ""}
                      </span>
                    </p>
                    <p className={`ball-commentary ${ball.commentary ? "" : "is-pending"}`}>
                      {ball.commentary ?? "Generating AI commentary…"}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
}
