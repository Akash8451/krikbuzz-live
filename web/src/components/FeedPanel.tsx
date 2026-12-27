import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../lib/api";
import type {
  AuthSession,
  BallRecord,
  InningsSummaryRecord,
  SimulatePayload,
} from "../types";
import {
  ActivityIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ClipboardListIcon,
  SearchIcon,
} from "./Icons";
import { formatBallBadge } from "./ScoreHeader";

export type LeftPaneTab = "commentary" | "summary";

export interface FeedPanelProps {
  matchId: string;
  balls: BallRecord[];
  summaries: InningsSummaryRecord[];
  loading: boolean;
  error: string | null;
  session: AuthSession | null;
  activeTab: LeftPaneTab;
  onTabChange: (tab: LeftPaneTab) => void;
  onRetry: () => void;
}

type OutcomeFilter = "all" | "wickets" | "boundaries" | "extras";
type SortOrder = "newest" | "oldest";

const PAGE_SIZE = 30;

const ADMIN_ACTIONS: Array<{ label: string; payload: SimulatePayload; primary?: boolean }> = [
  { label: "Simulate ball", payload: {}, primary: true },
  { label: "4", payload: { runsBatter: 4 } },
  { label: "6", payload: { runsBatter: 6 } },
  { label: "Wide", payload: { extraType: "wide" } },
  { label: "NB+4", payload: { extraType: "noball", runsBatter: 4 } },
  { label: "Wicket", payload: { isWicket: true, wicketType: "bowled" } },
];

const FILTER_OPTIONS: Array<{ id: OutcomeFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "wickets", label: "Wickets" },
  { id: "boundaries", label: "4s & 6s" },
  { id: "extras", label: "Extras" },
];

interface OverGroup {
  key: string;
  innings: 1 | 2;
  overNumber: number;
  balls: BallRecord[];
  runs: number;
  wickets: number;
}

interface SummaryKpis {
  score: string;
  runRate: string;
  topScorer: string;
  bestBowler: string;
}

function splitMatchCycles(balls: BallRecord[]): BallRecord[][] {
  if (balls.length === 0) return [];
  const ordered = [...balls].sort((a, b) => a.seq - b.seq);
  const startIndices: number[] = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const b = ordered[i];
    if (b.innings === 1 && b.overNumber === 0 && b.ballInOver === 1) {
      let start = i;
      // Include any leading wide/no-ball deliveries (0.0) from the opening over of this cycle.
      while (
        start > 0 &&
        ordered[start - 1].innings === 1 &&
        ordered[start - 1].overNumber === 0 &&
        ordered[start - 1].ballInOver === 0
      ) {
        start -= 1;
      }
      if (startIndices[startIndices.length - 1] !== start) {
        startIndices.push(start);
      }
    }
  }

  if (startIndices.length === 0) return [ordered];

  const cycles: BallRecord[][] = [];
  if (startIndices[0] > 0) {
    cycles.push(ordered.slice(0, startIndices[0]));
  }
  for (let c = 0; c < startIndices.length; c += 1) {
    const from = startIndices[c];
    const to = c + 1 < startIndices.length ? startIndices[c + 1] : ordered.length;
    cycles.push(ordered.slice(from, to));
  }
  return cycles;
}

function getCycleBallsForSummary(
  cycles: BallRecord[][],
  summary: InningsSummaryRecord,
): BallRecord[] {
  const summaryMs = summary.createdAt ? Date.parse(summary.createdAt) : Number.NaN;
  const hasValidTs = Number.isFinite(summaryMs);

  let latestWithInnings: BallRecord[] = [];
  for (let i = cycles.length - 1; i >= 0; i -= 1) {
    const innBalls = cycles[i].filter((b) => b.innings === summary.innings);
    if (innBalls.length === 0) continue;
    if (latestWithInnings.length === 0) latestWithInnings = innBalls;
    if (!hasValidTs) return innBalls;

    const lastBallMs = Date.parse(innBalls[innBalls.length - 1].emittedAt);
    if (Number.isFinite(lastBallMs) && lastBallMs <= summaryMs + 15_000) {
      return innBalls;
    }
  }
  return latestWithInnings;
}

