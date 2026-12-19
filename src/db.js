import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MongoClient } from "mongodb";
import {
  DATA_DIR,
  DEFAULT_AFK_REASON,
  DEFAULT_LANGUAGE,
  DEFAULT_MESSAGE_LIMIT,
  IG_APP_SECRET,
  JWT_SECRET,
  MONGO_DB_NAME,
  MONGO_URI,
} from "./config.js";
import { mergeBuiltinCharacters } from "./characters.js";
import { studioConfig } from "./studio.js";

const LOCAL_FILE = path.join(DATA_DIR, "state.json");

let client = null;
let db = null;
let mongoConnected = false;
let lastMongoError = null;

function getEncryptionKey() {
  const seed = JWT_SECRET || IG_APP_SECRET;
  if (!seed) return null;
  return crypto.createHash("sha256").update(`ig-token-enc:${seed}`).digest();
}

export function encryptSecret(plain) {
  const value = String(plain || "");
  if (!value) return "";
  const key = getEncryptionKey();
  if (!key) return value;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
}

export function decryptSecret(stored) {
  const value = String(stored || "");
  if (!value) return "";
  if (!value.startsWith("enc:v1:")) return value;
  const key = getEncryptionKey();
  if (!key) return "";
  const parts = value.split(":");
  if (parts.length !== 5) return "";
  try {
    const iv = Buffer.from(parts[2], "base64");
    const tag = Buffer.from(parts[3], "base64");
    const data = Buffer.from(parts[4], "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

function defaultAccountState() {
  return {
    pausedAll: false,
    warnEnabled: true,
    warnMessage: "",
    warnImageUrl: "",
    messageLimit: DEFAULT_MESSAGE_LIMIT,
    afkReason: DEFAULT_AFK_REASON,
    language: DEFAULT_LANGUAGE,
    customPersona: "",
    activeCharacterId: "yuna",
    characters: mergeBuiltinCharacters([]),
    pausedChats: [],
    whitelist: [],
    mutedUsers: [],
    favourites: [],
    userModes: {},
    userLanguages: {},
    userPersonas: {},
    studio: studioConfig({}),
    notes: [],
    tasks: [],
  };
}

function readLocalStore() {
  try {
    if (fs.existsSync(LOCAL_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_FILE, "utf8"));
      if (parsed && typeof parsed === "object") return parsed;
    }
  } catch {
    // ignore corrupt local file and recreate cleanly
  }
  return { accounts: {}, states: {} };
}

function writeLocalStore(store) {
  fs.writeFileSync(LOCAL_FILE, JSON.stringify(store, null, 2), "utf8");
}

export async function initDb() {
  if (!MONGO_URI) {
    mongoConnected = false;
    lastMongoError = null;
    return false;
  }
  try {
    client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 8000 });
    await client.connect();
    db = client.db(MONGO_DB_NAME);
    mongoConnected = true;
    lastMongoError = null;
    return true;
  } catch (err) {
    mongoConnected = false;
    lastMongoError = err?.message || String(err);
    return false;
  }
}

export function isMongoConnected() {
  return mongoConnected;
}

export function getLastMongoError() {
  return lastMongoError;
}

