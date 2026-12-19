import crypto from "node:crypto";
import http from "node:http";
import {
  isAuthConfigured,
  signJwt,
  signOAuthState,
  verifyAdminCredentials,
  verifyJwt,
  verifyOAuthState,
} from "./auth.js";
import { isAiConfigured } from "./ai.js";
import {
  ALLOWED_LANGUAGES,
  BOT_NAME,
  CONTACT_EMAIL,
  CORS_ORIGIN,
  IG_APP_ID,
  IG_APP_SECRET,
  IG_LOGIN_MODE,
  IG_REDIRECT_URI,
  IG_VERIFY_TOKEN,
  MAX_ACCOUNTS,
  PORT,
  PUBLIC_BASE_URL,
} from "./config.js";
import {
  deleteUserData,
  getAccount,
  getLastMongoError,
  isMongoConnected,
  listAccounts,
  loadBotState,
  removeAccount,
  saveAccount,
  saveBotState,
} from "./db.js";
import { getMemorySummary, handleIncomingWebhookEvent } from "./dmGuard.js";
import {
  buildOAuthUrl,
  exchangeCodeForToken,
  exchangeForLongLivedToken,
  getMeProfile,
  refreshLongLivedToken,
  verifyMetaSignedRequest,
  verifyWebhookSignature,
} from "./igApi.js";
import { mergeBuiltinCharacters } from "./characters.js";
import { report, studioConfig } from "./studio.js";

const recentLogs = [];
const startedAt = Date.now();

export function pushWebLog(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  recentLogs.push(line);
  if (recentLogs.length > 120) recentLogs.shift();
  console.log(line);
}

function getCorsHeaders(req) {
  const origin = req.headers.origin || "";
  let allow = CORS_ORIGIN || "*";
  if (CORS_ORIGIN !== "*") {
    const allowedList = CORS_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean);
    allow = allowedList.includes(origin) ? origin : allowedList[0] || "";
  }
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
  };
}

function sendJson(req, res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...getCorsHeaders(req),
  });
  res.end(body);
}

function sendHtml(res, statusCode, html) {
  res.writeHead(statusCode, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}

function readRawBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody(req) {
  const raw = await readRawBody(req);
  if (!raw.length) return {};
  return JSON.parse(raw.toString("utf8"));
}

function requireAuth(req, res) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const payload = verifyJwt(token);
  if (!payload) {
    sendJson(req, res, 401, { ok: false, error: "Unauthorized" });
    return null;
  }
  return payload;
}

