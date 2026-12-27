import { type FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../lib/api";
import type { AuthSession } from "../types";

export interface AuthDialogProps {
  open: boolean;
  session: AuthSession | null;
  onClose: () => void;
  onAuthenticated: (session: AuthSession) => void;
  onLogout: () => void;
}

export function AuthDialog({
  open,
  session,
  onClose,
  onAuthenticated,
  onLogout,
}: AuthDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Open/close via native showModal() so browser handles inert page, focus trap, Esc, and focus return.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setError(null);
      try {
        dialog.showModal();
      } catch {
        setError("Unable to open account dialog. Please try again.");
      }
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Fallback light-dismiss for browsers lacking native <dialog closedby="any"> support (e.g., Safari).
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = "";
      onClose();
    };
    dialog.addEventListener("close", handleClose);

    if ("closedBy" in HTMLDialogElement.prototype) {
      return () => dialog.removeEventListener("close", handleClose);
    }

    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    };
    dialog.addEventListener("pointerdown", onPointerDown);
    dialog.addEventListener("pointerup", onPointerUp);

    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("pointerup", onPointerUp);
    };
  }, [onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const auth =
        mode === "signup"
          ? await api.signup(email.trim(), password, name.trim())
          : await api.login(email.trim(), password);
      onAuthenticated(auth);
      setPassword("");
      setName("");
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to reach server. Please check your connection.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="auth-dialog"
      aria-labelledby="auth-dialog-title"
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="dialog-card">
        <div className="dialog-header">
          <h1 id="auth-dialog-title" className="dialog-title">
            {session ? "Your Account" : mode === "login" ? "Sign in to Krikbuzz" : "Create fan account"}
          </h1>
          <button
            type="button"
            className="icon-close-btn"
            onClick={onClose}
            aria-label="Close account dialog"
          >
            ✕
          </button>
        </div>

        {session ? (
          <div className="account-body">
            <div className="account-summary">
              <p className="account-name">{session.user.name}</p>
              <p className="account-email">{session.user.email}</p>
              <span className="role-pill">{session.user.role}</span>
            </div>
            <p className="muted-note">
              You are signed in and ready to submit over predictions and join live fan chat.
            </p>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                onLogout();
                onClose();
              }}
            >
              Log out
            </button>
          </div>
        ) : (
          <>
            <div className="mode-toggle" role="group" aria-label="Authentication mode">
              <button
                type="button"
                className={mode === "login" ? "mode-btn is-selected" : "mode-btn"}
                aria-pressed={mode === "login"}
                onClick={() => {
                  setMode("login");
                  setError(null);
                }}
              >
                Log in
              </button>
              <button
                type="button"
                className={mode === "signup" ? "mode-btn is-selected" : "mode-btn"}
                aria-pressed={mode === "signup"}
                onClick={() => {
                  setMode("signup");
                  setError(null);
                }}
              >
                Sign up
              </button>
            </div>

            <form className="auth-form" onSubmit={handleSubmit}>
              {mode === "signup" && (
                <div className="field">
                  <label htmlFor="auth-name">Name</label>
                  <input
                    id="auth-name"
                    className="input"
                    type="text"
                    required
                    minLength={1}
                    maxLength={80}
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Aarav"
                  />
                </div>
              )}

              <div className="field">
                <label htmlFor="auth-email">Email</label>
                <input
                  id="auth-email"
                  className="input"
                  type="email"
                  required
                  autoFocus
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  aria-invalid={error ? "true" : undefined}
                  aria-describedby={error ? "auth-error" : undefined}
                />
              </div>

              <div className="field">
                <label htmlFor="auth-password">Password</label>
                {mode === "signup" && (
                  <span id="auth-pwd-hint" className="field-hint">
                    At least 8 characters.
                  </span>
                )}
                <input
                  id="auth-password"
                  className="input"
                  type="password"
                  required
                  minLength={mode === "signup" ? 8 : 1}
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                  aria-describedby={mode === "signup" ? "auth-pwd-hint" : undefined}
                  aria-invalid={error ? "true" : undefined}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>

              {error && (
                <p id="auth-error" role="alert" className="inline-alert alert-error">
                  {error}
                </p>
              )}

              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting
                  ? mode === "signup"
                    ? "Creating account…"
                    : "Signing in…"
                  : mode === "signup"
                    ? "Create account"
                    : "Sign in"}
              </button>
            </form>
          </>
        )}
      </div>
    </dialog>
  );
}
