require('dotenv').config();

function required(name) {
  const v = process.env[name];
  if (!v) console.warn(`[config] Warning: environment variable ${name} is not set.`);
  return v;
}

function parseEmails(v, def) {
  return (v || def).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

// Subscription plans ranked low→high.
const TIER_RANK = { free: 0, pro: 1, max: 2 };

// Public, branded model names shown in the UI. Each maps to a real model ID
// (only ever used server-side) and a minimum plan rank needed to use it:
//   minRank 0 = Free, Pro, Max     (everyone)
//   minRank 1 = Pro, Max
//   minRank 2 = Max only
// Model IDs are overridable by env in case the provider renames them.
const brandModels = [
  { id: 'rishiai-fast', label: 'RishiAI Fast', minRank: 0, model: process.env.RISHIAI_FAST_MODEL || 'claude-haiku-5-5' },
  { id: 'rishiai-core', label: 'RishiAI Core', minRank: 0, model: process.env.RISHIAI_CORE_MODEL || 'claude-sonnet-5-5' },
  { id: 'rishiai-pro',  label: 'RishiAI Pro',  minRank: 1, model: process.env.RISHIAI_PRO_MODEL  || 'claude-opus-5-5' },
  { id: 'rishiai-max',  label: 'RishiAI Max',  minRank: 2, model: process.env.RISHIAI_MAX_MODEL  || 'claude-fable-5-2' },
];

function rankOf(tier) { return TIER_RANK[tier] != null ? TIER_RANK[tier] : 0; }
function tierLabel(rank) { return rank === 2 ? 'Max' : rank === 1 ? 'Pro' : 'Free'; }

module.exports = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '10000', 10),
  appUrl: (process.env.APP_URL || `http://localhost:${process.env.PORT || 10000}`).replace(/\/$/, ''),
  sessionSecret: process.env.SESSION_SECRET || 'dev-insecure-secret-change-me',

  databaseUrl: required('DATABASE_URL'),

  // Admins can change anyone's plan. Comped emails always get Max for free.
  admins: parseEmails(process.env.ADMIN_EMAILS, 'rupeshparikh77@gmail.com,rishi.parikh17@gmail.com'),
  freeMaxEmails: parseEmails(process.env.FREE_MAX_EMAILS, 'rupeshparikh77@gmail.com,rishi.parikh17@gmail.com'),
  isAdmin(email) { return !!email && this.admins.includes(String(email).toLowerCase()); },
  isFreeMax(email) { return !!email && this.freeMaxEmails.includes(String(email).toLowerCase()); },

  ai: {
    // OpenAI-compatible endpoint. Default is Anthropic (Claude).
    baseUrl: (process.env.AI_BASE_URL || 'https://api.anthropic.com/v1').replace(/\/$/, ''),
    apiKey: process.env.AI_API_KEY || null,
    // Only needed for Anthropic keys not scoped to a workspace.
    workspaceId: process.env.AI_WORKSPACE_ID || null,
    // Set to low | medium | high to ask the model to "think" and stream its
    // reasoning. Leave blank to disable. Only works on models that support it.
    reasoningEffort: process.env.AI_REASONING_EFFORT || null,
    brandModels,
    defaultBrand: 'rishiai-fast', // usable on every plan

    // Resolve a public brand id to the real provider model ID.
    resolve(brandId) {
      const found = brandModels.find((m) => m.id === brandId);
      return (found || brandModels[0]).model;
    },

    // Can a user on `tier` use this branded model?
    canUse(brandId, tier) {
      const m = brandModels.find((x) => x.id === brandId) || brandModels[0];
      return rankOf(tier) >= m.minRank;
    },

    // What the UI sees: id, label, whether it's locked for this user, and the
    // plan needed to unlock it. Never exposes the real model ID.
    publicList(tier) {
      const r = rankOf(tier);
      return brandModels.map((m) => ({
        id: m.id,
        label: m.label,
        locked: r < m.minRank,
        requiresTier: tierLabel(m.minRank),
      }));
    },
  },

  google: {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    enabled: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
  },

  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    prices: {
      pro: process.env.STRIPE_PRICE_PRO,
      max: process.env.STRIPE_PRICE_MAX,
    },
    enabled: Boolean(process.env.STRIPE_SECRET_KEY),
  },
};
