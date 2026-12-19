import Groq from "groq-sdk";
import { GoogleGenAI } from "@google/genai";
import {
  GEMINI_API_KEY,
  GROQ_API_KEY,
  HUMAN_DM_CORE_RULES,
  HUMAN_FAV_VIP_RULES,
  LANGUAGE_INSTRUCTIONS,
  USER_TYPE_MODES,
} from "./config.js";
import { getActiveCharacter } from "./characters.js";
import { beginReply, finishReply, reserveProvider } from "./studio.js";

const groq = GROQ_API_KEY ? new Groq({ apiKey: GROQ_API_KEY }) : null;
const gemini = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

const GROQ_MODELS = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"];

export function isAiConfigured() {
  return Boolean(groq || gemini);
}

function buildSystemPrompt({ state, ownerName, senderId, isFav, senderName, studioNote }) {
  const { character, botName } = getActiveCharacter(state);
  const modeKey = state.userModes?.[senderId] || "maid";
  const modeRule = (USER_TYPE_MODES[modeKey] || USER_TYPE_MODES.maid).replaceAll("{owner}", ownerName);
  const langKey = state.userLanguages?.[senderId] || state.language || "auto";
  const langRule = LANGUAGE_INSTRUCTIONS[langKey] || LANGUAGE_INSTRUCTIONS.auto;
  const userPersona = state.userPersonas?.[senderId] || "";
  const basePersona = (state.customPersona || character?.personality || "").replaceAll("{owner}", ownerName);
  const coreRules = (isFav ? HUMAN_FAV_VIP_RULES : HUMAN_DM_CORE_RULES).replaceAll("{owner}", ownerName);

  const lines = [
    `Your name is ${botName}. You are replying to Instagram DMs on behalf of ${ownerName}.`,
    basePersona,
    coreRules,
    modeRule,
    langRule,
  ];
  if (senderName) lines.push(`Sender display name/handle: ${senderName}`);
  if (userPersona) lines.push(`Special instructions for this sender: ${userPersona.replaceAll("{owner}", ownerName)}`);
  if (studioNote) lines.push(studioNote);
  return lines.filter(Boolean).join("\n\n");
}

function cleanReply(raw) {
  return String(raw || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim()
    .slice(0, 900);
}

async function callGroq(systemPrompt, history, userText) {
  if (!groq) return null;
  const messages = [
    { role: "system", content: systemPrompt },
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: userText },
  ];
  for (const model of GROQ_MODELS) {
    try {
      reserveProvider();
      const res = await groq.chat.completions.create({
        model,
        messages,
        max_tokens: 180,
        temperature: 0.75,
      });
      const text = cleanReply(res?.choices?.[0]?.message?.content);
      if (text) return text;
    } catch (err) {
      if (/Local AI budget reached/i.test(err?.message || "")) throw err;
      // Try next Groq model
    }
  }
  return null;
}

async function callGemini(systemPrompt, history, userText) {
  if (!gemini) return null;
  reserveProvider();
  const transcript = history
    .map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${m.content}`)
    .join("\n");
  const prompt = `${systemPrompt}\n\nRecent conversation:\n${transcript || "(new chat)"}\n\nUser: ${userText}\nReply:`;
  const res = await gemini.models.generateContent({
    model: "gemini-2.5-flash",
    contents: prompt,
  });
  return cleanReply(res?.text);
}

export async function generateDmReply({
  accountId,
  state,
  ownerName,
  senderId,
  senderName,
  history,
  userText,
  isFav,
}) {
  const studioNote = beginReply(accountId, state, userText);
  if (studioNote === null) {
    return { text: null, budgetBlocked: true, rude: false };
  }

  const systemPrompt = buildSystemPrompt({
    state,
    ownerName,
    senderId,
    isFav,
    senderName,
    studioNote,
  });

  let reply = null;
  try {
    reply = await callGroq(systemPrompt, history, userText);
    if (!reply) {
      reply = await callGemini(systemPrompt, history, userText);
    }
  } catch {
    reply = null;
  }

  if (!reply) {
    finishReply(accountId, false);
    const fallback = `hey, ${ownerName} is away right now — i'll let them know you messaged!`;
    return { text: fallback, budgetBlocked: false, rude: false, fallback: true };
  }

  finishReply(accountId, true);
  const rude = /\[RUDE\]/i.test(reply);
  const cleaned = reply.replace(/\[RUDE\]/gi, "").trim();
  return { text: cleaned, budgetBlocked: false, rude, fallback: false };
}

