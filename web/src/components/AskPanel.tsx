import { type FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../lib/api";
import type { AuthSession } from "../types";
import { MicIcon, SendIcon, SparklesIcon } from "./Icons";

export interface AskPanelProps {
  matchId: string;
  session: AuthSession | null;
}

interface QaTurn {
  id: number;
  question: string;
  answer: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const QUICK_PROMPTS = [
  "Top scorer so far?",
  "Best bowling figures?",
  "Summary of wickets",
];

const INVALID_QUESTION_MESSAGE = "Please ask a plain-text question about the match.";
const MAX_QUESTION_LENGTH = 240;
const JSON_PAYLOAD_PATTERN = /^[\s]*[\[{]/;
const HTML_TAG_PATTERN = /<[^>]+>/;
const SQL_KEYWORD_PATTERN = /(SELECT|DROP|INSERT|UPDATE|DELETE)\s+/i;
const JAVASCRIPT_PROTOCOL_PATTERN = /javascript:/i;

function validateQuestion(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "Question is required.";
  if (trimmed.length > MAX_QUESTION_LENGTH) {
    return `Question must be at most ${MAX_QUESTION_LENGTH} characters.`;
  }
  if (
    JSON_PAYLOAD_PATTERN.test(trimmed) ||
    HTML_TAG_PATTERN.test(trimmed) ||
    SQL_KEYWORD_PATTERN.test(trimmed) ||
    JAVASCRIPT_PROTOCOL_PATTERN.test(trimmed)
  ) {
    return INVALID_QUESTION_MESSAGE;
  }
  return null;
}

export function AskPanel({ matchId, session }: AskPanelProps) {
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<QaTurn[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechCtor = getSpeechRecognitionCtor();

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  const submitQuestion = async (q: string) => {
    const trimmed = q.trim();
    const validationError = validateQuestion(trimmed);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const { answer } = await api.askMatch(matchId, trimmed, session?.token);
      setTurns((prev) => [{ id: Date.now(), question: trimmed, answer }, ...prev]);
      setQuestion("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Unable to answer right now.");
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestion(question);
  };

  const toggleVoice = () => {
    if (!speechCtor) return;
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const recognition = new speechCtor();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim();
      if (transcript) {
        setQuestion(transcript);
        void submitQuestion(transcript);
      }
    };
    recognition.onerror = () => {
      setListening(false);
      setError("Voice input failed or microphone access was denied.");
    };
    recognition.onend = () => {
      setListening(false);
    };

    recognitionRef.current = recognition;
    setError(null);
    try {
      setListening(true);
      recognition.start();
    } catch {
      setListening(false);
      setError("Could not start voice input. Please check microphone permissions.");
    }
  };

  return (
    <div className="stream-pane">
      <div className="stream-pane-head">
        <h2 className="pane-heading">Ask the match</h2>
        <span className="meta-text">SQL-grounded</span>
      </div>

      <div className="stream-scroll" aria-live="polite">
        {turns.length === 0 ? (
          <div className="empty-state empty-compact">
            <SparklesIcon size={26} className="empty-icon" />
            <p className="empty-title">Ask anything about the match</p>
            <p className="empty-sub">
              Grounded strictly in live PostgreSQL data—unknown stats are explicitly refused.
            </p>
            <div className="quick-chip-grid" aria-label="Suggested questions">
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="quick-prompt-chip"
                  disabled={loading}
                  onClick={() => void submitQuestion(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="qa-stack">
            {turns.map((turn) => (
              <article key={turn.id} className="qa-card">
                <p className="qa-q">{turn.question}</p>
                <p className="qa-a">{turn.answer}</p>
              </article>
            ))}
          </div>
        )}
      </div>

      <div className="pinned-composer">
        {error && (
          <p role="alert" className="inline-alert alert-error">
            {error}
          </p>
        )}

        <form className="composer-row" onSubmit={handleSubmit}>
          <label htmlFor="ask-input" className="visually-hidden">
            Ask a question about the current match
          </label>
          <input
            id="ask-input"
            type="text"
            className="input input-h40"
            maxLength={MAX_QUESTION_LENGTH}
            value={question}
            onChange={(e) => {
              setQuestion(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Ask about score, batters, wickets…"
            disabled={loading}
          />
          {speechCtor && (
            <button
              type="button"
              className={`mic-btn ${listening ? "is-listening" : ""}`}
              onClick={toggleVoice}
              aria-pressed={listening}
              aria-label={listening ? "Stop voice input" : "Ask by voice"}
              title={listening ? "Listening… tap to stop" : "Ask by voice"}
            >
              <MicIcon size={17} />
            </button>
          )}
          <button
            type="submit"
            className="btn btn-primary composer-send-btn"
            aria-label="Ask question"
            disabled={loading || !question.trim()}
          >
            {loading ? "…" : <SendIcon size={17} />}
          </button>
        </form>
      </div>
    </div>
  );
}
