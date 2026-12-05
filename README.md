# RishiAI

A Claude-style AI chat web app you own and host yourself.

- **Guest accounts** (no sign-up) and **Google sign-in**
- Chats stored in **Neon Postgres**
- **Stripe** subscriptions with three tiers
- **Artifacts** — HTML/SVG pages and larger code/documents open in a live
  side-panel with Preview (sandboxed iframe) + Code tabs, copy & download
- Streaming replies, markdown + code highlighting, multiple conversations,
  model picker, custom instructions, dark mode, live quota display
- Fast streaming replies via **Claude** (Anthropic), with branded model names
  (**RishiAI Fast / Core / Pro / Max**) so the underlying model is never exposed

Everything below is done through web dashboards — **no terminal required.**

---

## The subscription tiers (as built)

| Plan | What it allows |
|------|----------------|
| **Free** | 5 messages per day **and** a 1-hour usage window per day. Both reset at **midnight Singapore time**. |
| **Pro** | Unlimited messages, but **locked from 6:00pm**; reopens at **midnight SGT**. |
| **Max** | Unlimited, no time limits. |

> **Note on "Free = 1 hour limit":** your request didn't say one hour *of what*, so
> I implemented it as a **1-hour window that starts on your first message each day** —
> after 60 minutes you're locked until midnight SGT (on top of the 5-message cap).
> If you meant something else (e.g. a 1-hour session that can restart), it's a small
> change in `quota.js` — tell me and I'll adjust.

All the numbers live at the top of **`quota.js`** (`FREE_DAILY_MESSAGES`,
`FREE_SESSION_MS`, `PRO_CLOSE_HOUR`) so they're easy to tweak.

---

## Setup — step by step

You need four external accounts: **Neon**, an **AI provider**, **Google Cloud**, and **Stripe**.
Then you put the code on **GitHub** and deploy on **Render**.

### 1. Put the code on GitHub
1. Create a new repository on github.com (e.g. `ai-chat-app`), **without** a README.
2. On the repo page click **Add file → Upload files**, then drag in **all** the files
   and folders from this project (keep the folder structure — `public/` and `scripts/`
   must stay as folders). Commit.
   - Do **not** upload a `.env` file. Secrets go into Render later.

### 2. Create the database (Neon)
1. Sign up at neon.tech and create a project.
2. Copy the **connection string** (it looks like
   `postgresql://user:pass@...neon.tech/dbname?sslmode=require`). Keep it for later.
   - Tables are created automatically the first time the server starts — nothing else to do.

### 3. Get a Claude (Anthropic) API key
RishiAI generates replies through **Claude**, via Anthropic's OpenAI-compatible
endpoint. This is a **paid** API (prepaid credits — a few cents per message at most).
1. Sign in at **https://platform.claude.com**, add credit under **Billing**.
2. **API keys → Create Key**, copy the `sk-ant-...` string.
3. Put it in Render as **`AI_API_KEY`**. Keep `AI_BASE_URL=https://api.anthropic.com/v1`.
   - If you get a "workspace" auth error, set `AI_WORKSPACE_ID`, or create the
     key inside a Workspace in the Claude console.

**Branded model names + plan gating:** the picker shows four branded models;
visitors never see the underlying model IDs. Access depends on the user's plan:

| Branded model | Default real model | Who can use it |
|---------------|--------------------|----------------|
| RishiAI Fast  | `claude-haiku-5-5`  | Free, Pro, Max |
| RishiAI Core  | `claude-sonnet-5-5` | Free, Pro, Max |
| RishiAI Pro   | `claude-opus-5-5`   | Pro, Max |
| RishiAI Max   | `claude-fable-5-2`  | Max only |

