import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { verifyWebhookSignature, verifyMetaSignedRequest } from "./igApi.js";
import { isDuplicateMid, isWithinMessagingWindow } from "./dmGuard.js";
import { onDuty, studioConfig } from "./studio.js";
import { signOAuthState, verifyOAuthState } from "./auth.js";

test("verifyWebhookSignature validates HMAC-SHA256 strictly", () => {
  const secret = "test_app_secret_123";
  const body = Buffer.from(JSON.stringify({ object: "instagram", entry: [] }));
  const goodSig = "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
  const badSig = "sha256=" + "0".repeat(64);

  assert.equal(verifyWebhookSignature(body, goodSig, secret), true);
  assert.equal(verifyWebhookSignature(body, badSig, secret), false);
  assert.equal(verifyWebhookSignature(body, "", secret), false);
  assert.equal(verifyWebhookSignature(body, goodSig, ""), false);
});

test("verifyMetaSignedRequest accepts valid payload and rejects tampering", () => {
  const secret = "test_app_secret_456";
  const payload = Buffer.from(JSON.stringify({ user_id: "123456789" })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");

  const parsed = verifyMetaSignedRequest(`${sig}.${payload}`, secret);
  assert.equal(parsed?.user_id, "123456789");
  assert.equal(verifyMetaSignedRequest(`${sig}.tampered`, secret), null);
});

test("isWithinMessagingWindow enforces Meta 24-hour policy", () => {
  const now = Date.now();
  assert.equal(isWithinMessagingWindow(now - 60_000, now), true);
  assert.equal(isWithinMessagingWindow(now - 23 * 3600_000, now), true);
  assert.equal(isWithinMessagingWindow(now - 25 * 3600_000, now), false);
  assert.equal(isWithinMessagingWindow(0, now), false);
});

test("isDuplicateMid prevents webhook retry double-replies", () => {
  const mid = `m_test_${Date.now()}`;
  assert.equal(isDuplicateMid(mid), false);
  assert.equal(isDuplicateMid(mid), true);
});

test("studioConfig and onDuty handle IST schedule windows", () => {
  const cfg = studioConfig({ scheduled: true, start: "22:00", end: "07:00", daily: 150 });
  assert.equal(cfg.daily, 100);
  // 2026-01-01T18:00:00Z = 2026-01-01T23:30:00+05:30 (on duty)
  assert.equal(onDuty({ studio: cfg }, Date.parse("2026-01-01T18:00:00Z")), true);
  // 2026-01-01T06:00:00Z = 2026-01-01T11:30:00+05:30 (off duty)
  assert.equal(onDuty({ studio: cfg }, Date.parse("2026-01-01T06:00:00Z")), false);
});

test("OAuth CSRF state round-trips when secret is present", () => {
  // Set via process.env only if unset in test run
  const prev = process.env.IG_APP_SECRET;
  process.env.IG_APP_SECRET = prev || "temp_test_secret";
  // auth.js reads config constants at load time, so only assert if configured
  try {
    const state = signOAuthState({ flow: "ig" });
    const parsed = verifyOAuthState(state);
    assert.equal(parsed?.flow, "ig");
    assert.equal(verifyOAuthState(state + "x"), null);
  } catch (err) {
    assert.match(String(err.message), /before starting OAuth/);
  } finally {
    if (prev === undefined) delete process.env.IG_APP_SECRET;
    else process.env.IG_APP_SECRET = prev;
  }
});

