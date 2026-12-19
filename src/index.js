import {
  BOT_NAME,
  IG_ACCESS_TOKEN,
  IG_ACCOUNT_ID,
  IG_APP_ID,
  IG_APP_SECRET,
  IG_LOGIN_MODE,
  IG_USERNAME,
  IG_VERIFY_TOKEN,
  PORT,
} from "./config.js";
import { getAccount, initDb, isMongoConnected, listAccounts, saveAccount } from "./db.js";
import { ensureWebhookSubscription, getMeProfile, getWebhookSubscriptionStatus } from "./igApi.js";
import { createServer, pushWebLog } from "./web.js";

async function seedEnvAccountIfNeeded() {
  if (!IG_ACCESS_TOKEN) return;
  try {
    let accountId = IG_ACCOUNT_ID;
    let username = IG_USERNAME;
    let name = IG_USERNAME;
    if (!accountId) {
      const me = await getMeProfile(IG_ACCESS_TOKEN);
      accountId = String(me.id);
      username = me.username || username;
      name = me.name || username;
    }
    const existing = await getAccount(accountId);
    if (!existing || existing.accessToken !== IG_ACCESS_TOKEN) {
      await saveAccount({
        accountId,
        username: username || existing?.username || "",
        name: name || existing?.name || username || "",
        accessToken: IG_ACCESS_TOKEN,
        loginMode: IG_LOGIN_MODE,
      });
      pushWebLog(`[SEED] Synced Instagram account @${username || accountId} token from environment`);
    }
  } catch (err) {
    pushWebLog(`[SEED] Could not verify IG_ACCESS_TOKEN on startup: ${err?.message || err}`);
  }
}

async function main() {
  const mongoOk = await initDb();
  pushWebLog(
    mongoOk
      ? `[DB] Connected to MongoDB`
      : `[DB] Using local JSON fallback (data/state.json)`
  );

  await seedEnvAccountIfNeeded();

  const accounts = await listAccounts();
  pushWebLog(`[BOOT] ${BOT_NAME} (Official Instagram API, mode=${IG_LOGIN_MODE}) — ${accounts.length} account(s) loaded`);

  for (const acc of accounts) {
    if (!acc.accessToken) continue;
    try {
      const subRes = await ensureWebhookSubscription(acc.accountId, acc.accessToken);
      pushWebLog(`[WEBHOOK-SUB] @${acc.username || acc.accountId} subscribed_apps POST: ${JSON.stringify(subRes)}`);
      const statusRes = await getWebhookSubscriptionStatus(acc.accountId, acc.accessToken);
      pushWebLog(`[WEBHOOK-SUB] @${acc.username || acc.accountId} active subs: ${JSON.stringify(statusRes)}`);
    } catch (err) {
      pushWebLog(`[WEBHOOK-SUB] @${acc.username || acc.accountId} error: ${err?.message || err}`);
    }
  }

  if (!IG_APP_ID || !IG_APP_SECRET || !IG_VERIFY_TOKEN) {
    pushWebLog("[WARN] Set IG_APP_ID, IG_APP_SECRET, and IG_VERIFY_TOKEN in .env / Render before enabling Meta webhooks");
  }

  const server = createServer();
  server.listen(PORT, "0.0.0.0", () => {
    pushWebLog(`[WEB] Listening on port ${PORT} (mongo=${isMongoConnected() ? "on" : "local"})`);
  });
}

main().catch((err) => {
  console.error("[FATAL]", err);
  process.exit(1);
});

