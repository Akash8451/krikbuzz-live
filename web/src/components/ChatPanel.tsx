import { type FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../lib/api";
import type { AuthSession, ChatMessage } from "../types";
import { ChatIcon, SendIcon } from "./Icons";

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
            text: `Blocked by moderation: ${err.details?.reason || err.message}.`,
          });
          return;
        }
        if (err.status === 429) {
          const secs = err.details?.retryAfterMs ? Math.ceil(err.details.retryAfterMs / 1000) : 10;
          setCooldownSec(secs);
          setNotice({
            tone: "warn",
            text: `Rate limit reached (5 msgs / 10s). Try again in ${secs}s.`,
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
    <div className="stream-pane">
      <div className="stream-pane-head">
        <h2 className="pane-heading">Live fan chat</h2>
        <span className="meta-text">5 / 10s · AI moderated</span>
      </div>

      <div className="stream-scroll" role="log" aria-live="polite" aria-relevant="additions">
        {messages.length === 0 ? (
          <div className="empty-state empty-compact">
            <ChatIcon size={24} className="empty-icon" />
            <p className="empty-title">No messages yet</p>
            <p className="empty-sub">Cheer on your side and start the conversation.</p>
          </div>
        ) : (
          <div className="chat-list">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`chat-bubble ${msg.userId && msg.userId === session?.user.id ? "is-mine" : ""}`}
              >
                <div className="chat-meta">
                  <strong>{msg.user}</strong>
                  <time className="mono" dateTime={msg.createdAt}>
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </time>
                </div>
                <p>{msg.text}</p>
              </div>
            ))}
            <div ref={listEndRef} />
          </div>
        )}
      </div>

      <div className="pinned-composer">
        {notice && (
          <p
            role="alert"
            className={`inline-alert ${notice.tone === "warn" ? "alert-warn" : "alert-error"}`}
          >
            {notice.text}
          </p>
        )}

        <form className="composer-row" onSubmit={handleSubmit}>
          <label htmlFor="chat-input" className="visually-hidden">
            Send a chat message
          </label>
          <input
            id="chat-input"
            type="text"
            className="input input-h40"
            maxLength={500}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={session ? "Write a message…" : "Sign in to chat…"}
            disabled={sending || cooldownSec > 0}
          />
          <button
            type="submit"
            className="btn btn-primary composer-send-btn"
            aria-label={cooldownSec > 0 ? `Cooldown ${cooldownSec} seconds` : session ? "Send message" : "Sign in"}
            disabled={sending || cooldownSec > 0 || (Boolean(session) && !text.trim())}
          >
            {cooldownSec > 0 ? <span className="mono">{cooldownSec}s</span> : <SendIcon size={17} />}
          </button>
        </form>
        <p className="char-counter mono">{text.length}/500</p>
      </div>
    </div>
  );
}
