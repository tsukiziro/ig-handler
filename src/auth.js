import crypto from "node:crypto";
import { ADMIN_PASS, ADMIN_USER, IG_APP_SECRET, JWT_SECRET } from "./config.js";

const TOKEN_TTL_SEC = 7 * 24 * 3600; // 7 days

function b64url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function unb64url(str) {
  const pad = str.length % 4 ? "=".repeat(4 - (str.length % 4)) : "";
  return Buffer.from(str.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
}

function getSigningSecret() {
  if (JWT_SECRET) return JWT_SECRET;
  if (ADMIN_PASS) {
    return crypto.createHash("sha256").update(`${ADMIN_PASS}:jaid-maiden-ig-jwt`).digest("hex");
  }
  if (IG_APP_SECRET) {
    return crypto.createHash("sha256").update(`${IG_APP_SECRET}:jaid-maiden-ig-oauth`).digest("hex");
  }
  return "";
}

export function isAuthConfigured() {
  return Boolean(ADMIN_PASS);
}

export function verifyAdminCredentials(username, password) {
  if (!ADMIN_PASS) return false;
  const userMatch = String(username || "").trim() === ADMIN_USER;
  if (!userMatch) return false;

  const inputPass = String(password || "");
  if (ADMIN_PASS.startsWith("sha256:")) {
    const expectedHex = ADMIN_PASS.slice(7).toLowerCase();
    const gotHex = crypto.createHash("sha256").update(inputPass).digest("hex");
    if (expectedHex.length !== gotHex.length) return false;
    return crypto.timingSafeEqual(Buffer.from(expectedHex), Buffer.from(gotHex));
  }

  const a = Buffer.from(inputPass);
  const b = Buffer.from(ADMIN_PASS);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function signJwt(payload = {}) {
  const secret = getSigningSecret();
  if (!secret) throw new Error("Auth secret unavailable");
  const now = Math.floor(Date.now() / 1000);
  const body = {
    sub: ADMIN_USER,
    role: "admin",
    service: "instagram",
    iat: now,
    exp: now + TOKEN_TTL_SEC,
    ...payload,
  };
  const headerPart = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadPart = b64url(JSON.stringify(body));
  const data = `${headerPart}.${payloadPart}`;
  const sig = b64url(crypto.createHmac("sha256", secret).update(data).digest());
  return { token: `${data}.${sig}`, expiresIn: TOKEN_TTL_SEC };
}

export function verifyJwt(token) {
  const secret = getSigningSecret();
  if (!secret || !token) return null;
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, sigPart] = parts;
  const data = `${headerPart}.${payloadPart}`;
  const expectedSig = b64url(crypto.createHmac("sha256", secret).update(data).digest());
  const a = Buffer.from(sigPart);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(unb64url(payloadPart).toString("utf8"));
    const header = JSON.parse(unb64url(headerPart).toString("utf8"));
    if (
      header.alg !== "HS256" ||
      payload.service !== "instagram" ||
      payload.role !== "admin" ||
      payload.sub !== ADMIN_USER ||
      !Number.isSafeInteger(payload.exp) ||
      payload.exp <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

// Signed short-lived CSRF state token for OAuth login
export function signOAuthState(meta = {}) {
  const secret = getSigningSecret();
  if (!secret) throw new Error("Set JWT_SECRET, ADMIN_PASS, or IG_APP_SECRET before starting OAuth");
  const body = {
    nonce: crypto.randomBytes(12).toString("hex"),
    exp: Math.floor(Date.now() / 1000) + 600, // 10 minutes
    ...meta,
  };
  const payloadPart = b64url(JSON.stringify(body));
  const sig = b64url(crypto.createHmac("sha256", secret).update(payloadPart).digest());
  return `${payloadPart}.${sig}`;
}

export function verifyOAuthState(state) {
  const secret = getSigningSecret();
  if (!secret || !state) return null;
  const parts = String(state).split(".");
  if (parts.length !== 2) return null;
  const [payloadPart, sigPart] = parts;
  const expectedSig = b64url(crypto.createHmac("sha256", secret).update(payloadPart).digest());
  const a = Buffer.from(sigPart);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(unb64url(payloadPart).toString("utf8"));
    if (!Number.isSafeInteger(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

