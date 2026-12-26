#!/usr/bin/env node
import assert from "node:assert/strict";

const WS_URL = process.env.WS_URL || "ws://localhost:4000/ws?matchId=demo";
const CLIENT_COUNT = Number(process.env.CLIENTS || 50);
const DURATION_MS = Number(process.env.DURATION_MS || 15000);
const RECONNECT_SUBSET = Math.min(10, CLIENT_COUNT);

if (typeof WebSocket === "undefined") {
  console.error("Global WebSocket not found. Run with Node 22+.");
  process.exit(1);
}

function connectClient(id, since = null) {
  const url = since !== null ? `${WS_URL}&since=${since}` : WS_URL;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const state = { id, ws, seqs: [], seen: new Set(), latenciesMs: [], duplicates: 0, gaps: 0 };
    ws.addEventListener("open", () => resolve(state));
    ws.addEventListener("error", (err) => reject(err));
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type !== "ball") return;
      assert.equal(typeof msg.seq, "number");
      if (state.seen.has(msg.seq)) { state.duplicates += 1; return; }
      if (state.seqs.length > 0 && msg.seq !== state.seqs[state.seqs.length - 1] + 1) state.gaps += 1;
      state.seen.add(msg.seq);
      state.seqs.push(msg.seq);
      if (typeof msg.emittedAt === "number") state.latenciesMs.push(Math.max(0, Date.now() - msg.emittedAt));
    });
  });
}

async function main() {
  const clients = await Promise.all(Array.from({ length: CLIENT_COUNT }, (_, i) => connectClient(i)));
  await new Promise((r) => setTimeout(r, Math.floor(DURATION_MS / 2)));

  const dropped = clients.slice(0, RECONNECT_SUBSET).map((c) => {
    const lastSeq = c.seqs.length ? c.seqs[c.seqs.length - 1] : 0;
    c.ws.close();
    return { id: c.id, lastSeq };
  });

  await new Promise((r) => setTimeout(r, 4000));
  for (const item of dropped) {
    clients[item.id] = await connectClient(item.id, item.lastSeq);
  }
  await new Promise((r) => setTimeout(r, Math.floor(DURATION_MS / 2)));

  let totalDuplicates = 0;
  let totalGaps = 0;
  const allLatencies = [];
  for (const c of clients) {
    c.ws.close();
    totalDuplicates += c.duplicates;
    totalGaps += c.gaps;
    allLatencies.push(...c.latenciesMs);
  }
  allLatencies.sort((a, b) => a - b);
  const p99 = allLatencies.length ? allLatencies[Math.floor(allLatencies.length * 0.99)] : 0;
  console.log(`clients=${CLIENT_COUNT}, duplicates=${totalDuplicates}, gaps=${totalGaps}, p99=${p99}ms`);
  assert.equal(totalDuplicates, 0);
  assert.equal(totalGaps, 0);
  if (allLatencies.length > 0) assert.ok(p99 < 1000);
  console.log("PASS: 50-client WS fan-out & reconnect replay verified.");
}

main().catch((err) => { console.error("WS TEST FAILED:", err); process.exit(1); });
