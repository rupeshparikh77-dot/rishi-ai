// ─────────────────────────────────────────────────────────────
// Per-user OAuth connectors. Each user links their OWN account;
// we store their token and the tools use it on their behalf.
// Each provider needs its own OAuth app (client id + secret) — see README.
// ─────────────────────────────────────────────────────────────
const config = require('./config');

const REGISTRY = {
  github: {
    label: 'GitHub',
    authUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    scope: 'repo read:user',
    clientId: () => process.env.GITHUB_OAUTH_CLIENT_ID,
    clientSecret: () => process.env.GITHUB_OAUTH_CLIENT_SECRET,
    available() { return Boolean(this.clientId() && this.clientSecret()); },
    async exchange(code, redirectUri) {
      const r = await fetch(this.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ client_id: this.clientId(), client_secret: this.clientSecret(), code, redirect_uri: redirectUri }),
      });
      const j = await r.json();
      if (!j.access_token) throw new Error(j.error_description || 'GitHub token exchange failed');
      return { accessToken: j.access_token, meta: {} };
    },
  },

  stripe: {
    label: 'Stripe',
    authUrl: 'https://connect.stripe.com/oauth/authorize',
    tokenUrl: 'https://connect.stripe.com/oauth/token',
    scope: 'read_only',
    clientId: () => process.env.STRIPE_CONNECT_CLIENT_ID,
    clientSecret: () => config.stripe.secretKey,
    available() { return Boolean(this.clientId() && config.stripe.secretKey); },
    async exchange(code) {
      const body = new URLSearchParams({ client_secret: config.stripe.secretKey, code, grant_type: 'authorization_code' });
      const r = await fetch(this.tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
      const j = await r.json();
      if (!j.access_token) throw new Error((j.error_description || j.error) || 'Stripe token exchange failed');
      return { accessToken: j.access_token, meta: { stripe_user_id: j.stripe_user_id } };
    },
  },
};

function get(provider) { return REGISTRY[provider]; }

function list() {
  return Object.entries(REGISTRY).map(([id, c]) => ({ id, label: c.label, available: c.available() }));
}

function authorizeUrl(provider, redirectUri, state) {
  const c = REGISTRY[provider];
  const p = new URLSearchParams({
    client_id: c.clientId(), redirect_uri: redirectUri, scope: c.scope, state, response_type: 'code',
  });
  return c.authUrl + '?' + p.toString();
}

module.exports = { REGISTRY, get, list, authorizeUrl };
