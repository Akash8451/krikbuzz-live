import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { AskPanel } from "./components/AskPanel";
import { AuthDialog } from "./components/AuthDialog";
import { ChatPanel } from "./components/ChatPanel";
import { FeedPanel, type LeftPaneTab } from "./components/FeedPanel";
import {
  ActivityIcon,
  ChatIcon,
  ClipboardListIcon,
  SparklesIcon,
  TrophyIcon,
} from "./components/Icons";
import { PredictPanel } from "./components/PredictPanel";
import { MatchSummaryBand, ScoreHeader } from "./components/ScoreHeader";
import { useMatchStream } from "./hooks/useMatchStream";
import { api } from "./lib/api";
import {
  loadAuthSession,
  loadCachedMatch,
  loadWicketAlertOptIn,
  saveAuthSession,
  saveCachedMatch,
  saveWicketAlertOptIn,
} from "./lib/storage";
import type {
  AuthSession,
  BallRecord,
  ChatMessage,
  InningsSummaryRecord,
  LeaderboardEntry,
  MatchSummary,
  Scorecard,
} from "./types";

const MATCH_ID = "demo";
const EMPTY_SCORECARD: Scorecard = { runs: 0, wickets: 0, overs: "0.0", runRate: 0 };

type RightTabId = "predict" | "chat" | "ask";
type MobilePaneId = "feed" | "summary" | "predict" | "chat" | "ask";

const RIGHT_TABS: Array<{ id: RightTabId; label: string }> = [
  { id: "predict", label: "Predict" },
  { id: "chat", label: "Fan Chat" },
  { id: "ask", label: "Ask AI" },
];

const MOBILE_NAV_ITEMS: Array<{ id: MobilePaneId; label: string }> = [
  { id: "feed", label: "Feed" },
  { id: "summary", label: "Summary" },
  { id: "predict", label: "Predict" },
  { id: "chat", label: "Chat" },
  { id: "ask", label: "Ask AI" },
];

function mergeBallsBySeq(existing: BallRecord[], incoming: BallRecord[]): BallRecord[] {
  const bySeq = new Map<number, BallRecord>();
  for (const b of existing) bySeq.set(b.seq, b);
  for (const b of incoming) {
    const prev = bySeq.get(b.seq);
    bySeq.set(b.seq, prev ? { ...prev, ...b, commentary: b.commentary ?? prev.commentary } : b);
  }
  return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
}

function mergeChatById(existing: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map<number, ChatMessage>();
  for (const m of existing) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return Array.from(byId.values())
    .sort((a, b) => a.id - b.id)
    .slice(-50);
}

function mergeSummaries(
  existing: InningsSummaryRecord[],
  incoming: InningsSummaryRecord[],
): InningsSummaryRecord[] {
  const byInn = new Map<number, InningsSummaryRecord>();
  for (const s of existing) byInn.set(s.innings, s);
  for (const s of incoming) byInn.set(s.innings, s);
  return Array.from(byInn.values()).sort((a, b) => a.innings - b.innings);
}

