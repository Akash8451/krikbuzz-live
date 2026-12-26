import { useEffect, useState } from "react";

export function App() {
  const [health, setHealth] = useState<string>("checking...");

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((d) => setHealth(d.status || "unknown"))
      .catch(() => setHealth("offline"));
  }, []);

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 480, margin: "0 auto", padding: 16 }}>
      <h1>Krikbuzz Live</h1>
      <p role="status" aria-live="polite">
        API status: <strong>{health}</strong>
      </p>
      <p>M0 starter shell ready. Run <code>/build-milestone M1</code> in Antigravity to continue.</p>
    </main>
  );
}
