import { type FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../lib/api";
import type { AuthSession } from "../types";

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
  "Who is the top scorer?",
  "What is the current score?",
  "Most wickets so far?",
  "Extras breakdown?",
];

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
    if (!trimmed) return;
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
      setError("Voice input failed or microphone permission was denied.");
    };
    recognition.onend = () => {
      setListening(false);
    };

    recognitionRef.current = recognition;
    setError(null);
    setListening(true);
    recognition.start();
  };

  return (
    <div className="panel-body">
      <section className="card" aria-label="Ask the match AI">
        <div className="card-head-inline">
          <h2 className="section-heading">Ask the Match</h2>
          <span className="muted-count">SQL-grounded · Zero guesswork</span>
        </div>

        <div className="chip-row" aria-label="Suggested questions">
          {QUICK_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              className="prompt-chip"
              disabled={loading}
              onClick={() => void submitQuestion(prompt)}
            >
              {prompt}
            </button>
          ))}
        </div>

        <form className="composer-form" onSubmit={handleSubmit}>
          <label htmlFor="ask-input" className="visually-hidden">
            Ask a question about the current match
          </label>
          <input
            id="ask-input"
            type="text"
            maxLength={500}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about score, top scorer, wickets, overs…"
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
              <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="9" y="2" width="6" height="11" rx="3" />
                <path d="M5 10a7 7 0 0 0 14 0" />
                <line x1="12" y1="17" x2="12" y2="22" />
              </svg>
            </button>
          )}
          <button
            type="submit"
            className="primary-btn compact-btn"
            disabled={loading || !question.trim()}
          >
            {loading ? "…" : "Ask"}
          </button>
        </form>

        {error && (
          <p role="alert" className="alert-box alert-error">
            {error}
          </p>
        )}

        <div className="qa-list" aria-live="polite">
          {turns.length === 0 ? (
            <div className="state-box">
              Answers come strictly from live PostgreSQL match data—unknown facts (like ball speed or weather) are explicitly refused.
            </div>
          ) : (
            turns.map((turn) => (
              <article key={turn.id} className="qa-card">
                <p className="qa-q">{turn.question}</p>
                <p className="qa-a">{turn.answer}</p>
              </article>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