Each maps to an env var (`RISHIAI_FAST_MODEL`, `RISHIAI_CORE_MODEL`,
`RISHIAI_PRO_MODEL`, `RISHIAI_MAX_MODEL`). Confirm your account has access to each
model, and update the env var if Anthropic renames one (https://docs.claude.com).
Fable (Max tier) has built-in safeguards that route some sensitive queries to a
fallback model — expected behaviour. Locked models appear in the picker with a 🔒
and the plan needed to unlock them.

**Showing the model's reasoning:** set `AI_REASONING_EFFORT` to `low`, `medium`,
or `high` to display a live, collapsible **Thinking** panel above each answer
(blank = off). The reasoning only appears for models that actually stream it;
if a model doesn't, the panel simply stays hidden and you just get the answer.

> Cost: Groq's free tier is $0 within generous rate limits. You'd only pay if you
> exceed them and opt into a paid plan. Any OpenAI-compatible provider also works
> (OpenAI, OpenRouter, etc.) by changing `AI_BASE_URL` and the model IDs.

### 4. Google sign-in
1. Go to console.cloud.google.com → **APIs & Services → Credentials**.
2. **Create Credentials → OAuth client ID → Web application.**
3. Under **Authorized redirect URIs** add:
   `https://YOUR-APP.onrender.com/api/auth/google/callback`
   (you'll know the exact URL after step 6 — you can add it then and it updates instantly).
4. Copy the **Client ID** and **Client secret**.

### 5. Stripe subscriptions
1. In the Stripe dashboard → **Product catalog** → create two products,
   each with a **recurring (monthly) price**: one "Pro", one "Max".
2. Copy each **Price ID** (`price_...`) → these are `STRIPE_PRICE_PRO` / `STRIPE_PRICE_MAX`.
3. Copy your **Secret key** (`sk_...`) from **Developers → API keys**.
4. The **webhook secret** comes in step 7 (after the app has a URL).

### 6. Deploy on Render
1. On render.com → **New + → Web Service** → connect your GitHub repo.
2. Settings: **Build Command** `npm install`, **Start Command** `npm start`.
   (Or use **New + → Blueprint** and let it read `render.yaml`.)
3. Add **Environment Variables** (copy names from `.env.example`):
   `APP_URL` (set to your `https://<name>.onrender.com`), `SESSION_SECRET`
   (any long random string), `DATABASE_URL`, `AI_API_KEY`, `AI_BASE_URL`,
   `AI_MODELS`, `AI_DEFAULT_MODEL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
   `STRIPE_SECRET_KEY`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_MAX`.
   (Leave `STRIPE_WEBHOOK_SECRET` blank for now.)
4. Deploy. Once live, open the URL — guest login should already work.
5. Go back to Google (step 4) and make sure the redirect URI uses your real Render URL.

### 7. Finish Stripe webhooks
1. Stripe dashboard → **Developers → Webhooks → Add endpoint**.
2. Endpoint URL: `https://YOUR-APP.onrender.com/api/billing/webhook`
3. Select events: `checkout.session.completed`, `customer.subscription.updated`,
   `customer.subscription.deleted`.
4. Copy the endpoint's **Signing secret** (`whsec_...`) into Render as
   `STRIPE_WEBHOOK_SECRET`, then redeploy (Render → Manual Deploy).

Done. Subscriptions will now upgrade/downgrade users automatically.

---

## Admins & free Max accounts
- `ADMIN_EMAILS` — these users see an **Admin** button (sidebar) that opens a panel
  to change any user's plan (Free / Pro / Max), including granting free Max to others.
- `FREE_MAX_EMAILS` — these emails always get the **Max** plan for free, applied on
  sign-in. They can't be downgraded from the Admin panel (permanent comps).
- Both default to the two owner accounts. Edit the env vars to add or remove people.

## Connectors & plugins (tools)
RishiAI can use tools while answering. Open **Connectors & plugins** in the sidebar.

**Plugins (tools):**
- **Clock** — current date/time. Always on, no setup.
- **Web search** — set `TAVILY_API_KEY` (free key from tavily.com) to enable.
- **GitHub** — searches public repos with no setup; sees the signed-in user's own
  private repos once they connect GitHub (below).
- **Stripe** — read-only summary of the signed-in user's *own* connected Stripe account.

**Per-user connectors — a directory of 100 providers.** Each user links their OWN
account from the Connectors panel (searchable). A connector only becomes available
once you register an OAuth app for it and set its credentials. The convention:

```
CONN_<ID>_CLIENT_ID       e.g. CONN_GITHUB_CLIENT_ID
CONN_<ID>_CLIENT_SECRET   e.g. CONN_SLACK_CLIENT_SECRET
CONN_<ID>_DOMAIN          only for tenant-based ones (shopify, okta, zendesk…)
```

The callback URL to register with each provider is
`{APP_URL}/api/connectors/<id>/callback`. (GitHub, Stripe and Google also accept
their existing env names — `GITHUB_OAUTH_CLIENT_ID`, `STRIPE_CONNECT_CLIENT_ID` +
`STRIPE_SECRET_KEY`, `GOOGLE_CLIENT_ID`/`SECRET` — so those work with no new vars.)

Tokens are stored per-user in the `connectors` table and are never shared between
users; the model only ever uses the tokens of whoever is signed in.

> Notes: these use the standard OAuth2 authorization-code flow. A few providers
> require PKCE or non-standard token exchanges and may need small tweaks. Only a
> handful (clock, web search, GitHub, Stripe) have **live AI tools** wired up today;
> the rest store the connection, ready for tools to be added. Verify each provider's
> scopes/endpoints when you register its app.

## How it works (quick map)

| File | Purpose |
|------|---------|
| `server.js` | Express server: auth, chat streaming, Stripe, serves the frontend |
| `quota.js` | All tier/limit logic, in Singapore time |
| `db.js` / `schema.sql` | Neon connection + table definitions (auto-created) |
| `config.js` | Reads environment variables |
| `public/` | The browser UI (no build step) |

## Local testing (optional, needs Node — skip if you're web-only)
`npm install`, copy `.env.example` to `.env`, fill it in, then `npm start`.

## Security notes
- Never commit real keys. Only `.env.example` (placeholders) is in the repo.
- Stripe webhook signatures are verified; DB queries are parameterized.
- Sessions are stored in Neon and cookies are `httpOnly` + `secure` in production.
