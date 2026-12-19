# Jaid Maiden — Instagram (Official Meta API, Ban-Safe)

Official **Instagram Messaging API** backend designed as a safe, policy-compliant sibling to **Jaid Maiden (WhatsApp)** and **Tele-Manager (Telegram)**, compatible with **Maiden Shelter**.

## Why It's Ban-Safe
- Uses **ONLY** the official Meta Graph API (`graph.instagram.com` / `graph.facebook.com`) with your **App ID** and **App Secret** — zero scraping, zero cookies, zero unofficial private APIs.
- Verifies every webhook with **`X-Hub-Signature-256` (`HMAC-SHA256`)** using your `IG_APP_SECRET`.
- Strictly enforces Meta's **24-hour customer messaging window**.
- Ignores `is_echo` / self messages and deduplicates `mid` IDs so webhook retries never double-reply.
- Uses conservative human-like delays (`1.5–3.5s`), per-chat cooldown (`6s`), global rate cap (`12/min`), and daily AI budgets.
- Safely **mutes** abusive/NSFW/over-limit senders in DB state instead of risky automated actions.
- Config-only DB persistence (zero chat messages stored in MongoDB); tokens are encrypted at rest with `AES-256-GCM`.

## Local Setup
```powershell
npm install
copy .env.example .env
# Fill IG_APP_SECRET, IG_VERIFY_TOKEN, GROQ_API_KEY (or GEMINI_API_KEY), ADMIN_PASS, JWT_SECRET
npm start
```

## Meta Developers Setup (after deploying on Render)
Suppose your Render URL is `https://jaid-maiden-ig.onrender.com`:

1. **App Settings → Basic:**
   - **App domains:** `jaid-maiden-ig.onrender.com`
   - **Privacy Policy URL:** `https://jaid-maiden-ig.onrender.com/privacy`
   - **Terms of Service URL:** `https://jaid-maiden-ig.onrender.com/terms`
   - **Data deletion instructions URL:** `https://jaid-maiden-ig.onrender.com/data-deletion`
   - *(Optional)* Data deletion callback URL: `https://jaid-maiden-ig.onrender.com/api/meta/data-deletion`
   - **Category:** select *Business and Pages* or *Messaging*
2. **Use cases → Add Instagram ("Manage messaging and content on Instagram"):**
   - **OAuth Redirect URI:** `https://jaid-maiden-ig.onrender.com/auth/instagram/callback`
   - **Webhook Callback URL:** `https://jaid-maiden-ig.onrender.com/webhook`
   - **Verify Token:** same value as `IG_VERIFY_TOKEN` in Render env vars
   - Subscribe to the **`messages`** webhook field.
3. **Connect your Instagram Professional (Business/Creator) account:**
   - Open `https://jaid-maiden-ig.onrender.com/auth/instagram/start` in your browser.
   - Or paste a generated token from Meta Dashboard into `IG_ACCESS_TOKEN`.

## Environment Variables
See [.env.example](.env.example). **Never commit `.env` or paste `IG_APP_SECRET` in public chats.**

## Tests
```powershell
npm test
```

