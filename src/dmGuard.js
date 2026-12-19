import {
  COOLDOWN_MS,
  DEFAULT_OWNER_NAME,
  GLOBAL_MAX_PER_MIN,
  MAX_CACHED_CHATS,
  MAX_HISTORY,
  MAX_SEEN_MIDS,
  MAX_USER_WINDOW_MS,
  READ_DELAY_RANGE_MS,
  WARN_TEMPLATES_BY_LANG,
} from "./config.js";
import { generateDmReply } from "./ai.js";
import { getActiveCharacter } from "./characters.js";
import { getAccount, loadBotState, saveBotState } from "./db.js";
import { getUserProfile, sendSenderAction, sendTextMessage } from "./igApi.js";
import { onDuty } from "./studio.js";

// In-memory LRU caches (config-only DB: zero chat messages stored in MongoDB!)
const seenMids = new Map(); // mid -> timestamp
const chatMemory = new Map(); // `${accountId}:${senderId}` -> { history, warned, replies, rudeCount, lastReplyAt, lastUserAt, senderName }
const globalSendTimestamps = new Map(); // accountId -> number[]

const NSFW_REGEX = /\b(nude|nudes|sex|porn|send pics|dick|boobs|pussy|horny|fuck me|sexting)\b/i;
const RUDE_REGEX = /\b(chutiya|madarchod|bhenchod|bsdk|randi|harami|idiot|stupid|stfu|fuck off|asshole)\b/i;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomBetween(min, max) {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return Math.floor(lo + Math.random() * (hi - lo + 1));
}

export function isDuplicateMid(mid) {
  if (!mid) return false;
  if (seenMids.has(mid)) return true;
  seenMids.set(mid, Date.now());
  if (seenMids.size > MAX_SEEN_MIDS) {
    const firstKey = seenMids.keys().next().value;
    if (firstKey) seenMids.delete(firstKey);
  }
  return false;
}

export function isWithinMessagingWindow(lastUserAt, now = Date.now()) {
  if (!lastUserAt) return false;
  return now - lastUserAt <= MAX_USER_WINDOW_MS;
}

function canSendGlobal(accountId, now = Date.now()) {
  const list = globalSendTimestamps.get(accountId) || [];
  const fresh = list.filter((t) => now - t < 60000);
  globalSendTimestamps.set(accountId, fresh);
  return fresh.length < GLOBAL_MAX_PER_MIN;
}

function recordGlobalSend(accountId, now = Date.now()) {
  const list = globalSendTimestamps.get(accountId) || [];
  list.push(now);
  globalSendTimestamps.set(accountId, list);
}

function getChatEntry(accountId, senderId) {
  const key = `${accountId}:${senderId}`;
  if (!chatMemory.has(key)) {
    chatMemory.set(key, {
      history: [],
      warned: false,
      replies: 0,
      rudeCount: 0,
      lastReplyAt: 0,
      lastUserAt: 0,
      senderName: "",
    });
    if (chatMemory.size > MAX_CACHED_CHATS) {
      const oldestKey = chatMemory.keys().next().value;
      if (oldestKey) chatMemory.delete(oldestKey);
    }
  } else {
    // Refresh LRU order
    const existing = chatMemory.get(key);
    chatMemory.delete(key);
    chatMemory.set(key, existing);
  }
  return chatMemory.get(key);
}

function buildWarnText(state, ownerName) {
  const { character, botName } = getActiveCharacter(state);
  const langKey = state.language || "auto";
  const template =
    state.warnMessage ||
    character?.warnMessage ||
    WARN_TEMPLATES_BY_LANG[langKey] ||
    WARN_TEMPLATES_BY_LANG.english;
  return String(template)
    .replaceAll("{owner}", ownerName)
    .replaceAll("{botName}", botName);
}