export async function saveAccount(account) {
  const doc = {
    accountId: String(account.accountId),
    username: String(account.username || ""),
    name: String(account.name || ""),
    accessTokenEnc: encryptSecret(account.accessToken),
    tokenExpiresAt: account.tokenExpiresAt || null,
    loginMode: account.loginMode || "instagram",
    connectedAt: account.connectedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  if (mongoConnected && db) {
    await db.collection("ig_accounts").updateOne(
      { accountId: doc.accountId },
      { $set: doc },
      { upsert: true }
    );
    return doc;
  }

  const store = readLocalStore();
  store.accounts = store.accounts || {};
  store.accounts[doc.accountId] = doc;
  writeLocalStore(store);
  return doc;
}

export async function listAccounts() {
  if (mongoConnected && db) {
    const docs = await db.collection("ig_accounts").find({}).toArray();
    return docs.map((d) => ({
      accountId: String(d.accountId),
      username: d.username || "",
      name: d.name || "",
      accessToken: decryptSecret(d.accessTokenEnc),
      tokenExpiresAt: d.tokenExpiresAt || null,
      loginMode: d.loginMode || "instagram",
      connectedAt: d.connectedAt || null,
      updatedAt: d.updatedAt || null,
    }));
  }

  const store = readLocalStore();
  return Object.values(store.accounts || {}).map((d) => ({
    accountId: String(d.accountId),
    username: d.username || "",
    name: d.name || "",
    accessToken: decryptSecret(d.accessTokenEnc),
    tokenExpiresAt: d.tokenExpiresAt || null,
    loginMode: d.loginMode || "instagram",
    connectedAt: d.connectedAt || null,
    updatedAt: d.updatedAt || null,
  }));
}

export async function getAccount(accountId) {
  const all = await listAccounts();
  return all.find((a) => a.accountId === String(accountId)) || null;
}

export async function removeAccount(accountId) {
  const id = String(accountId);
  if (mongoConnected && db) {
    await db.collection("ig_accounts").deleteOne({ accountId: id });
    return true;
  }
  const store = readLocalStore();
  if (store.accounts) delete store.accounts[id];
  writeLocalStore(store);
  return true;
}

export async function loadBotState(accountId) {
  const id = String(accountId);
  const base = defaultAccountState();
  let raw = null;

  if (mongoConnected && db) {
    raw = await db.collection("ig_states").findOne({ accountId: id });
  } else {
    const store = readLocalStore();
    raw = store.states?.[id] || null;
  }

  if (!raw) return base;
  return {
    ...base,
    ...raw,
    characters: mergeBuiltinCharacters(raw.characters),
    studio: studioConfig(raw.studio),
    pausedChats: Array.isArray(raw.pausedChats) ? raw.pausedChats : [],
    whitelist: Array.isArray(raw.whitelist) ? raw.whitelist : [],
    mutedUsers: Array.isArray(raw.mutedUsers) ? raw.mutedUsers : [],
    favourites: Array.isArray(raw.favourites) ? raw.favourites : [],
    userModes: raw.userModes && typeof raw.userModes === "object" ? raw.userModes : {},
    userLanguages: raw.userLanguages && typeof raw.userLanguages === "object" ? raw.userLanguages : {},
    userPersonas: raw.userPersonas && typeof raw.userPersonas === "object" ? raw.userPersonas : {},
    notes: Array.isArray(raw.notes) ? raw.notes : [],
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
  };
}

export async function saveBotState(accountId, nextState) {
  const id = String(accountId);
  const clean = {
    accountId: id,
    pausedAll: Boolean(nextState.pausedAll),
    warnEnabled: nextState.warnEnabled !== false,
    warnMessage: String(nextState.warnMessage || "").slice(0, 600),
    warnImageUrl: String(nextState.warnImageUrl || "").slice(0, 500),
    messageLimit: Math.max(1, Math.min(50, Number(nextState.messageLimit || DEFAULT_MESSAGE_LIMIT))),
    afkReason: String(nextState.afkReason || DEFAULT_AFK_REASON).slice(0, 300),
    language: String(nextState.language || DEFAULT_LANGUAGE),
    customPersona: String(nextState.customPersona || "").slice(0, 2000),
    activeCharacterId: String(nextState.activeCharacterId || "yuna"),
    characters: mergeBuiltinCharacters(nextState.characters),
    pausedChats: Array.isArray(nextState.pausedChats) ? nextState.pausedChats : [],
    whitelist: Array.isArray(nextState.whitelist) ? nextState.whitelist : [],
    mutedUsers: Array.isArray(nextState.mutedUsers) ? nextState.mutedUsers : [],
    favourites: Array.isArray(nextState.favourites) ? nextState.favourites : [],
    userModes: nextState.userModes && typeof nextState.userModes === "object" ? nextState.userModes : {},
    userLanguages: nextState.userLanguages && typeof nextState.userLanguages === "object" ? nextState.userLanguages : {},
    userPersonas: nextState.userPersonas && typeof nextState.userPersonas === "object" ? nextState.userPersonas : {},
    studio: studioConfig(nextState.studio),
    notes: Array.isArray(nextState.notes) ? nextState.notes.slice(-100) : [],
    tasks: Array.isArray(nextState.tasks) ? nextState.tasks.slice(-100) : [],
    updatedAt: new Date().toISOString(),
  };

  if (mongoConnected && db) {
    await db.collection("ig_states").updateOne(
      { accountId: id },
      { $set: clean },
      { upsert: true }
    );
    return clean;
  }

  const store = readLocalStore();
  store.states = store.states || {};
  store.states[id] = clean;
  writeLocalStore(store);
  return clean;
}

export async function deleteUserData(scopedUserId) {
  const uid = String(scopedUserId || "");
  if (!uid) return { deleted: false };
  const accounts = await listAccounts();
  for (const acc of accounts) {
    const state = await loadBotState(acc.accountId);
    state.pausedChats = state.pausedChats.filter((x) => x !== uid);
    state.whitelist = state.whitelist.filter((x) => x !== uid);
    state.mutedUsers = state.mutedUsers.filter((x) => x !== uid);
    state.favourites = state.favourites.filter((x) => x !== uid);
    delete state.userModes[uid];
    delete state.userLanguages[uid];
    delete state.userPersonas[uid];
    await saveBotState(acc.accountId, state);
  }
  return { deleted: true };
}

