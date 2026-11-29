require('dotenv').config();

function required(name) {
  const v = process.env[name];
  if (!v) console.warn(`[config] Warning: environment variable ${name} is not set.`);
  return v;
}

// Public, branded model names shown in the UI. Each maps to a real model ID
// that is only ever used server-side — visitors never see the underlying name.
// Model IDs are overridable by env in case the provider renames them.
const brandModels = [
  { id: 'rishiai-fast', label: 'RishiAI Fast', model: process.env.RISHIAI_FAST_MODEL || 'llama-3.1-8b-instant' },
  { id: 'rishiai-pro', label: 'RishiAI Pro', model: process.env.RISHIAI_PRO_MODEL || 'llama-3.3-70b-versatile' },
];

module.exports = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '10000', 10),
  appUrl: (process.env.APP_URL || `http://localhost:${process.env.PORT || 10000}`).replace(/\/$/, ''),
  sessionSecret: process.env.SESSION_SECRET || 'dev-insecure-secret-change-me',

  databaseUrl: required('DATABASE_URL'),

  ai: {
    // OpenAI-compatible endpoint. Default is Groq (fast + free tier).
    baseUrl: (process.env.AI_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    apiKey: process.env.AI_API_KEY || null,
    brandModels,
    defaultBrand: brandModels[0].id,
    // Resolve a public brand id (e.g. "rishiai-fast") to the real model ID.
    resolve(brandId) {
      const found = brandModels.find((m) => m.id === brandId);
      return (found || brandModels[0]).model;
    },
    // What the UI is allowed to see: id + label only, never the real model.
    publicList() {
      return brandModels.map((m) => ({ id: m.id, label: m.label }));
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