export async function handleIncomingWebhookEvent(event, log = () => {}) {
  const accountId = String(event?.recipient?.id || "");
  const senderId = String(event?.sender?.id || "");
  const message = event?.message;

  if (!accountId || !senderId || !message) return { ignored: "missing_fields" };
  // Ban-safe: never reply to echoes or self messages
  if (message.is_echo || senderId === accountId) return { ignored: "echo_or_self" };
  // Ban-safe: deduplicate Meta webhook retries
  if (isDuplicateMid(message.mid)) return { ignored: "duplicate_mid" };

  const now = Date.now();
  const chat = getChatEntry(accountId, senderId);
  chat.lastUserAt = Number(event.timestamp) || now;

  // Normalize text or attachment descriptions
  let userText = String(message.text || "").trim();
  if (!userText && Array.isArray(message.attachments) && message.attachments.length > 0) {
    const types = message.attachments.map((a) => a?.type || "media").join(", ");
    userText = `[sent attachment: ${types}]`;
  }
  if (!userText) return { ignored: "empty_message" };

  const account = await getAccount(accountId);
  if (!account || !account.accessToken) {
    log(`[IG] No connected token for account ${accountId} — skipping DM`);
    return { ignored: "account_not_connected" };
  }

  const state = await loadBotState(accountId);
  const ownerName = account.name || account.username || DEFAULT_OWNER_NAME;

  if (state.pausedAll) return { ignored: "paused_all" };
  if (state.pausedChats.includes(senderId)) return { ignored: "paused_chat" };
  if (state.mutedUsers.includes(senderId)) return { ignored: "muted_user" };
  if (!onDuty(state, now)) return { ignored: "outside_schedule" };

  // Strict 24-hour Meta messaging window enforcement
  if (!isWithinMessagingWindow(chat.lastUserAt, now)) {
    log(`[IG] Outside 24h window for ${senderId} — blocked send`);
    return { ignored: "outside_24h_window" };
  }

  // Per-chat cooldown and global per-minute rate cap
  if (now - chat.lastReplyAt < COOLDOWN_MS) {
    return { ignored: "chat_cooldown" };
  }
  if (!canSendGlobal(accountId, now)) {
    log(`[IG] Global rate limit (${GLOBAL_MAX_PER_MIN}/min) reached for ${accountId}`);
    return { ignored: "global_rate_limit" };
  }

  const isWhitelisted = state.whitelist.includes(senderId);
  const isFav = state.favourites.includes(senderId);

  // NSFW guard: mute locally (zero risky API actions!) and notify owner via notes
  if (!isWhitelisted && !isFav && NSFW_REGEX.test(userText)) {
    if (!state.mutedUsers.includes(senderId)) state.mutedUsers.push(senderId);
    state.notes.push({
      id: `note_${Date.now()}`,
      text: `🚨 Auto-muted sender ${senderId} for NSFW DM`,
      createdAt: new Date().toISOString(),
    });
    await saveBotState(accountId, state);
    log(`[IG] Auto-muted ${senderId} (NSFW detected)`);
    return { ignored: "muted_nsfw" };
  }

  // Fetch display name once (best-effort)
  if (!chat.senderName) {
    const profile = await getUserProfile(senderId, account.accessToken);
    if (profile?.name || profile?.username) {
      chat.senderName = profile.username ? `@${profile.username}` : profile.name;
    }
  }

  // Human-like anti-spam read delay + seen indicator
  await sendSenderAction(senderId, "mark_seen", account.accessToken, accountId);
  await sleep(randomBetween(READ_DELAY_RANGE_MS[0], READ_DELAY_RANGE_MS[1]));

  // First-time away warning
  if (!chat.warned && state.warnEnabled && !isFav && !isWhitelisted) {
    chat.warned = true;
    chat.lastReplyAt = Date.now();
    const warnText = buildWarnText(state, ownerName);
    await sendSenderAction(senderId, "typing_on", account.accessToken, accountId);
    await sleep(randomBetween(800, 1600));
    await sendTextMessage(senderId, warnText, account.accessToken, accountId);
    recordGlobalSend(accountId);
    chat.history.push({ role: "user", content: userText });
    chat.history.push({ role: "assistant", content: warnText });
    if (chat.history.length > MAX_HISTORY) chat.history = chat.history.slice(-MAX_HISTORY);
    log(`[IG] Sent away warning to ${chat.senderName || senderId}`);
    return { sent: "warning" };
  }

  // Reply limit guard (stops replying & mutes after limit to prevent loops/spam)
  if (!isWhitelisted && !isFav && chat.replies >= state.messageLimit) {
    if (!state.mutedUsers.includes(senderId)) {
      state.mutedUsers.push(senderId);
      state.notes.push({
        id: `note_${Date.now()}`,
        text: `⏸️ Auto-muted sender ${chat.senderName || senderId} after ${state.messageLimit} replies`,
        createdAt: new Date().toISOString(),
      });
      await saveBotState(accountId, state);
    }
    return { ignored: "reply_limit_reached" };
  }

  // Generate AI reply
  const aiResult = await generateDmReply({
    accountId,
    state,
    ownerName,
    senderId,
    senderName: chat.senderName,
    history: chat.history,
    userText,
    isFav,
  });

  if (aiResult.budgetBlocked || !aiResult.text) {
    return { ignored: "ai_budget_reached" };
  }

  // Rude counter (auto-mutes safely after 3 rude messages)
  if (!isWhitelisted && !isFav && (aiResult.rude || RUDE_REGEX.test(userText))) {
    chat.rudeCount += 1;
    if (chat.rudeCount >= 3) {
      if (!state.mutedUsers.includes(senderId)) state.mutedUsers.push(senderId);
      state.notes.push({
        id: `note_${Date.now()}`,
        text: `⚠️ Auto-muted rude sender ${chat.senderName || senderId} (3 strikes)`,
        createdAt: new Date().toISOString(),
      });
      await saveBotState(accountId, state);
    }
  }

  await sendSenderAction(senderId, "typing_on", account.accessToken, accountId);
  await sleep(randomBetween(700, 1400));
  await sendTextMessage(senderId, aiResult.text, account.accessToken, accountId);
  recordGlobalSend(accountId);

  chat.lastReplyAt = Date.now();
  chat.replies += 1;
  chat.history.push({ role: "user", content: userText });
  chat.history.push({ role: "assistant", content: aiResult.text });
  if (chat.history.length > MAX_HISTORY) chat.history = chat.history.slice(-MAX_HISTORY);

  log(`[IG] Replied to ${chat.senderName || senderId} (${chat.replies}/${state.messageLimit})`);
  return { sent: "ai_reply", text: aiResult.text };
}

export function getMemorySummary(accountId) {
  const prefix = `${accountId}:`;
  const active = [];
  for (const [key, entry] of chatMemory.entries()) {
    if (!key.startsWith(prefix)) continue;
    active.push({
      senderId: key.slice(prefix.length),
      senderName: entry.senderName || "",
      replies: entry.replies,
      rudeCount: entry.rudeCount,
      lastUserAt: entry.lastUserAt,
      in24hWindow: isWithinMessagingWindow(entry.lastUserAt),
    });
  }
  return active;
}