function legalPageHtml(title, bodyHtml) {
  const emailLine = CONTACT_EMAIL ? `<p>Contact: <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a></p>` : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${title} — ${BOT_NAME}</title>
  <style>
    body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.6;color:#111;background:#fafafa}
    main{background:#fff;padding:28px 32px;border-radius:14px;box-shadow:0 2px 12px rgba(0,0,0,.06)}
    h1{margin-top:0}
    code{background:#f2f2f2;padding:2px 6px;border-radius:4px}
  </style>
</head>
<body>
  <main>
    <h1>${title}</h1>
    ${bodyHtml}
    ${emailLine}
  </main>
</body>
</html>`;
}

async function handleApi(req, res, reqUrl) {
  const pathname = reqUrl.pathname;

  if (req.method === "OPTIONS") {
    res.writeHead(204, getCorsHeaders(req));
    res.end();
    return;
  }

  // Admin Login
  if (pathname === "/api/auth/login" && req.method === "POST") {
    if (!isAuthConfigured()) {
      return sendJson(req, res, 503, { ok: false, error: "ADMIN_PASS is not configured on this server" });
    }
    const body = await readJsonBody(req).catch(() => ({}));
    if (!verifyAdminCredentials(body.username, body.password)) {
      return sendJson(req, res, 401, { ok: false, error: "Invalid credentials" });
    }
    const { token, expiresIn } = signJwt();
    return sendJson(req, res, 200, { ok: true, service: "instagram", token, expiresIn });
  }

  // Verify Token
  if (pathname === "/api/auth/verify" && req.method === "GET") {
    if (!requireAuth(req, res)) return;
    return sendJson(req, res, 200, { ok: true, service: "instagram" });
  }

  // All remaining /api/* endpoints require JWT
  if (!requireAuth(req, res)) return;

  if (pathname === "/api/status" && req.method === "GET") {
    const accounts = await listAccounts();
    return sendJson(req, res, 200, {
      ok: true,
      service: "instagram",
      botName: BOT_NAME,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      loginMode: IG_LOGIN_MODE,
      aiConfigured: isAiConfigured(),
      metaConfigured: Boolean(IG_APP_ID && IG_APP_SECRET && IG_VERIFY_TOKEN),
      mongoConnected: isMongoConnected(),
      lastMongoError: getLastMongoError(),
      maxAccounts: MAX_ACCOUNTS,
      oauthStartUrl: PUBLIC_BASE_URL ? `${PUBLIC_BASE_URL}/auth/instagram/start` : "/auth/instagram/start",
      webhookUrl: PUBLIC_BASE_URL ? `${PUBLIC_BASE_URL}/webhook` : "/webhook",
      accounts: accounts.map((a) => ({
        accountId: a.accountId,
        username: a.username,
        name: a.name,
        loginMode: a.loginMode,
        status: a.accessToken ? "connected" : "disconnected",
        tokenExpiresAt: a.tokenExpiresAt,
        connectedAt: a.connectedAt,
        updatedAt: a.updatedAt,
      })),
    });
  }

  if (pathname === "/api/logs" && req.method === "GET") {
    return sendJson(req, res, 200, { ok: true, logs: recentLogs });
  }

  // Account-scoped routes: /api/accounts/:id/...
  const accMatch = pathname.match(/^\/api\/accounts\/([^/]+)(\/.*)?$/);
  if (accMatch) {
    const accountId = decodeURIComponent(accMatch[1]);
    const sub = accMatch[2] || "";

    if (sub === "/state" && req.method === "GET") {
      const state = await loadBotState(accountId);
      const account = await getAccount(accountId);
      return sendJson(req, res, 200, {
        ok: true,
        account: account
          ? {
              accountId: account.accountId,
              username: account.username,
              name: account.name,
              tokenExpiresAt: account.tokenExpiresAt,
              status: account.accessToken ? "connected" : "disconnected",
            }
          : null,
        state,
        activity: getMemorySummary(accountId),
        studioReport: report(accountId),
      });
    }

    if (sub === "/state" && (req.method === "PATCH" || req.method === "PUT")) {
      const patch = await readJsonBody(req).catch(() => ({}));
      const state = await loadBotState(accountId);
      const allowedKeys = [
        "pausedAll",
        "warnEnabled",
        "warnMessage",
        "warnImageUrl",
        "messageLimit",
        "afkReason",
        "customPersona",
        "activeCharacterId",
      ];
      for (const k of allowedKeys) {
        if (k in patch) state[k] = patch[k];
      }
      if ("language" in patch) {
        const mapped = ALLOWED_LANGUAGES[String(patch.language || "").toLowerCase()];
        if (mapped) state.language = mapped;
      }
      if ("studio" in patch) {
        state.studio = studioConfig(patch.studio);
      }
      const saved = await saveBotState(accountId, state);
      return sendJson(req, res, 200, { ok: true, state: saved, studioReport: report(accountId) });
    }

    if (sub === "/contacts" && req.method === "POST") {
      const body = await readJsonBody(req).catch(() => ({}));
      const action = String(body.action || "").trim();
      const userId = String(body.userId || "").trim();
      if (!userId) return sendJson(req, res, 400, { ok: false, error: "userId required" });

      const state = await loadBotState(accountId);
      const addUnique = (arr) => (arr.includes(userId) ? arr : [...arr, userId]);
      const removeItem = (arr) => arr.filter((x) => x !== userId);

      switch (action) {
        case "pause": state.pausedChats = addUnique(state.pausedChats); break;
        case "unpause": state.pausedChats = removeItem(state.pausedChats); break;
        case "whitelist": state.whitelist = addUnique(state.whitelist); break;
        case "unwhitelist": state.whitelist = removeItem(state.whitelist); break;
        case "mute": state.mutedUsers = addUnique(state.mutedUsers); break;
        case "unmute": state.mutedUsers = removeItem(state.mutedUsers); break;
        case "fav": state.favourites = addUnique(state.favourites); break;
        case "unfav": state.favourites = removeItem(state.favourites); break;
        case "mode":
          if (body.value) state.userModes[userId] = String(body.value);
          else delete state.userModes[userId];
          break;
        case "lang": {
          const lang = ALLOWED_LANGUAGES[String(body.value || "").toLowerCase()];
          if (lang) state.userLanguages[userId] = lang;
          else delete state.userLanguages[userId];
          break;
        }
        case "persona":
          if (body.value) state.userPersonas[userId] = String(body.value).slice(0, 600);
          else delete state.userPersonas[userId];
          break;
        default:
          return sendJson(req, res, 400, { ok: false, error: `Unknown action: ${action}` });
      }
      const saved = await saveBotState(accountId, state);
      return sendJson(req, res, 200, { ok: true, state: saved });
    }

    if (sub === "/characters" && req.method === "POST") {
      const body = await readJsonBody(req).catch(() => ({}));
      const id = String(body.id || `custom_${Date.now()}`).trim();
      const name = String(body.name || "").trim();
      if (!name) return sendJson(req, res, 400, { ok: false, error: "Character name required" });
      const state = await loadBotState(accountId);
      const list = mergeBuiltinCharacters(state.characters);
      const idx = list.findIndex((c) => c.id === id);
      const entry = {
        id,
        name: name.slice(0, 60),
        title: String(body.title || "Custom Character").slice(0, 80),
        tagline: String(body.tagline || "").slice(0, 140),
        personality: String(body.personality || "").slice(0, 1500),
        warnMessage: String(body.warnMessage || "").slice(0, 400),
        warnImageUrl: String(body.warnImageUrl || "").slice(0, 400),
        isBuiltin: idx >= 0 ? Boolean(list[idx].isBuiltin) : false,
        userEdited: true,
      };
      if (idx >= 0) list[idx] = entry;
      else list.push(entry);
      state.characters = list;
      const saved = await saveBotState(accountId, state);
      return sendJson(req, res, 200, { ok: true, state: saved });
    }

    if (sub === "/characters/activate" && req.method === "POST") {
      const body = await readJsonBody(req).catch(() => ({}));
      const id = String(body.id || "").trim();
      const state = await loadBotState(accountId);
      const found = mergeBuiltinCharacters(state.characters).find((c) => c.id === id);
      if (!found) return sendJson(req, res, 404, { ok: false, error: "Character not found" });
      state.activeCharacterId = id;
      state.customPersona = found.personality || "";
      if (found.warnMessage) state.warnMessage = found.warnMessage;
      const saved = await saveBotState(accountId, state);
      return sendJson(req, res, 200, { ok: true, state: saved });
    }

    if (sub === "/characters" && req.method === "DELETE") {
      const id = reqUrl.searchParams.get("id") || "";
      const state = await loadBotState(accountId);
      state.characters = state.characters.filter((c) => c.isBuiltin || c.id !== id);
      if (state.activeCharacterId === id) state.activeCharacterId = "yuna";
      const saved = await saveBotState(accountId, state);
      return sendJson(req, res, 200, { ok: true, state: saved });
    }

    if (sub === "/notes" && req.method === "POST") {
      const body = await readJsonBody(req).catch(() => ({}));
      const text = String(body.text || "").trim();
      if (!text) return sendJson(req, res, 400, { ok: false, error: "Note text required" });
      const state = await loadBotState(accountId);
      state.notes.push({ id: `note_${Date.now()}`, text: text.slice(0, 500), createdAt: new Date().toISOString() });
      const saved = await saveBotState(accountId, state);
      return sendJson(req, res, 200, { ok: true, state: saved });
    }

    if (sub === "/notes" && req.method === "DELETE") {
      const id = reqUrl.searchParams.get("id") || "";
      const state = await loadBotState(accountId);
      state.notes = state.notes.filter((n) => n.id !== id);
      const saved = await saveBotState(accountId, state);
      return sendJson(req, res, 200, { ok: true, state: saved });
    }

    if (sub === "/tasks" && req.method === "POST") {
      const body = await readJsonBody(req).catch(() => ({}));
      const text = String(body.text || "").trim();
      if (!text) return sendJson(req, res, 400, { ok: false, error: "Task text required" });
      const state = await loadBotState(accountId);
      state.tasks.push({ id: `task_${Date.now()}`, text: text.slice(0, 300), done: false, createdAt: new Date().toISOString() });
      const saved = await saveBotState(accountId, state);
      return sendJson(req, res, 200, { ok: true, state: saved });
    }

    if (sub === "/tasks/done" && req.method === "POST") {
      const body = await readJsonBody(req).catch(() => ({}));
      const id = String(body.id || "").trim();
      const state = await loadBotState(accountId);
      state.tasks = state.tasks.map((t) => (t.id === id ? { ...t, done: true, doneAt: new Date().toISOString() } : t));
      const saved = await saveBotState(accountId, state);
      return sendJson(req, res, 200, { ok: true, state: saved });
    }

    if (sub === "/refresh-token" && req.method === "POST") {
      const account = await getAccount(accountId);
      if (!account?.accessToken) return sendJson(req, res, 404, { ok: false, error: "Account not found" });
      const refreshed = await refreshLongLivedToken(account.accessToken);
      const expiresAt = refreshed.expires_in
        ? new Date(Date.now() + Number(refreshed.expires_in) * 1000).toISOString()
        : null;
      await saveAccount({ ...account, accessToken: refreshed.access_token, tokenExpiresAt: expiresAt });
      pushWebLog(`[IG] Refreshed long-lived token for @${account.username || accountId}`);
      return sendJson(req, res, 200, { ok: true, tokenExpiresAt: expiresAt });
    }

    if (sub === "/logout" && req.method === "POST") {
      await removeAccount(accountId);
      pushWebLog(`[IG] Disconnected account ${accountId}`);
      return sendJson(req, res, 200, { ok: true });
    }
  }

  return sendJson(req, res, 404, { ok: false, error: "API route not found" });
}

export function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || "/", `http://${req.headers.host || `localhost:${PORT}`}`);
      const pathname = reqUrl.pathname;

      // Health check (for Render / UptimeRobot)
      if (pathname === "/health" && req.method === "GET") {
        return sendJson(req, res, 200, {
          ok: true,
          service: "instagram",
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
          metaReady: Boolean(IG_APP_ID && IG_APP_SECRET && IG_VERIFY_TOKEN),
          aiReady: isAiConfigured(),
        });
      }

      // Meta Webhook verification (GET /webhook)
      if (pathname === "/webhook" && req.method === "GET") {
        const mode = reqUrl.searchParams.get("hub.mode");
        const token = reqUrl.searchParams.get("hub.verify_token");
        const challenge = reqUrl.searchParams.get("hub.challenge");
        if (mode === "subscribe" && IG_VERIFY_TOKEN && token === IG_VERIFY_TOKEN) {
          pushWebLog("[WEBHOOK] Meta webhook verified successfully");
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end(challenge || "");
          return;
        }
        res.writeHead(403, { "Content-Type": "text/plain" });
        res.end("Forbidden");
        return;
      }

      // Meta Webhook receiver (POST /webhook)
      if (pathname === "/webhook" && req.method === "POST") {
        const rawBody = await readRawBody(req);
        const signature = req.headers["x-hub-signature-256"] || "";
        if (!IG_APP_SECRET || !verifyWebhookSignature(rawBody, signature)) {
          pushWebLog("[WEBHOOK] Rejected request with invalid X-Hub-Signature-256");
          res.writeHead(403, { "Content-Type": "text/plain" });
          res.end("Invalid signature");
          return;
        }

        let payload = {};
        try {
          payload = JSON.parse(rawBody.toString("utf8"));
        } catch {
          res.writeHead(400, { "Content-Type": "text/plain" });
          res.end("Bad JSON");
          return;
        }

        // Acknowledge immediately per Meta Webhook requirements
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("EVENT_RECEIVED");

        const entries = Array.isArray(payload.entry) ? payload.entry : [];
        pushWebLog(`[WEBHOOK] Verified event object=${payload.object || "unknown"} entries=${entries.length}`);

        if ((payload.object === "instagram" || payload.object === "page") && entries.length > 0) {
          for (const entry of entries) {
            const messagingEvents = Array.isArray(entry.messaging) ? [...entry.messaging] : [];

            // Support Meta's newer Instagram webhook format (entry.changes[] with field === "messages")
            if (Array.isArray(entry.changes)) {
              for (const change of entry.changes) {
                if (change?.field === "messages" && change?.value) {
                  messagingEvents.push(change.value);
                } else {
                  pushWebLog(`[WEBHOOK] Non-message change field=${change?.field || "unknown"}`);
                }
              }
            }

            if (messagingEvents.length === 0) {
              pushWebLog(`[WEBHOOK] Entry id=${entry?.id || "?"} had no messaging events (changes=${Array.isArray(entry.changes) ? entry.changes.length : 0})`);
            }

            for (const ev of messagingEvents) {
              pushWebLog(`[WEBHOOK] DM event recipient=${ev?.recipient?.id || "?"} sender=${ev?.sender?.id || "?"} echo=${Boolean(ev?.message?.is_echo)} hasText=${Boolean(ev?.message?.text)}`);
              handleIncomingWebhookEvent(ev, pushWebLog)
                .then((result) => {
                  if (result?.ignored) pushWebLog(`[IG] Ignored DM reason=${result.ignored}`);
                })
                .catch((err) => {
                  pushWebLog(`[IG] Error handling DM event: ${err?.message || err}`);
                });
            }
          }
        }
        return;
      }

      // Official Meta OAuth start
      if (pathname === "/auth/instagram/start" && req.method === "GET") {
        try {
          const state = signOAuthState();
          const url = buildOAuthUrl(state);
          res.writeHead(302, { Location: url });
          res.end();
        } catch (err) {
          sendHtml(
            res,
            500,
            legalPageHtml("OAuth Setup Required", `<p>${err.message}</p><p>Check <code>IG_APP_ID</code>, <code>IG_APP_SECRET</code>, and <code>PUBLIC_BASE_URL</code>.</p>`)
          );
        }
        return;
      }

      // Official Meta OAuth callback
      if (pathname === "/auth/instagram/callback" && req.method === "GET") {
        const error = reqUrl.searchParams.get("error_description") || reqUrl.searchParams.get("error");
        if (error) {
          return sendHtml(res, 400, legalPageHtml("Instagram Login Cancelled", `<p>${error}</p>`));
        }
        const code = reqUrl.searchParams.get("code");
        const state = reqUrl.searchParams.get("state");
        if (!code || !verifyOAuthState(state)) {
          return sendHtml(res, 400, legalPageHtml("Invalid OAuth State", `<p>State validation failed or expired. Please try connecting again.</p>`));
        }

        const existing = await listAccounts();
        const shortTok = await exchangeCodeForToken(code);
        const longTok = await exchangeForLongLivedToken(shortTok.access_token);
        const profile = await getMeProfile(longTok.access_token);
        const alreadyExists = existing.some((a) => a.accountId === String(profile.id));
        if (!alreadyExists && existing.length >= MAX_ACCOUNTS) {
          return sendHtml(res, 403, legalPageHtml("Account Limit Reached", `<p>Maximum ${MAX_ACCOUNTS} Instagram accounts are allowed on this server.</p>`));
        }

        const expiresAt = longTok.expires_in
          ? new Date(Date.now() + Number(longTok.expires_in) * 1000).toISOString()
          : null;
        await saveAccount({
          accountId: String(profile.id),
          username: profile.username || "",
          name: profile.name || profile.username || "",
          accessToken: longTok.access_token,
          tokenExpiresAt: expiresAt,
          loginMode: IG_LOGIN_MODE,
        });
        pushWebLog(`[OAUTH] Connected Instagram account @${profile.username || profile.id}`);
        return sendHtml(
          res,
          200,
          legalPageHtml(
            "Instagram Connected!",
            `<p>Successfully connected <strong>@${profile.username || profile.id}</strong> via official Meta API.</p>
             <p>Account ID: <code>${profile.id}</code></p>
             <p>Token expires: <code>${expiresAt || "managed by Meta"}</code></p>
             <p>You can now close this window and manage your bot from Maiden Shelter.</p>`
          )
        );
      }

      // Meta Data Deletion Callback (POST /api/meta/data-deletion)
      if (pathname === "/api/meta/data-deletion" && req.method === "POST") {
        const raw = (await readRawBody(req)).toString("utf8");
        const params = new URLSearchParams(raw);
        const signedRequest = params.get("signed_request") || "";
        const data = verifyMetaSignedRequest(signedRequest);
        if (!data?.user_id) {
          return sendJson(req, res, 400, { error: "Invalid signed_request" });
        }
        await deleteUserData(data.user_id);
        const code = crypto.randomBytes(6).toString("hex");
        pushWebLog(`[META] Processed data deletion request for user ${data.user_id} (code=${code})`);
        return sendJson(req, res, 200, {
          url: `${PUBLIC_BASE_URL || ""}/data-deletion?code=${code}`,
          confirmation_code: code,
        });
      }

      // Legal pages required for Meta App Basic Settings & Submission
      if (pathname === "/privacy" && req.method === "GET") {
        return sendHtml(
          res,
          200,
          legalPageHtml(
            "Privacy Policy",
            `<p><strong>${BOT_NAME}</strong> uses the official Meta Instagram Messaging API solely to reply to incoming direct messages on Instagram Professional accounts that the account owner explicitly connects via OAuth.</p>
             <ul>
               <li><strong>No chat logs stored:</strong> Incoming and outgoing DM message contents are held only temporarily in bounded server RAM to maintain conversation context and are not stored in any database.</li>
               <li><strong>Configuration only:</strong> We store account configuration (preferences, pause/mute lists, character persona) and encrypted access tokens required to respond to messages within Meta's 24-hour messaging window.</li>
               <li><strong>No selling or sharing:</strong> Data is never sold or shared with advertisers or third-party brokers.</li>
               <li><strong>Data deletion:</strong> You can revoke access anytime from Instagram Settings → Apps & Websites or request deletion on the <a href="/data-deletion">Data Deletion page</a>.</li>
             </ul>`
          )
        );
      }

      if (pathname === "/terms" && req.method === "GET") {
        return sendHtml(
          res,
          200,
          legalPageHtml(
            "Terms of Service",
            `<p>By connecting an Instagram Professional account to <strong>${BOT_NAME}</strong>, you agree to use it in full compliance with Meta Platform Terms, Instagram Community Guidelines, and the 24-hour messaging policy.</p>
             <p>This service only responds to user-initiated direct messages and does not perform unsolicited messaging, mass following, scraping, or automated spam.</p>`
          )
        );
      }

      if (pathname === "/data-deletion" && req.method === "GET") {
        const code = reqUrl.searchParams.get("code");
        const statusLine = code ? `<p>Deletion confirmation code: <code>${code}</code></p>` : "";
        return sendHtml(
          res,
          200,
          legalPageHtml(
            "User Data Deletion",
            `${statusLine}
             <p>To remove your data from <strong>${BOT_NAME}</strong>:</p>
             <ol>
               <li>Open Instagram → <strong>Settings & Activity</strong> → <strong>Website Permissions</strong> → <strong>Apps and Websites</strong> and remove <strong>${BOT_NAME}</strong>.</li>
               <li>Alternatively, email the contact below with your Instagram handle and we will permanently delete your configuration and disconnect your account within 48 hours.</li>
             </ol>
             <p>Reminder: DM chat contents are never stored in our database.</p>`
          )
        );
      }

      // Admin REST API
      if (pathname.startsWith("/api/")) {
        return await handleApi(req, res, reqUrl);
      }

      // Root status page
      if (pathname === "/" && req.method === "GET") {
        return sendHtml(
          res,
          200,
          legalPageHtml(
            `${BOT_NAME} — Official Instagram API Handler`,
            `<p>Status: <strong>Running</strong> (official Meta Graph API, ban-safe mode).</p>
             <ul>
               <li><a href="/health">Health JSON</a></li>
               <li><a href="/auth/instagram/start">Connect Instagram Account (OAuth)</a></li>
               <li><a href="/privacy">Privacy Policy</a></li>
               <li><a href="/terms">Terms of Service</a></li>
               <li><a href="/data-deletion">Data Deletion Instructions</a></li>
             </ul>
             <p>Webhook callback URL: <code>${PUBLIC_BASE_URL ? `${PUBLIC_BASE_URL}/webhook` : "/webhook"}</code></p>
             <p>OAuth redirect URI: <code>${IG_REDIRECT_URI || "/auth/instagram/callback"}</code></p>`
          )
        );
      }

      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
    } catch (err) {
      pushWebLog(`[SERVER] Unhandled error: ${err?.message || err}`);
      if (!res.headersSent) {
        sendJson(req, res, 500, { ok: false, error: err?.message || "Internal server error" });
      }
    }
  });
}