export function App() {
  const initialCacheRef = useRef(loadCachedMatch(MATCH_ID));
  const [leftTab, setLeftTab] = useState<LeftPaneTab>("commentary");
  const [rightTab, setRightTab] = useState<RightTabId>("predict");
  const [mobilePane, setMobilePane] = useState<MobilePaneId>("feed");
  const rightTabRefs = useRef<Partial<Record<RightTabId, HTMLButtonElement | null>>>({});

  const [session, setSession] = useState<AuthSession | null>(() => loadAuthSession());
  const [authOpen, setAuthOpen] = useState(false);

  const [match, setMatch] = useState<MatchSummary | null>(() => initialCacheRef.current?.match ?? null);
  const [scorecard, setScorecard] = useState<Scorecard>(
    () => initialCacheRef.current?.scorecard ?? EMPTY_SCORECARD,
  );
  const [balls, setBalls] = useState<BallRecord[]>(() => initialCacheRef.current?.balls ?? []);
  const [summaries, setSummaries] = useState<InningsSummaryRecord[]>(
    () => initialCacheRef.current?.summaries ?? [],
  );
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [lastSeq, setLastSeq] = useState<number>(() => initialCacheRef.current?.lastSeq ?? 0);
  const [cachedAt, setCachedAt] = useState<string | null>(
    () => initialCacheRef.current?.cachedAt ?? null,
  );

  const [loading, setLoading] = useState(true);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const notificationsSupported = typeof window !== "undefined" && "Notification" in window;
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(
    () => (notificationsSupported ? Notification.permission : "denied"),
  );
  const [wicketAlertsEnabled, setWicketAlertsEnabled] = useState<boolean>(() =>
    notificationsSupported && Notification.permission === "granted" ? loadWicketAlertOptIn() : false,
  );

  const refreshMatchMeta = useCallback(async () => {
    try {
      const { matches } = await api.getMatches();
      const demo = matches.find((m) => m.id === MATCH_ID) ?? matches[0] ?? null;
      if (demo) {
        setMatch(demo);
        if (demo.lastSeq >= lastSeq) {
          setScorecard(demo.scorecard);
        }
      }
    } catch {
      // Keep last cached match state while offline.
    }
  }, [lastSeq]);

  const hydrate = useCallback(async () => {
    setLoading(true);
    setFeedError(null);
    try {
      const [matchesRes, ballsRes, lbRes, chatRes, sumRes] = await Promise.all([
        api.getMatches(),
        api.getBalls(MATCH_ID, 0),
        api.getLeaderboard(MATCH_ID),
        api.getChat(MATCH_ID),
        api.getSummaries(MATCH_ID),
      ]);

      const demo = matchesRes.matches.find((m) => m.id === MATCH_ID) ?? matchesRes.matches[0] ?? null;
      if (demo) {
        setMatch(demo);
        setScorecard(demo.scorecard);
      }
      setBalls((prev) => {
        const merged = mergeBallsBySeq(prev, ballsRes.balls);
        const maxSeq = merged.length ? merged[merged.length - 1].seq : demo?.lastSeq ?? 0;
        setLastSeq((cur) => Math.max(cur, maxSeq));
        return merged;
      });
      setLeaderboard(lbRes.leaderboard);
      setChatMessages((prev) => mergeChatById(prev, chatRes.messages));
      setSummaries((prev) => mergeSummaries(prev, sumRes.summaries));
    } catch (err) {
      if (initialCacheRef.current?.scorecard) {
        setFeedError("Showing cached match data — unable to reach the live server right now.");
      } else {
        setFeedError(
          err instanceof Error
            ? err.message
            : "Unable to load live match data. Please retry once the server is running.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  // Persist lastSeq + scorecard + recent balls + summaries in localStorage for offline PWA reload.
  useEffect(() => {
    const nowIso = new Date().toISOString();
    setCachedAt(nowIso);
    saveCachedMatch(MATCH_ID, {
      match,
      lastSeq,
      scorecard,
      balls,
      summaries,
      cachedAt: nowIso,
    });
  }, [match, lastSeq, scorecard, balls, summaries]);

  const wicketAlertsRef = useRef(wicketAlertsEnabled);
  wicketAlertsRef.current = wicketAlertsEnabled;

  const { status, retryInSec, advanceCursor } = useMatchStream({
    matchId: MATCH_ID,
    initialSince: lastSeq,
    onBall: ({ seq, ball, scorecard: nextScorecard, replayed }) => {
      setBalls((prev) => mergeBallsBySeq(prev, [ball]));
      setScorecard(nextScorecard);
      setLastSeq((prev) => Math.max(prev, seq));
      setMatch((prev) => {
        if (!prev) return prev;
        const overFinished = ball.isLegal && ball.ballInOver >= 6;
        return {
          ...prev,
          currentInnings: ball.innings,
          currentOver: overFinished ? ball.overNumber + 1 : ball.overNumber,
          currentBall: overFinished ? 0 : ball.ballInOver,
          lastSeq: Math.max(prev.lastSeq, seq),
          scorecard: nextScorecard,
        };
      });

      if (!replayed) {
        setAnnouncement(
          ball.isWicket
            ? `Wicket! ${ball.batter} dismissed by ${ball.bowler}. Score ${nextScorecard.runs} for ${nextScorecard.wickets} in ${nextScorecard.overs} overs.`
            : `${ball.overNumber}.${ball.ballInOver}: ${ball.runsTotal} runs. Score ${nextScorecard.runs} for ${nextScorecard.wickets} in ${nextScorecard.overs} overs.`,
        );

        if (
          ball.isWicket &&
          wicketAlertsRef.current &&
          notificationsSupported &&
          Notification.permission === "granted"
        ) {
          try {
            new Notification("Wicket — Krikbuzz Live", {
              body: `${ball.bowler} dismisses ${ball.batter}${ball.wicketType ? ` (${ball.wicketType})` : ""}. Score: ${nextScorecard.runs}/${nextScorecard.wickets} (${nextScorecard.overs} ov)`,
              icon: "/icon.svg",
              tag: `wicket-${MATCH_ID}-${seq}`,
            });
          } catch {
            // Ignore browsers restricting constructor notifications in background contexts.
          }
        }
      }

      if (!replayed && ((ball.isLegal && ball.ballInOver >= 6) || ball.isWicket)) {
        void refreshMatchMeta();
      }
    },
    onCommentary: (seq, text) => {
      setBalls((prev) => prev.map((b) => (b.seq === seq ? { ...b, commentary: text } : b)));
      setAnnouncement(text);
    },
    onChat: (message) => {
      setChatMessages((prev) => mergeChatById(prev, [message]));
    },
    onLeaderboard: (nextBoard) => {
      setLeaderboard(nextBoard);
    },
    onInningsSummary: (summary) => {
      setSummaries((prev) => mergeSummaries(prev, [summary]));
      void refreshMatchMeta();
    },
  });

  useEffect(() => {
    advanceCursor(lastSeq);
  }, [lastSeq, advanceCursor]);

  const handleToggleWicketAlerts = async () => {
    if (!notificationsSupported) return;
    if (wicketAlertsEnabled) {
      setWicketAlertsEnabled(false);
      saveWicketAlertOptIn(false);
      return;
    }
    if (Notification.permission === "granted") {
      setWicketAlertsEnabled(true);
      saveWicketAlertOptIn(true);
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      setNotificationPermission(permission);
      const granted = permission === "granted";
      setWicketAlertsEnabled(granted);
      saveWicketAlertOptIn(granted);
      if (!granted) {
        setAnnouncement("Wicket notifications were not enabled in browser settings.");
      }
    } catch {
      setWicketAlertsEnabled(false);
      saveWicketAlertOptIn(false);
      setAnnouncement("Unable to request notification permission in this browser.");
    }
  };

  const handleAuthenticated = (nextSession: AuthSession) => {
    setSession(nextSession);
    saveAuthSession(nextSession);
  };

  const handleLogout = () => {
    setSession(null);
    saveAuthSession(null);
  };

  const handleLeftTabChange = (next: LeftPaneTab) => {
    setLeftTab(next);
    setMobilePane(next === "commentary" ? "feed" : "summary");
  };

  const handleRightTabChange = (next: RightTabId) => {
    setRightTab(next);
    setMobilePane(next);
  };

  const handleSelectMobilePane = (id: MobilePaneId) => {
    setMobilePane(id);
    if (id === "feed") setLeftTab("commentary");
    else if (id === "summary") setLeftTab("summary");
    else setRightTab(id);
  };

  const handleRightTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = RIGHT_TABS.findIndex((t) => t.id === rightTab);
    let nextIdx = idx;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % RIGHT_TABS.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + RIGHT_TABS.length) % RIGHT_TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = RIGHT_TABS.length - 1;
    else return;
    e.preventDefault();
    const nextTab = RIGHT_TABS[nextIdx].id;
    handleRightTabChange(nextTab);
    rightTabRefs.current[nextTab]?.focus();
  };

  const isLeftVisibleMobile = mobilePane === "feed" || mobilePane === "summary";

  const renderRightIcon = (id: RightTabId) => {
    if (id === "predict") return <TrophyIcon size={16} />;
    if (id === "chat") return <ChatIcon size={16} />;
    return <SparklesIcon size={16} />;
  };

  const renderMobileIcon = (id: MobilePaneId) => {
    if (id === "feed") return <ActivityIcon size={19} />;
    if (id === "summary") return <ClipboardListIcon size={19} />;
    if (id === "predict") return <TrophyIcon size={19} />;
    if (id === "chat") return <ChatIcon size={19} />;
    return <SparklesIcon size={19} />;
  };

  return (
    <div className="app-shell">
      <div className="top-chrome">
        <ScoreHeader
          status={status}
          retryInSec={retryInSec}
          user={session?.user ?? null}
          wicketAlertsEnabled={wicketAlertsEnabled}
          notificationsSupported={notificationsSupported}
          notificationDenied={notificationPermission === "denied"}
          onToggleWicketAlerts={() => void handleToggleWicketAlerts()}
          onOpenAuth={() => setAuthOpen(true)}
        />

        <MatchSummaryBand
          match={match}
          scorecard={scorecard}
          recentBalls={balls}
          status={status}
          cachedAt={cachedAt}
          announcement={announcement}
        />
      </div>

      <main id="main-content" className="split-workspace" tabIndex={-1}>
        <div className={`workspace-slot ${isLeftVisibleMobile ? "" : "is-hidden-mobile"}`}>
          <FeedPanel
            matchId={MATCH_ID}
            balls={balls}
            summaries={summaries}
            loading={loading}
            error={feedError}
            session={session}
            activeTab={leftTab}
            onTabChange={handleLeftTabChange}
            onRetry={() => void hydrate()}
          />
        </div>

        <aside
          className={`pane-card right-pane ${isLeftVisibleMobile ? "is-hidden-mobile" : ""}`}
          aria-label="Interactive match tools"
        >
          <div className="right-pane-tabs-wrap">
            <div
              className="pill-tablist"
              role="tablist"
              aria-label="Interactive match tools"
              onKeyDown={handleRightTabKeyDown}
            >
              {RIGHT_TABS.map((tab) => {
                const selected = rightTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      rightTabRefs.current[tab.id] = el;
                    }}
                    id={`right-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    className="pill-tab-btn"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => handleRightTabChange(tab.id)}
                  >
                    {renderRightIcon(tab.id)}
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div
            role="tabpanel"
            aria-labelledby="right-tab-predict"
            hidden={rightTab !== "predict"}
            className="pane-tabpanel"
          >
            <PredictPanel
              matchId={MATCH_ID}
              match={match}
              balls={balls}
              leaderboard={leaderboard}
              session={session}
              onRequestAuth={() => setAuthOpen(true)}
            />
          </div>

          <div
            role="tabpanel"
            aria-labelledby="right-tab-chat"
            hidden={rightTab !== "chat"}
            className="pane-tabpanel"
          >
            <ChatPanel
              matchId={MATCH_ID}
              messages={chatMessages}
              session={session}
              onRequestAuth={() => setAuthOpen(true)}
            />
          </div>

          <div
            role="tabpanel"
            aria-labelledby="right-tab-ask"
            hidden={rightTab !== "ask"}
            className="pane-tabpanel"
          >
            <AskPanel matchId={MATCH_ID} session={session} />
          </div>
        </aside>
      </main>

      <nav className="mobile-bottom-nav" aria-label="Primary sections">
        {MOBILE_NAV_ITEMS.map((item) => {
          const active = mobilePane === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`bottom-nav-btn ${active ? "is-active" : ""}`}
              aria-current={active ? "page" : undefined}
              onClick={() => handleSelectMobilePane(item.id)}
            >
              <span className="bottom-nav-icon">
                {renderMobileIcon(item.id)}
                {item.id === "summary" && summaries.length > 0 && (
                  <span className="bottom-nav-badge" aria-label={`${summaries.length} summaries`}>
                    {summaries.length}
                  </span>
                )}
              </span>
              <span className="bottom-nav-label">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <AuthDialog
        open={authOpen}
        session={session}
        onClose={() => setAuthOpen(false)}
        onAuthenticated={handleAuthenticated}
        onLogout={handleLogout}
      />
    </div>
  );
}
