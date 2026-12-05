// ─────────────────────────────────────────────────────────────
// Tools / "plugins" the model can call during a chat.
// GitHub & Stripe use the SIGNED-IN USER'S OWN connected account
// (see connectors.js). Clock & web search are plain capabilities.
// ─────────────────────────────────────────────────────────────
function clip(obj, max = 6000) {
  const s = typeof obj === 'string' ? obj : JSON.stringify(obj);
  return s.length > max ? s.slice(0, max) + '…(truncated)' : s;
}

const TOOLS = {
  get_current_time: {
    label: 'Clock',
    // availableFn(ctx) -> boolean
    availableFn: () => true,
    spec: {
      type: 'function',
      function: {
        name: 'get_current_time',
        description: 'Get the current date and time, optionally in a specific IANA timezone (e.g. "Asia/Singapore").',
        parameters: { type: 'object', properties: { timezone: { type: 'string', description: 'IANA timezone, optional' } } },
      },
    },
    run: async (args) => {
      const tz = args && args.timezone;
      const now = new Date();
      try {
        return { current_time: new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', dateStyle: 'full', timeStyle: 'long' }).format(now), iso_utc: now.toISOString(), timezone: tz || 'UTC' };
      } catch (_) {
        return { error: 'Unknown timezone; showing UTC.', iso_utc: now.toISOString(), timezone: 'UTC' };
      }
    },
  },

  web_search: {
    label: 'Web search',
    availableFn: () => Boolean(process.env.TAVILY_API_KEY),
    spec: {
      type: 'function',
      function: {
        name: 'web_search',
        description: 'Search the public web for current information and return the top results.',
        parameters: { type: 'object', properties: { query: { type: 'string', description: 'The search query' } }, required: ['query'] },
      },
    },
    run: async (args) => {
      const query = (args && args.query || '').trim();
      if (!query) return { error: 'Empty query' };
      try {
        const r = await fetch('https://api.tavily.com/search', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ api_key: process.env.TAVILY_API_KEY, query, max_results: 5, include_answer: true }),
        });
        if (!r.ok) return { error: 'Search failed (' + r.status + ')' };
        const j = await r.json();
        return clip({ answer: j.answer || null, results: (j.results || []).map((x) => ({ title: x.title, url: x.url, content: x.content })) });
      } catch (e) { return { error: 'Search error: ' + (e.message || e) }; }
    },
  },

  github_search: {
    label: 'GitHub',
    availableFn: () => true, // works on public data; uses the user's token when connected
    spec: {
      type: 'function',
      function: {
        name: 'github_search',
        description: 'Search GitHub repositories, or look up a repo by "owner/name". If the user has connected their GitHub account, this can see their private repos too.',
        parameters: { type: 'object', properties: { query: { type: 'string', description: 'Search text, or an "owner/repo"' } }, required: ['query'] },
      },
    },
    run: async (args, ctx) => {
      const query = (args && args.query || '').trim();
      if (!query) return { error: 'Empty query' };
      const headers = { 'User-Agent': 'RishiAI', Accept: 'application/vnd.github+json' };
      const token = ctx && ctx.tokens && ctx.tokens.github; // the signed-in user's own token
      if (token) headers.Authorization = 'Bearer ' + token;
      try {
        if (/^[\w.-]+\/[\w.-]+$/.test(query)) {
          const r = await fetch('https://api.github.com/repos/' + query, { headers });
          if (!r.ok) return { error: 'Repo not found or no access (' + r.status + ')' };
          const x = await r.json();
          return { full_name: x.full_name, private: x.private, description: x.description, stars: x.stargazers_count, language: x.language, url: x.html_url, updated: x.updated_at };
        }
        // When connected, search the user's own repos; else public search.
        const url = token
          ? 'https://api.github.com/search/repositories?per_page=5&q=' + encodeURIComponent(query + ' user:@me')
          : 'https://api.github.com/search/repositories?per_page=5&q=' + encodeURIComponent(query);
        const r = await fetch(url, { headers });
        if (!r.ok) return { error: 'Search failed (' + r.status + ')' };
        const j = await r.json();
        return clip({ connected: Boolean(token), results: (j.items || []).slice(0, 5).map((x) => ({ full_name: x.full_name, private: x.private, description: x.description, stars: x.stargazers_count, url: x.html_url })) });
      } catch (e) { return { error: 'GitHub error: ' + (e.message || e) }; }
    },
  },

  stripe_overview: {
    label: 'Stripe',
    // Only offered when THIS user has connected their own Stripe account.
    availableFn: (ctx) => ctx && ctx.connected && ctx.connected.includes('stripe'),
    spec: {
      type: 'function',
      function: {
        name: 'stripe_overview',
        description: 'Read-only summary of the user\'s own connected Stripe account (subscription counts and recent subscriptions).',
        parameters: { type: 'object', properties: {} },
      },
    },
    run: async (_args, ctx) => {
      const token = ctx && ctx.tokens && ctx.tokens.stripe; // the user's connected Stripe token
      if (!token) return { error: 'No connected Stripe account.' };
      try {
        const stripe = require('stripe')(token);
        const subs = await stripe.subscriptions.list({ limit: 20, status: 'all' });
        const active = subs.data.filter((s) => s.status === 'active' || s.status === 'trialing').length;
        return clip({ recent_count: subs.data.length, active_or_trialing: active, recent: subs.data.slice(0, 10).map((s) => ({ id: s.id, status: s.status, created: new Date(s.created * 1000).toISOString() })) });
      } catch (e) { return { error: 'Stripe error: ' + (e.message || e) }; }
    },
  },
};

// Tools available in this request. `connected` = providers this user has linked.
function availableFor(ctx) {
  return Object.entries(TOOLS)
    .filter(([, t]) => t.availableFn(ctx))
    .map(([name, t]) => ({ name, label: t.label }));
}

function specsFor(ctx, requestedNames) {
  return Object.entries(TOOLS)
    .filter(([name, t]) => t.availableFn(ctx) && (!Array.isArray(requestedNames) || requestedNames.includes(name)))
    .map(([, t]) => t.spec);
}

async function run(name, args, ctx) {
  const t = TOOLS[name];
  if (!t) return { error: 'Unknown tool: ' + name };
  if (!t.availableFn(ctx || {})) return { error: 'Tool not available.' };
  return t.run(args || {}, ctx || {});
}

module.exports = { TOOLS, availableFor, specsFor, run };
