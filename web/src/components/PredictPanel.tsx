import { useEffect, useState } from "react";
import { ApiError, api } from "../lib/api";
import type {
  AuthSession,
  BallRecord,
  LeaderboardEntry,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
} from "../types";

export interface PredictPanelProps {
  matchId: string;
  match: MatchSummary | null;
  balls: BallRecord[];
  leaderboard: LeaderboardEntry[];
  session: AuthSession | null;
  onRequestAuth: () => void;
}

const BUCKETS: Array<{ value: PredictionBucket; label: string; sub: string }> = [
  { value: "0-5", label: "0–5", sub: "Tight over" },
  { value: "6-10", label: "6–10", sub: "Par over" },
  { value: "11+", label: "11+", sub: "Big over" },
];

export function PredictPanel({
  matchId,
  match,
  balls,
  leaderboard,
  session,
  onRequestAuth,
}: PredictPanelProps) {
  const currentInnings: 1 | 2 = match?.currentInnings ?? 1;
  const currentOver = match?.currentOver ?? 0;
  const currentBall = match?.currentBall ?? 0;
  const totalOvers = match?.totalOvers ?? 20;

  // Detect wide/no-ball on ball 1 by inspecting the latest recorded delivery (safe across cycleReset).
  const latestBall = balls.reduce<BallRecord | null>(
    (best, b) => (!best || b.seq > best.seq ? b : best),
    null,
  );
  const currentOverHasBall =
    latestBall !== null &&
    latestBall.innings === currentInnings &&
    latestBall.overNumber === currentOver;
  const currentOverLocked = currentBall > 0 || currentOverHasBall;
  const defaultTargetOver = Math.min(
    totalOvers - 1,
    currentOverLocked ? currentOver + 1 : currentOver,
  );

  const [selectedInnings, setSelectedInnings] = useState<1 | 2>(currentInnings);
  const [targetOver, setTargetOver] = useState<number>(defaultTargetOver);
  const [submittingBucket, setSubmittingBucket] = useState<PredictionBucket | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "error" | "warn"; text: string } | null>(
    null,
  );
  const [myPicks, setMyPicks] = useState<PredictionRecord[]>([]);

  useEffect(() => {
    setSelectedInnings(currentInnings);
  }, [currentInnings]);

  useEffect(() => {
    if (selectedInnings === currentInnings && targetOver < defaultTargetOver) {
      setTargetOver(defaultTargetOver);
    }
  }, [selectedInnings, currentInnings, defaultTargetOver, targetOver]);

  const isSelectedLocked =
    selectedInnings < currentInnings ||
    (selectedInnings === currentInnings &&
      (targetOver < currentOver || (targetOver === currentOver && currentOverLocked)));

  const alreadyPicked = myPicks.find(
    (p) => p.innings === selectedInnings && p.over === targetOver,
  );

  const handlePredict = async (bucket: PredictionBucket) => {
    if (!session?.token) {
      onRequestAuth();
      return;
    }
    setFeedback(null);
    setSubmittingBucket(bucket);
    try {
      const { prediction } = await api.submitPrediction(matchId, session.token, {
        innings: selectedInnings,
        over: targetOver,
        bucket,
      });
      setMyPicks((prev) => [prediction, ...prev].slice(0, 12));
      setFeedback({
        tone: "ok",
        text: `Locked in "${bucket}" for Innings ${prediction.innings}, Over ${prediction.over}. Exact = 10 pts, adjacent = 3 pts.`,
      });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          onRequestAuth();
          return;
        }
        setFeedback({
          tone: err.status === 409 ? "warn" : "error",
          text: err.message,
        });
      } else {
        setFeedback({ tone: "error", text: "Network error submitting prediction." });
      }
    } finally {
      setSubmittingBucket(null);
    }
  };

  return (
    <div className="panel-body">
      <section className="card" aria-label="Predict next over runs">
        <div className="card-head-inline">
          <h2 className="section-heading">Predict Over Runs</h2>
          <span className="muted-count">10 exact · 3 adjacent</span>
        </div>

        <div className="predict-controls">
          <div className="field-inline">
            <label htmlFor="pred-innings">Innings</label>
            <select
              id="pred-innings"
              value={selectedInnings}
              onChange={(e) => setSelectedInnings(Number(e.target.value) === 2 ? 2 : 1)}
            >
              <option value={1} disabled={currentInnings > 1}>
                Innings 1
              </option>
              <option value={2}>Innings 2</option>
            </select>
          </div>

          <div className="field-inline">
            <label htmlFor="pred-over">Over (0–{totalOvers - 1})</label>
            <input
              id="pred-over"
              type="number"
              min={0}
              max={totalOvers - 1}
              value={targetOver}
              onChange={(e) =>
                setTargetOver(Math.max(0, Math.min(totalOvers - 1, Number(e.target.value) || 0)))
              }
            />
          </div>
        </div>

        <p className="predict-status">
          {isSelectedLocked
            ? `🔒 Over ${targetOver} (Inn ${selectedInnings}) has already started or finished — pick an upcoming over.`
            : alreadyPicked
              ? `✅ You picked "${alreadyPicked.bucket}" for Inn ${selectedInnings}, Over ${targetOver}.`
              : `Open for Inn ${selectedInnings}, Over ${targetOver}. Locks on the first delivery.`}
        </p>

        <div className="bucket-grid">
          {BUCKETS.map((b) => (
            <button
              key={b.value}
              type="button"
              className={`bucket-btn ${alreadyPicked?.bucket === b.value ? "is-picked" : ""}`}
              disabled={submittingBucket !== null || isSelectedLocked || Boolean(alreadyPicked)}
              onClick={() => void handlePredict(b.value)}
            >
              <span className="bucket-value">{b.label}</span>
              <span className="bucket-sub">{b.sub}</span>
            </button>
          ))}
        </div>

        {!session && (
          <p className="muted-note">
            <button type="button" className="link-btn" onClick={onRequestAuth}>
              Sign in
            </button>{" "}
            to submit predictions and climb the live leaderboard.
          </p>
        )}

        {feedback && (
          <p
            role={feedback.tone === "ok" ? "status" : "alert"}
            className={`alert-box ${
              feedback.tone === "ok"
                ? "alert-ok"
                : feedback.tone === "warn"
                  ? "alert-warn"
                  : "alert-error"
            }`}
          >
            {feedback.text}
          </p>
        )}
      </section>

      <section className="card" aria-label="Live leaderboard">
        <div className="card-head-inline">
          <h2 className="section-heading">Live Leaderboard</h2>
          <span className="muted-count">{leaderboard.length} ranked</span>
        </div>

        {leaderboard.length === 0 ? (
          <div className="state-box">
            No scored predictions yet. Standings update live as soon as an over finishes.
          </div>
        ) : (
          <table className="leaderboard-table">
            <caption className="visually-hidden">Prediction leaderboard ranked by total points</caption>
            <thead>
              <tr>
                <th scope="col">Rank</th>
                <th scope="col">Fan</th>
                <th scope="col" className="num-col">Exact</th>
                <th scope="col" className="num-col">Pts</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((entry) => (
                <tr key={entry.userId} className={entry.userId === session?.user.id ? "is-me" : ""}>
                  <td className="rank-cell">#{entry.rank}</td>
                  <td>{entry.name}</td>
                  <td className="num-col">{entry.exactHits ?? 0}</td>
                  <td className="num-col pts-cell">{entry.points}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
