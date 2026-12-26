import { type FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../lib/api";
import type { AuthSession, ChatMessage } from "../types";

export interface ChatPanelProps {
  matchId: string;
  messages: ChatMessage[];
  session: AuthSession | null;
  onRequestAuth: () => void;
}

export function ChatPanel({ matchId, messages, session, onRequestAuth }: ChatPanelProps) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ tone: "warn" | "error"; text: string } | null>(null);
  const [cooldownSec, setCooldownSec] = useState<number>(0);
  const listEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages.length]);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = window.setTimeout(() => setCooldownSec((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [cooldownSec]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!session?.token) {
      onRequestAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;

    setNotice(null);
    setSending(true);
    try {
      await api.postChat(matchId, session.token, trimmed);
      setText("");
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          onRequestAuth();
          return;
        }
        if (err.status === 422) {
          setNotice({
            tone: "error",
            text: `Blocked by moderation: ${err.details?.reason || err.message}. Please keep chat respectful.`,
          });
          return;
        }
        if (err.status === 429) {
          const secs = err.details?.retryAfterMs ? Math.ceil(err.details.retryAfterMs / 1000) : 10;
          setCooldownSec(secs);
          setNotice({
            tone: "warn",
            text: `Slow down! Max 5 messages every 10s. Try again in ${secs}s.`,
          });
          return;
        }
        setNotice({ tone: "error", text: err.message });
      } else {
        setNotice({ tone: "error", text: "Unable to send message right now." });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="panel-body">
      <section className="card chat-card" aria-label="Moderated fan chat">
        <div className="card-head-inline">
          <h2 className="section-heading">Fan Chat</h2>
          <span className="muted-count">5 msgs / 10s · AI moderated</span>
        </div>

        <div className="chat-stream" role="log" aria-live="polite" aria-relevant="additions">
          {messages.length === 0 ? (
            <div className="state-box">No messages yet. Kick off the match conversation!</div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`chat-bubble ${msg.userId && msg.userId === session?.user.id ? "is-mine" : ""}`}
              >
                <div className="chat-meta">
                  <strong>{msg.user}</strong>
                  <time dateTime={msg.createdAt}>
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </time>
                </div>
                <p>{msg.text}</p>
              </div>
            ))
          )}
          <div ref={listEndRef} />
        </div>

        {notice && (
          <p role="alert" className={`alert-box ${notice.tone === "warn" ? "alert-warn" : "alert-error"}`}>
            {notice.text}
          </p>
        )}

        <form className="composer-form" onSubmit={handleSubmit}>
          <label htmlFor="chat-input" className="visually-hidden">
            Send a chat message
          </label>
          <input
            id="chat-input"
            type="text"
            maxLength={500}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={session ? "Cheer on your team…" : "Sign in to join the chat…"}
            disabled={sending || cooldownSec > 0}
          />
          <button
            type="submit"
            className="primary-btn compact-btn"
            disabled={sending || cooldownSec > 0 || (Boolean(session) && !text.trim())}
          >
            {cooldownSec > 0 ? `${cooldownSec}s` : session ? "Send" : "Sign in"}
          </button>
        </form>
        <p className="char-counter">{text.length}/500</p>
      </section>
    </div>
  );
}
