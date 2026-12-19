import dotenv from "dotenv";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const BASE_DIR = path.resolve(__dirname, "..");

dotenv.config({ path: path.join(BASE_DIR, ".env") });

export const DATA_DIR = path.join(BASE_DIR, "data");
export const DOWNLOADS_DIR = path.join(BASE_DIR, "downloads");

for (const dir of [DATA_DIR, DOWNLOADS_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

// Official Meta / Instagram API Credentials
export const IG_APP_ID = (process.env.IG_APP_ID || "").trim();
export const IG_APP_SECRET = (process.env.IG_APP_SECRET || "").trim();
export const IG_VERIFY_TOKEN = (process.env.IG_VERIFY_TOKEN || "").trim();
export const IG_LOGIN_MODE = (process.env.IG_LOGIN_MODE || "instagram").trim().toLowerCase() === "facebook"
  ? "facebook"
  : "instagram";
export const IG_API_VERSION = (process.env.IG_API_VERSION || "v21.0").trim();
export const IG_API_BASE = IG_LOGIN_MODE === "facebook"
  ? `https://graph.facebook.com/${IG_API_VERSION}`
  : `https://graph.instagram.com/${IG_API_VERSION}`;
export const IG_OAUTH_AUTHORIZE_URL = IG_LOGIN_MODE === "facebook"
  ? `https://www.facebook.com/${IG_API_VERSION}/dialog/oauth`
  : "https://www.instagram.com/oauth/authorize";
export const IG_OAUTH_TOKEN_URL = IG_LOGIN_MODE === "facebook"
  ? `https://graph.facebook.com/${IG_API_VERSION}/oauth/access_token`
  : "https://api.instagram.com/oauth/access_token";

export const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
export const IG_REDIRECT_URI = (
  process.env.IG_REDIRECT_URI ||
  (PUBLIC_BASE_URL ? `${PUBLIC_BASE_URL}/auth/instagram/callback` : "")
).trim();

// Optional pre-seeded token from Meta Dashboard
export const IG_ACCESS_TOKEN = (process.env.IG_ACCESS_TOKEN || "").trim();
export const IG_ACCOUNT_ID = (process.env.IG_ACCOUNT_ID || "").trim();
export const IG_USERNAME = (process.env.IG_USERNAME || "").trim();

// AI & Persistence
export const GROQ_API_KEY = (process.env.GROQ_API_KEY || "").trim();
export const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
export const MONGO_URI = (process.env.MONGO_URI || process.env.MONGODB_URI || "").trim();
export const MONGO_DB_NAME = (process.env.MONGO_DB_NAME || "jaid_maiden_ig_db").trim() || "jaid_maiden_ig_db";

// Bot Identity
export const BOT_NAME = (process.env.BOT_NAME || "Jaid Maiden").trim();
export const DEFAULT_OWNER_NAME = (process.env.OWNER_NAME || "Master").trim();
export const CONTACT_EMAIL = (process.env.CONTACT_EMAIL || "").trim();
export const DEFAULT_AFK_REASON = (
  process.env.DEFAULT_AFK_REASON || "Not active right now — should be back in 10-20 minutes."
).trim();
export const DEFAULT_MESSAGE_LIMIT = Math.max(1, Math.min(50, Number(process.env.DEFAULT_MESSAGE_LIMIT || 5)));
export const DEFAULT_LANGUAGE = (process.env.DEFAULT_LANGUAGE || "auto").trim().toLowerCase();
export const PORT = Number(process.env.PORT || 8080);
export const TIMEZONE = (process.env.TIMEZONE || "Asia/Kolkata").trim();

// Dashboard Admin Auth, CORS & Limits
export const ADMIN_USER = (process.env.ADMIN_USER || "admin").trim();
export const ADMIN_PASS = (process.env.ADMIN_PASS || "").trim();
export const JWT_SECRET = (process.env.JWT_SECRET || "").trim();
export const CORS_ORIGIN = (process.env.CORS_ORIGIN || "*").trim();
export const MAX_ACCOUNTS = Math.max(1, Number(process.env.MAX_ACCOUNTS || 5));

// Ban-safe rate & cache limits (well within Meta Messaging Platform policies)
export const MAX_HISTORY = 24;
export const MAX_CACHED_CHATS = 60;
export const MAX_SEEN_MIDS = 500;
export const COOLDOWN_MS = Math.max(2000, Number(process.env.COOLDOWN_MS || 6000));
export const GLOBAL_MAX_PER_MIN = Math.max(1, Math.min(60, Number(process.env.GLOBAL_MAX_PER_MIN || 12)));
export const READ_DELAY_RANGE_MS = [
  Math.max(500, Number(process.env.READ_DELAY_MIN_MS || 1500)),
  Math.max(1000, Number(process.env.READ_DELAY_MAX_MS || 3500)),
];
export const MAX_USER_WINDOW_MS = Math.max(1, Math.min(24, Number(process.env.MAX_USER_WINDOW_HOURS || 24))) * 3600 * 1000;

export const ALLOWED_LANGUAGES = {
  "0": "auto",
  auto: "auto",
  "1": "hindi",
  hindi: "hindi",
  "2": "hindi+english",
  "hindi+english": "hindi+english",
  hinglish: "hindi+english",
  "3": "english",
  english: "english",
  "4": "urdu",
  urdu: "urdu",
};

export const LANGUAGE_INSTRUCTIONS = {
  auto:
    "LANGUAGE RULE: Detect the language and script of the sender's latest message and reply in that EXACT same language/script (English -> English, Hinglish in Roman letters -> Hinglish, Hindi Devanagari -> Hindi, Urdu -> Urdu).",
  hindi:
    "STRICT LANGUAGE RULE: Reply ONLY in Hindi (Devanagari script). Do NOT reply in English, Hinglish, or Urdu.",
  "hindi+english":
    "STRICT LANGUAGE RULE: Reply ONLY in natural Hinglish (Hindi + English mix in Roman script). Do NOT use pure Devanagari or Urdu script.",
  english:
    "STRICT LANGUAGE RULE: Reply ONLY in English. Do NOT switch to Hindi or Urdu.",
  urdu:
    "STRICT LANGUAGE RULE: Reply ONLY in Urdu. Do NOT switch to English or Hindi.",
};

export const WARN_TEMPLATES_BY_LANG = {
  english:
    "hey, i'm {botName} — {owner} isn't near the phone right now, should be back in 10–20 mins. what's up? let me know so i can pass it to {owner} 💕",
  "hindi+english":
    "heyy, main {botName} hoon — {owner} abhi phone pe nahi hai, 10–20 min me free ho jayenge. kaam kya tha? bata do main bol dungi unhe 💕",
  hindi:
    "अरे, {owner} अभी फोन के पास नहीं हैं — 10–20 मिनट में आ जाएँगे। क्या काम था? बता दो मैं उन्हें बोल दूँगी 💕",
  urdu:
    "ارے، {owner} ابھی فون کے پاس نہیں ہیں — 10–20 منٹ میں آ جائیں گے۔ کیا کام تھا؟ بتا دیں میں انہیں بتا دوں گی 💕",
};

export const USER_TYPE_MODES = {
  maid: "Gentle, kind, caring maid (light cute yandere). ONLY say {owner} is away (back in 10-20 mins) and politely ask why they messaged. Refuse all study/coding/off-topic questions.",
  strict: "Very brief, strict guard. One short polite line only: {owner} is away (back in 10-20 mins), state your urgent reason or wait. Refuse all chit-chat and off-topic requests.",
  friendly: "Warm, natural human friend vibe while {owner} is away (back in ~10-20 mins). Only light casual normal talk. Still NEVER act like ChatGPT—NO study explanations, NO definitions, NO coding.",
  professional: "Polite human secretary. Briefly say {owner} is unavailable right now and ask what message or callback note to leave. No lectures or general AI help.",
  full: "Full trusted-user assistant mode. Mention {owner} is away, and feel free to help this user with any questions, coding, or tasks they ask.",
};

export const HUMAN_DM_CORE_RULES = `
STRICT REAL-HUMAN INSTAGRAM DM RULES (NEVER BREAK):
1. SOUND 100% NATURAL & SHORT: Casual Instagram DM style (1–2 short lines MAX, 6–22 words). NEVER say "DM Guard", "personal maid", "I'm an AI", or robotic filler.
2. SAFE & POLICY-COMPLIANT: Never threaten, harass, ask for passwords/OTPs, or send links/promotions. Keep replies respectful even when firm.
3. TIGHTLY LOCKED ON {owner} ONLY (UNLESS FAVOURITE VIP): For ordinary senders, ONLY talk about {owner} being away/busy and ask why they messaged. Shut down off-topic trivia/homework/coding politely in 1 short line.
4. MEDIA & REELS: If someone sends an image, reel, voice note, or sticker, react naturally and briefly.
5. RUDE DETECTION: If a sender is clearly abusive or disrespectful, reply calmly and firmly asking them to stay respectful, and append [RUDE].
6. MATCH USER LANGUAGE: Unless locked for this user, ALWAYS reply in the exact same language/script the sender used.`;

export const HUMAN_FAV_VIP_RULES = `
STRICT FAVOURITE VIP RULES (REAL HUMAN CHAT):
1. SOUND 100% HUMAN & WARM: Reply in 1–2 short casual lines. Zero robotic phrases!
2. NO REPETITIVE "WHAT DO YOU WANT / OWNER IS AWAY": Chat warmly like a close person according to their personality/relationship. ONLY say {owner} isn't around IF they ask for {owner}.
3. MATCH THEIR LANGUAGE: Always reply in the exact language/script they use unless locked.`;

