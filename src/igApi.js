import crypto from "node:crypto";
import {
  IG_API_BASE,
  IG_APP_ID,
  IG_APP_SECRET,
  IG_LOGIN_MODE,
  IG_OAUTH_AUTHORIZE_URL,
  IG_OAUTH_TOKEN_URL,
  IG_REDIRECT_URI,
} from "./config.js";

/**
 * Verify Meta's X-Hub-Signature-256 header using HMAC-SHA256 and your App Secret.
 * Rejects forged or tampered webhook payloads immediately.
 */
export function verifyWebhookSignature(rawBody, signatureHeader, appSecret = IG_APP_SECRET) {
  if (!appSecret || !signatureHeader || !rawBody) return false;
  const sig = String(signatureHeader).trim();
  if (!sig.startsWith("sha256=")) return false;
  const expectedHex = crypto
    .createHmac("sha256", appSecret)
    .update(rawBody)
    .digest("hex");
  const expected = Buffer.from(`sha256=${expectedHex}`, "utf8");
  const received = Buffer.from(sig, "utf8");
  if (expected.length !== received.length) return false;
  return crypto.timingSafeEqual(expected, received);
}

/**
 * Verify Meta's signed_request (used by the official Data Deletion Callback).
 */
export function verifyMetaSignedRequest(signedRequest, appSecret = IG_APP_SECRET) {
  if (!appSecret || !signedRequest) return null;
  const parts = String(signedRequest).split(".");
  if (parts.length !== 2) return null;
  const [encodedSig, encodedPayload] = parts;
  const pad = (s) => s + (s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "");
  const sig = Buffer.from(pad(encodedSig).replace(/-/g, "+").replace(/_/g, "/"), "base64");
  const expected = crypto.createHmac("sha256", appSecret).update(encodedPayload).digest();
  if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(pad(encodedPayload).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")
    );
    return payload;
  } catch {
    return null;
  }
}

export function buildOAuthUrl(state) {
  if (!IG_APP_ID || !IG_REDIRECT_URI) {
    throw new Error("IG_APP_ID and PUBLIC_BASE_URL (or IG_REDIRECT_URI) must be configured");
  }
  const scopes = IG_LOGIN_MODE === "facebook"
    ? "instagram_basic,instagram_manage_messages,pages_show_list,pages_read_engagement"
    : "instagram_business_basic,instagram_business_manage_messages";
  const params = new URLSearchParams({
    client_id: IG_APP_ID,
    redirect_uri: IG_REDIRECT_URI,
    response_type: "code",
    scope: scopes,
    state,
  });
  return `${IG_OAUTH_AUTHORIZE_URL}?${params.toString()}`;
}

export async function exchangeCodeForToken(code) {
  if (!IG_APP_ID || !IG_APP_SECRET || !IG_REDIRECT_URI) {
    throw new Error("IG_APP_ID, IG_APP_SECRET, and IG_REDIRECT_URI are required");
  }

  if (IG_LOGIN_MODE === "facebook") {
    const params = new URLSearchParams({
      client_id: IG_APP_ID,
      client_secret: IG_APP_SECRET,
      redirect_uri: IG_REDIRECT_URI,
      code,
    });
    const res = await fetch(`${IG_OAUTH_TOKEN_URL}?${params.toString()}`);
    const data = await res.json();
    if (!res.ok || !data.access_token) {
      throw new Error(data.error?.message || "Failed to exchange Facebook OAuth code");
    }
    return data;
  }

  // Instagram API with Instagram Login (POST form-urlencoded)
  const body = new URLSearchParams({
    client_id: IG_APP_ID,
    client_secret: IG_APP_SECRET,
    grant_type: "authorization_code",
    redirect_uri: IG_REDIRECT_URI,
    code,
  });
  const res = await fetch(IG_OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_message || data.error?.message || "Failed to exchange Instagram OAuth code");
  }
  return data;
}

export async function exchangeForLongLivedToken(shortLivedToken) {
  if (!IG_APP_SECRET) return { access_token: shortLivedToken, expires_in: 3600 };

  if (IG_LOGIN_MODE === "facebook") {
    const params = new URLSearchParams({
      grant_type: "fb_exchange_token",
      client_id: IG_APP_ID,
      client_secret: IG_APP_SECRET,
      fb_exchange_token: shortLivedToken,
    });
    const res = await fetch(`${IG_API_BASE}/oauth/access_token?${params.toString()}`);
    const data = await res.json();
    if (!res.ok || !data.access_token) {
      throw new Error(data.error?.message || "Failed to obtain long-lived token");
    }
    return data;
  }

  const params = new URLSearchParams({
    grant_type: "ig_exchange_token",
    client_secret: IG_APP_SECRET,
    access_token: shortLivedToken,
  });
  const res = await fetch(`https://graph.instagram.com/access_token?${params.toString()}`);
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data.error?.message || "Failed to obtain long-lived Instagram token");
  }
  return data;
}

export async function refreshLongLivedToken(token) {
  const params = new URLSearchParams({
    grant_type: "ig_refresh_token",
    access_token: token,
  });
  const res = await fetch(`https://graph.instagram.com/refresh_access_token?${params.toString()}`);
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data.error?.message || "Failed to refresh Instagram token");
  }
  return data;
}

export async function getMeProfile(accessToken) {
  const fields = "id,username,name";
  const url = `${IG_API_BASE}/me?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(accessToken)}`;
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || "Failed to fetch Instagram account profile");
  }
  return data;
}

export async function getUserProfile(igScopedId, accessToken) {
  try {
    const fields = "id,name,username";
    const url = `${IG_API_BASE}/${encodeURIComponent(igScopedId)}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(accessToken)}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function sendSenderAction(recipientId, action, accessToken, accountId = "me") {
  try {
    const url = `${IG_API_BASE}/${encodeURIComponent(accountId)}/messages`;
    await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        recipient: { id: String(recipientId) },
        sender_action: action, // "mark_seen" | "typing_on" | "typing_off"
      }),
    });
  } catch {
    // Non-fatal: typing indicator / seen receipt should never block replies
  }
}

export async function sendTextMessage(recipientId, text, accessToken, accountId = "me") {
  const cleanText = String(text || "").trim().slice(0, 1000);
  if (!cleanText) throw new Error("Cannot send empty Instagram message");
  const url = `${IG_API_BASE}/${encodeURIComponent(accountId)}/messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      recipient: { id: String(recipientId) },
      messaging_type: "RESPONSE",
      message: { text: cleanText },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error?.message || `Instagram Graph API HTTP ${res.status}`);
  }
  return data;
}

/**
 * Subscribe this Instagram account to webhook events (messages) via Graph API.
 * Logs the exact Meta response so missing permissions or stale subscriptions show immediately.
 */
export async function ensureWebhookSubscription(accountId, accessToken) {
  const url = `${IG_API_BASE}/${encodeURIComponent(accountId)}/subscribed_apps?subscribed_fields=messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error?.message || `subscribed_apps HTTP ${res.status}`);
  }
  return data;
}

export async function getWebhookSubscriptionStatus(accountId, accessToken) {
  const url = `${IG_API_BASE}/${encodeURIComponent(accountId)}/subscribed_apps`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error?.message || `GET subscribed_apps HTTP ${res.status}`);
  }
  return data;
}