function computeInningsKpis(innBalls: BallRecord[]): SummaryKpis | null {
  if (innBalls.length === 0) return null;

  let runs = 0;
  let wickets = 0;
  let legal = 0;
  const batters = new Map<string, number>();
  const bowlers = new Map<string, { wickets: number; runs: number }>();

  for (const b of innBalls) {
    runs += b.runsTotal;
    if (b.isWicket) wickets += 1;
    if (b.isLegal) legal += 1;
    batters.set(b.batter, (batters.get(b.batter) ?? 0) + b.runsBatter);

    const bw = bowlers.get(b.bowler) ?? { wickets: 0, runs: 0 };
    if (b.extraType !== "bye" && b.extraType !== "legbye") {
      bw.runs += b.runsTotal;
    } else {
      bw.runs += b.runsBatter;
    }
    if (b.isWicket && b.wicketType !== "runout") bw.wickets += 1;
    bowlers.set(b.bowler, bw);
  }

  const oversStr = `${Math.floor(legal / 6)}.${legal % 6}`;
  const rr = legal > 0 ? ((runs * 6) / legal).toFixed(2) : "0.00";
  const topBat = Array.from(batters.entries()).sort((a, b) => b[1] - a[1])[0];
  const topBowl = Array.from(bowlers.entries()).sort(
    (a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs,
  )[0];

  return {
    score: `${runs}/${wickets} (${oversStr})`,
    runRate: rr,
    topScorer: topBat ? `${topBat[0]} (${topBat[1]})` : "—",
    bestBowler: topBowl ? `${topBowl[0]} (${topBowl[1].wickets}/${topBowl[1].runs})` : "—",
  };
}

export function FeedPanel({
  matchId,
  balls,
  summaries,
  loading,
  error,
  session,
  activeTab,
  onTabChange,
  onRetry,
}: FeedPanelProps) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<OutcomeFilter>("all");
  const [sortOrder, setSortOrder] = useState<SortOrder>("newest");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [expandedSeq, setExpandedSeq] = useState<number | null>(null);
  const [showBackToLatest, setShowBackToLatest] = useState(false);

  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Partial<Record<LeftPaneTab, HTMLButtonElement | null>>>({});

  const cycles = useMemo(() => splitMatchCycles(balls), [balls]);
  const currentCycleBalls = useMemo(
    () => (cycles.length > 0 ? cycles[cycles.length - 1] : []),
    [cycles],
  );

  const latestSeq = useMemo(
    () =>
      currentCycleBalls.length
        ? currentCycleBalls.reduce((max, b) => (b.seq > max ? b.seq : max), 0)
        : -1,
    [currentCycleBalls],
  );

  const orderedSummaries = useMemo(
    () => [...summaries].sort((a, b) => b.innings - a.innings),
    [summaries],
  );

  const overTotals = useMemo(() => {
    const map = new Map<string, { runs: number; wickets: number }>();
    for (const ball of currentCycleBalls) {
      const key = `${ball.innings}-${ball.overNumber}`;
      const curr = map.get(key) ?? { runs: 0, wickets: 0 };
      curr.runs += ball.runsTotal;
      if (ball.isWicket) curr.wickets += 1;
      map.set(key, curr);
    }
    return map;
  }, [currentCycleBalls]);

  const filteredBalls = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = currentCycleBalls.filter((ball) => {
      if (filter === "wickets" && !ball.isWicket) return false;
      if (filter === "boundaries" && ball.runsBatter < 4) return false;
      if (filter === "extras" && ball.extraType === null) return false;
      if (query) {
        const haystack = [
          ball.batter,
          ball.bowler,
          ball.nonStriker ?? "",
          ball.commentary ?? "",
          ball.extraType ?? "",
          ball.wicketType ?? "",
          `${ball.overNumber}.${ball.ballInOver}`,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });

    list.sort((a, b) => (sortOrder === "newest" ? b.seq - a.seq : a.seq - b.seq));
    return list;
  }, [currentCycleBalls, search, filter, sortOrder]);

  const visibleBalls = useMemo(
    () => filteredBalls.slice(0, visibleCount),
    [filteredBalls, visibleCount],
  );

  const overGroups = useMemo(() => {
    const groups: OverGroup[] = [];
    for (const ball of visibleBalls) {
      const key = `${ball.innings}-${ball.overNumber}`;
      const last = groups[groups.length - 1];
      if (last && last.key === key) {
        last.balls.push(ball);
      } else {
        const totals = overTotals.get(key) ?? {
          runs: ball.runsTotal,
          wickets: ball.isWicket ? 1 : 0,
        };
        groups.push({
          key,
          innings: ball.innings,
          overNumber: ball.overNumber,
          balls: [ball],
          runs: totals.runs,
          wickets: totals.wickets,
        });
      }
    }
    return groups;
  }, [visibleBalls, overTotals]);

  const hasActiveFilters = search.trim().length > 0 || filter !== "all";
  const remaining = Math.max(0, filteredBalls.length - visibleBalls.length);

  const resetFilters = () => {
    setSearch("");
    setFilter("all");
    setVisibleCount(PAGE_SIZE);
  };

  const triggerSimulate = async (payload: SimulatePayload) => {
    if (!session?.token || session.user.role !== "admin") return;
    setSimError(null);
    setSimulating(true);
    try {
      await api.simulateBall(matchId, session.token, payload);
    } catch (err) {
      setSimError(err instanceof ApiError ? err.message : "Failed to simulate ball.");
    } finally {
      setSimulating(false);
    }
  };

  const handleLeftTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft" || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const next: LeftPaneTab =
        e.key === "Home"
          ? "commentary"
          : e.key === "End"
            ? "summary"
            : activeTab === "commentary"
              ? "summary"
              : "commentary";
      onTabChange(next);
      tabRefs.current[next]?.focus();
    }
  };

  return (
    <section className="pane-card left-pane" aria-label="Match commentary and summary">
      {/* Pinned 2-tab header */}
      <div
        className="pane-tabs"
        role="tablist"
        aria-label="Feed view"
        onKeyDown={handleLeftTabKey}
      >
        <button
          ref={(el) => {
            tabRefs.current.commentary = el;
          }}
          id="left-tab-commentary"
          type="button"
          role="tab"
          className="pane-tab-btn"
          aria-selected={activeTab === "commentary"}
          tabIndex={activeTab === "commentary" ? 0 : -1}
          onClick={() => onTabChange("commentary")}
        >
          <ActivityIcon size={16} />
          <span>Live Commentary</span>
          <span className="tab-count">{currentCycleBalls.length}</span>
        </button>

        <button
          ref={(el) => {
            tabRefs.current.summary = el;
          }}
          id="left-tab-summary"
          type="button"
          role="tab"
          className="pane-tab-btn"
          aria-selected={activeTab === "summary"}
          tabIndex={activeTab === "summary" ? 0 : -1}
          onClick={() => onTabChange("summary")}
        >
          <ClipboardListIcon size={16} />
          <span>Innings Summary</span>
          <span className="tab-count">{summaries.length}</span>
        </button>
      </div>

      {/* Live Commentary Tab Panel */}
      <div
        role="tabpanel"
        aria-labelledby="left-tab-commentary"
        hidden={activeTab !== "commentary"}
        className="pane-tabpanel"
      >
        {session?.user.role === "admin" && (
          <div className="admin-bar" aria-label="Admin simulator controls">
            <span className="admin-bar-tag">Admin</span>
            <div className="admin-bar-btns">
              {ADMIN_ACTIONS.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  className={action.primary ? "btn btn-primary btn-xs" : "btn btn-secondary btn-xs"}
                  disabled={simulating}
                  onClick={() => void triggerSimulate(action.payload)}
                >
                  {action.label}
                </button>
              ))}
            </div>
            {simError && (
              <p role="alert" className="inline-alert alert-error">
                {simError}
              </p>
            )}
          </div>
        )}

        <div className="feed-toolbar">
          <div className="search-wrap">
            <label htmlFor="feed-search" className="visually-hidden">
              Search deliveries, players, or commentary
            </label>
            <SearchIcon size={15} className="search-icon" />
            <input
              id="feed-search"
              type="search"
              className="input search-input"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setVisibleCount(PAGE_SIZE);
              }}
              placeholder="Search batter, bowler, commentary…"
            />
          </div>

          <div className="toolbar-controls">
            <div className="filter-pills" role="group" aria-label="Filter deliveries">
              {FILTER_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`filter-pill ${filter === opt.id ? "is-active" : ""}`}
                  aria-pressed={filter === opt.id}
                  onClick={() => {
                    setFilter(opt.id);
                    setVisibleCount(PAGE_SIZE);
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="sort-group">
              <label htmlFor="feed-sort" className="visually-hidden">
                Sort deliveries
              </label>
              <select
                id="feed-sort"
                className="input select-compact"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value === "oldest" ? "oldest" : "newest")}
              >
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
              </select>
            </div>
          </div>

          {hasActiveFilters && (
            <div className="active-filter-bar">
              <span className="meta-text">
                Showing {filteredBalls.length} of {currentCycleBalls.length}
              </span>
              <button type="button" className="text-link-btn" onClick={resetFilters}>
                Clear filters
              </button>
            </div>
          )}
        </div>

        <div className="pane-scroll-wrap">
          <div
            ref={scrollRef}
            className="pane-scroll-body"
            onScroll={(e) => setShowBackToLatest(e.currentTarget.scrollTop > 220)}
          >
            {error && (
              <div role="alert" className="inline-alert alert-error alert-with-action alert-pad">
                <span>{error}</span>
                <button type="button" className="btn btn-secondary btn-xs" onClick={onRetry}>
                  Retry
                </button>
              </div>
            )}

            {loading && currentCycleBalls.length === 0 ? (
              <div className="skeleton-list" aria-busy="true" aria-label="Loading deliveries">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="skeleton-row">
                    <span className="skeleton-badge" />
                    <div className="skeleton-lines">
                      <span className="skeleton-line skeleton-line-lg" />
                      <span className="skeleton-line skeleton-line-sm" />
                    </div>
                  </div>
                ))}
              </div>
            ) : currentCycleBalls.length === 0 ? (
              <div className="empty-state">
                <ActivityIcon size={28} className="empty-icon" />
                <p className="empty-title">No deliveries yet</p>
                <p className="empty-sub">
                  Ball-by-ball updates and AI commentary will stream here automatically.
                </p>
              </div>
            ) : filteredBalls.length === 0 ? (
              <div className="empty-state">
                <SearchIcon size={26} className="empty-icon" />
                <p className="empty-title">No matching deliveries</p>
                <p className="empty-sub">Try adjusting your search query or filter pills.</p>
                <button type="button" className="btn btn-secondary btn-sm" onClick={resetFilters}>
                  Reset filters
                </button>
              </div>
            ) : (
              <div className="over-groups">
                {overGroups.map((group) => (
                  <div key={group.key} className="over-group">
                    <div className="over-sticky-header">
                      <h2 className="over-header-title">
                        Innings {group.innings} · Over {group.overNumber}
                      </h2>
                      <span className="over-header-pill">
                        {group.runs} {group.runs === 1 ? "run" : "runs"} · {group.wickets} wkt
                      </span>
                    </div>

                    <ol className="ball-rows">
                      {group.balls.map((ball) => {
                        const badge = formatBallBadge(ball);
                        const isLatest = ball.seq === latestSeq;
                        const isExpanded = expandedSeq === ball.seq;
                        const toneClass = ball.isWicket
                          ? "row-wicket"
                          : ball.runsBatter === 6
                            ? "row-six"
                            : "";
                        return (
                          <li
                            key={ball.seq}
                            className={`ball-row ${toneClass} ${isLatest ? "is-latest" : ""}`}
                          >
                            <button
                              type="button"
                              className="ball-row-btn"
                              aria-expanded={isExpanded}
                              onClick={() => setExpandedSeq(isExpanded ? null : ball.seq)}
                            >
                              <span className="ball-badge-col">
                                <span className={`ball-badge ball-badge-${badge.tone}`}>
                                  {badge.label}
                                </span>
                                <span className="ball-over-num">
                                  {ball.overNumber}.{ball.ballInOver}
                                </span>
                              </span>

                              <span className="ball-text-col">
                                <span
                                  className={`ball-commentary ${ball.commentary ? "" : "is-pending"}`}
                                >
                                  {ball.commentary ?? "Generating AI commentary…"}
                                </span>
                                <span className="ball-meta-line">
                                  {ball.bowler} to {ball.batter} · {ball.runsTotal}{" "}
                                  {ball.runsTotal === 1 ? "run" : "runs"}
                                  {!ball.isLegal ? " (extra ball)" : ""}
                                </span>
                              </span>

                              <ChevronDownIcon
                                size={16}
                                className={`row-chevron ${isExpanded ? "is-open" : ""}`}
                              />
                            </button>

                            {isExpanded && (
                              <div className="ball-detail-drawer">
                                <dl className="detail-grid">
                                  <div>
                                    <dt>Seq</dt>
                                    <dd className="mono">#{ball.seq}</dd>
                                  </div>
                                  <div>
                                    <dt>Batter</dt>
                                    <dd>{ball.batter}</dd>
                                  </div>
                                  <div>
                                    <dt>Non-striker</dt>
                                    <dd>{ball.nonStriker ?? "—"}</dd>
                                  </div>
                                  <div>
                                    <dt>Bowler</dt>
                                    <dd>{ball.bowler}</dd>
                                  </div>
                                  <div>
                                    <dt>Runs breakdown</dt>
                                    <dd>
                                      {ball.runsBatter} bat · {ball.runsExtras} extra
                                      {ball.extraType ? ` (${ball.extraType})` : ""}
                                      {ball.isWicket ? ` · ${ball.wicketType ?? "wicket"}` : ""}
                                    </dd>
                                  </div>
                                  <div>
                                    <dt>Time</dt>
                                    <dd className="mono">
                                      {new Date(ball.emittedAt).toLocaleTimeString([], {
                                        hour: "2-digit",
                                        minute: "2-digit",
                                        second: "2-digit",
                                      })}
                                    </dd>
                                  </div>
                                </dl>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                ))}

                {remaining > 0 && (
                  <div className="load-more-row">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                    >
                      Load more ({remaining} older)
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {showBackToLatest && (
            <button
              type="button"
              className="floating-top-btn"
              onClick={() => scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" })}
            >
              <ArrowUpIcon size={15} />
              <span>Back to latest</span>
            </button>
          )}
        </div>
      </div>

      {/* Innings Summary Tab Panel */}
      <div
        role="tabpanel"
        aria-labelledby="left-tab-summary"
        hidden={activeTab !== "summary"}
        className="pane-tabpanel"
      >
        <div className="pane-scroll-body summary-scroll-body">
          {orderedSummaries.length === 0 ? (
            <div className="empty-state">
              <ClipboardListIcon size={28} className="empty-icon" />
              <p className="empty-title">No innings summaries yet</p>
              <p className="empty-sub">
                AI-generated highlights and KPIs will appear here automatically once an innings concludes.
              </p>
            </div>
          ) : (
            <div className="summary-card-list">
              {orderedSummaries.map((summary) => {
                const kpis = computeInningsKpis(getCycleBallsForSummary(cycles, summary));
                return (
                  <article key={`summary-${summary.innings}`} className="summary-card">
                    <div className="summary-card-head">
                      <h2 className="summary-title">Innings {summary.innings} AI Summary</h2>
                      <span className="over-header-pill">3 highlights</span>
                    </div>

                    {kpis && (
                      <div className="kpi-grid">
                        <div className="kpi-pill">
                          <span className="kpi-label">Total</span>
                          <span className="kpi-val mono">{kpis.score}</span>
                        </div>
                        <div className="kpi-pill">
                          <span className="kpi-label">Run rate</span>
                          <span className="kpi-val mono">{kpis.runRate}</span>
                        </div>
                        <div className="kpi-pill">
                          <span className="kpi-label">Top scorer</span>
                          <span className="kpi-val">{kpis.topScorer}</span>
                        </div>
                        <div className="kpi-pill">
                          <span className="kpi-label">Best bowler</span>
                          <span className="kpi-val">{kpis.bestBowler}</span>
                        </div>
                      </div>
                    )}

                    <ul className="summary-bullets">
                      {summary.highlights.map((line, idx) => (
                        <li key={idx}>{line}</li>
                      ))}
                    </ul>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
