#!/usr/bin/env node
import assert from "node:assert/strict";

const BASE_URL = (process.env.BASE_URL || "http://localhost:4000").replace(/\/$/, "");
const MATCH_ID = process.env.MATCH_ID || "demo";

async function req(path, { method = "GET", token, body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

async function main() {
  const health = await req("/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.data?.status, "ok");
  console.log("PASS: GET /api/health");

  const email = `fan_${Date.now()}@krikbuzz.test`;
  const password = "TestPassword123!";
  const signup = await req("/api/auth/signup", {
    method: "POST",
    body: { email, password, name: "Contract Fan" },
  });
  assert.ok([200, 201].includes(signup.status));
  assert.ok(signup.data?.token && signup.data?.user);

  const login = await req("/api/auth/login", { method: "POST", body: { email, password } });
  assert.equal(login.status, 200);
  const fanToken = login.data.token;
  console.log("PASS: Auth signup & login");

  assert.equal((await req(`/api/matches/${MATCH_ID}/simulate`, { method: "POST" })).status, 401);
  assert.equal((await req(`/api/matches/${MATCH_ID}/simulate`, { method: "POST", token: fanToken })).status, 403);
  console.log("PASS: RBAC on /simulate");

  assert.equal((await req("/api/matches", { token: fanToken })).status, 200);
  const ballsRes = await req(`/api/matches/${MATCH_ID}/balls?since=0`, { token: fanToken });
  assert.equal(ballsRes.status, 200);
  assert.ok(Array.isArray(ballsRes.data?.balls));
  for (let i = 1; i < ballsRes.data.balls.length; i++) {
    assert.ok(ballsRes.data.balls[i].seq > ballsRes.data.balls[i - 1].seq);
  }
  console.log(`PASS: Matches & replay (${ballsRes.data.balls.length} balls)`);

  const p1 = await req(`/api/matches/${MATCH_ID}/predictions`, {
    method: "POST", token: fanToken, body: { innings: 1, over: 19, bucket: "6-10" },
  });
  assert.ok([200, 201].includes(p1.status));
  const pDup = await req(`/api/matches/${MATCH_ID}/predictions`, {
    method: "POST", token: fanToken, body: { innings: 1, over: 19, bucket: "11+" },
  });
  assert.ok([400, 409].includes(pDup.status));
  assert.equal((await req(`/api/matches/${MATCH_ID}/leaderboard`, { token: fanToken })).status, 200);
  console.log("PASS: Predictions & leaderboard");

  const abusive = await req(`/api/matches/${MATCH_ID}/chat`, {
    method: "POST", token: fanToken, body: { text: "You are a pathetic idiot, go die!" },
  });
  assert.equal(abusive.status, 422);

  let saw429 = false;
  for (let i = 0; i < 7; i++) {
    const m = await req(`/api/matches/${MATCH_ID}/chat`, {
      method: "POST", token: fanToken, body: { text: `Great shot #${i}` },
    });
    if (m.status === 429) { saw429 = true; break; }
  }
  assert.ok(saw429, "Expected 429 after 5 messages in 10s");
  console.log("PASS: Chat moderation (422) & rate limit (429)");

  const ask = await req(`/api/matches/${MATCH_ID}/ask`, {
    method: "POST", token: fanToken, body: { question: "Who is the top scorer so far?" },
  });
  assert.equal(ask.status, 200);
  assert.equal(typeof ask.data?.answer, "string");
  console.log("PASS: POST /ask");
  console.log("\nALL CONTRACT CHECKS PASSED.");
}

main().catch((err) => { console.error("FAILED:", err.message); process.exit(1); });
