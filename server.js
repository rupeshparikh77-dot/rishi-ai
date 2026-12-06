const path = require('path');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;

const config = require('./config');
const db = require('./db');
const quota = require('./quota');
const tools = require('./tools');
const connectors = require('./connectors');

const crypto = require('crypto');

// Fetch the providers a user has connected, and their tokens.
async function getUserConnections(userId) {
  const { rows } = await db.query('SELECT provider, access_token FROM connectors WHERE user_id = $1', [userId]);
  const connected = [];
  const tokens = {};
  for (const r of rows) { connected.push(r.provider); tokens[r.provider] = r.access_token; }
  return { connected, tokens };
}

const app = express();
app.set('trust proxy', 1); // required on Render for secure cookies

// ── Stripe (optional) ──
const stripe = config.stripe.enabled ? require('stripe')(config.stripe.secretKey) : null;

// ─────────────────────────────────────────────────────────────
// Stripe webhook needs the RAW body, so it MUST be registered
// before express.json(). Everything else uses JSON.
// ─────────────────────────────────────────────────────────────
app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripe || !config.stripe.webhookSecret) return res.status(400).send('Stripe not configured');
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], config.stripe.webhookSecret);
  } catch (err) {
    console.error('[stripe] webhook signature failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const s = event.data.object;
        const userId = s.client_reference_id;
        const tier = s.metadata && s.metadata.tier;
        if (userId && tier) {
          await db.query(
            `UPDATE users SET tier = $1, stripe_customer_id = $2, subscription_status = 'active' WHERE id = $3`,
            [tier, s.customer, userId]
          );
        }
        break;
      }
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const sub = event.data.object;
        const status = sub.status;
        let tier = 'free';
        const priceId = sub.items && sub.items.data[0] && sub.items.data[0].price.id;
        if (status === 'active' || status === 'trialing') {
          if (priceId === config.stripe.prices.pro) tier = 'pro';
          else if (priceId === config.stripe.prices.max) tier = 'max';
        }
        await db.query(
          `UPDATE users SET tier = $1, subscription_status = $2 WHERE stripe_customer_id = $3`,
          [tier, status, sub.customer]
        );
        break;
      }
      default:
        break;
    }
  } catch (err) {
    console.error('[stripe] webhook handling error:', err);
  }
  res.json({ received: true });
});

app.use(express.json({ limit: '1mb' }));

// ── Sessions stored in Neon ──
app.use(
  session({
    store: new PgSession({ pool: db.pool, tableName: 'session', createTableIfMissing: false }),
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 1000 * 60 * 60 * 24 * 30, // 30 days
      httpOnly: true,
      sameSite: 'lax',
      secure: config.nodeEnv === 'production',
    },
  })
);

app.use(passport.initialize());
app.use(passport.session());

// Comped accounts (e.g. the owners) always get Max, for free.
app.use(async (req, res, next) => {
  try {
    const u = req.user;
    if (u && !u.is_guest && u.email && config.isFreeMax(u.email) && u.tier !== 'max') {
      await db.query('UPDATE users SET tier = $1 WHERE id = $2', ['max', u.id]);
      u.tier = 'max';
    }
  } catch (_) { /* non-fatal */ }
  next();
});

passport.serializeUser((user, done) => done(null, user.id));
passport.deserializeUser(async (id, done) => {
  try {
    const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [id]);
    done(null, rows[0] || null);
  } catch (e) {
    done(e);
  }
});

if (config.google.enabled) {
  passport.use(
    new GoogleStrategy(
      {
        clientID: config.google.clientId,
        clientSecret: config.google.clientSecret,
        callbackURL: `${config.appUrl}/api/auth/google/callback`,
      },
      async (accessToken, refreshToken, profile, done) => {
        try {
          const email = profile.emails && profile.emails[0] && profile.emails[0].value;
          const name = profile.displayName;
          const avatar = profile.photos && profile.photos[0] && profile.photos[0].value;
          let { rows } = await db.query('SELECT * FROM users WHERE google_id = $1', [profile.id]);
          if (!rows[0] && email) {
            ({ rows } = await db.query('SELECT * FROM users WHERE email = $1', [email]));
            if (rows[0]) {
              await db.query('UPDATE users SET google_id = $1, avatar_url = $2, is_guest = FALSE WHERE id = $3', [
                profile.id, avatar, rows[0].id,
              ]);
            }
          }
          if (!rows[0]) {
            ({ rows } = await db.query(
              `INSERT INTO users (email, name, avatar_url, google_id, is_guest, tier)
               VALUES ($1, $2, $3, $4, FALSE, 'free') RETURNING *`,
              [email, name, avatar, profile.id]
            ));
          }
          done(null, rows[0]);
        } catch (e) {
          done(e);
        }
      }
    )
  );
}

// ─────────────────────────────────────────────────────────────
// Auth routes
// ─────────────────────────────────────────────────────────────
function requireUser(req, res, next) {
  if (req.user) return next();
  res.status(401).json({ error: 'Not signed in' });
}

function requireAdmin(req, res, next) {
  if (req.user && !req.user.is_guest && config.isAdmin(req.user.email)) return next();
  res.status(403).json({ error: 'Admins only' });
}

app.post('/api/auth/guest', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `INSERT INTO users (name, is_guest, tier) VALUES ('Guest', TRUE, 'free') RETURNING *`
    );
    req.login(rows[0], (err) => {
      if (err) return next(err);
      res.json({ ok: true });
    });
  } catch (e) {
    next(e);
  }
});

if (config.google.enabled) {
  app.get('/api/auth/google', passport.authenticate('google', { scope: ['profile', 'email'] }));
  app.get(
    '/api/auth/google/callback',
    passport.authenticate('google', { failureRedirect: '/?auth=failed' }),
    (req, res) => res.redirect('/')
  );
}

app.post('/api/auth/logout', (req, res, next) => {
  req.logout((err) => {
    if (err) return next(err);
    res.json({ ok: true });
  });
});

app.get('/api/me', async (req, res) => {
  if (!req.user) return res.json({ user: null, googleEnabled: config.google.enabled, stripeEnabled: config.stripe.enabled });
  const summary = await quota.quotaSummary(req.user);
  const conns = req.user.is_guest ? { connected: [], tokens: {} } : await getUserConnections(req.user.id);
  const ctx = { user: req.user, connected: conns.connected };
  // Connector catalog: which providers exist, are configured, and are linked.
  const connectorList = connectors.list().map((c) => ({ ...c, connected: conns.connected.includes(c.id) }));
  res.json({
    user: {
      id: req.user.id,
      name: req.user.name,
      email: req.user.email,
      avatarUrl: req.user.avatar_url,
      isGuest: req.user.is_guest,
      tier: req.user.tier,
      isAdmin: config.isAdmin(req.user.email),
    },
    quota: summary,
    models: config.ai.publicList(req.user.tier),  // branded names + lock state
    defaultModel: config.ai.defaultBrand,
    plugins: tools.availableFor(ctx),             // tools the model can use right now
    connectors: connectorList,                    // per-user account links
    googleEnabled: config.google.enabled,
    stripeEnabled: config.stripe.enabled,
  });
});

// ─────────────────────────────────────────────────────────────
// Per-user connectors (OAuth) — each user links their OWN account.
// ─────────────────────────────────────────────────────────────
app.get('/api/connectors/:provider/connect', requireUser, (req, res) => {
  if (req.user.is_guest) return res.status(400).send('Sign in with Google before connecting accounts.');
  const c = connectors.get(req.params.provider);
  if (!c || !c.available()) return res.status(404).send('Connector not configured.');
  const state = crypto.randomBytes(16).toString('hex');
  req.session.connectorState = { state, provider: req.params.provider };
  const redirectUri = `${config.appUrl}/api/connectors/${req.params.provider}/callback`;
  res.redirect(connectors.authorizeUrl(req.params.provider, redirectUri, state));
});

app.get('/api/connectors/:provider/callback', requireUser, async (req, res) => {
  const c = connectors.get(req.params.provider);
  const saved = req.session.connectorState;
  if (!c || !saved || saved.provider !== req.params.provider || saved.state !== req.query.state) {
    return res.redirect('/?connect=failed');
  }
  delete req.session.connectorState;
  try {
    const redirectUri = `${config.appUrl}/api/connectors/${req.params.provider}/callback`;
    const { accessToken, meta } = await c.exchange(req.query.code, redirectUri);
    await db.query(
      `INSERT INTO connectors (user_id, provider, access_token, meta) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, provider) DO UPDATE SET access_token = EXCLUDED.access_token, meta = EXCLUDED.meta, created_at = NOW()`,
      [req.user.id, req.params.provider, accessToken, meta || {}]
    );
    res.redirect('/?connect=ok');
  } catch (e) {
    console.error('[connector] exchange failed:', e.message);
    res.redirect('/?connect=failed');
  }
});

app.post('/api/connectors/:provider/disconnect', requireUser, async (req, res, next) => {
  try {
    await db.query('DELETE FROM connectors WHERE user_id = $1 AND provider = $2', [req.user.id, req.params.provider]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ─────────────────────────────────────────────────────────────
// Conversation routes
// ─────────────────────────────────────────────────────────────
app.get('/api/conversations', requireUser, async (req, res, next) => {
  try {
    const { rows } = await db.query(
      'SELECT id, title, updated_at FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 100',
      [req.user.id]
    );
    res.json(rows);
  } catch (e) { next(e); }
});

app.get('/api/conversations/:id', requireUser, async (req, res, next) => {
  try {
    const conv = await db.query('SELECT * FROM conversations WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
    if (!conv.rows[0]) return res.status(404).json({ error: 'Not found' });
    const msgs = await db.query(
      `SELECT id, role, content, created_at FROM messages
        WHERE conversation_id = $1 AND role <> 'system' ORDER BY created_at`,
      [req.params.id]
    );
    res.json({ conversation: conv.rows[0], messages: msgs.rows });
  } catch (e) { next(e); }
});

app.delete('/api/conversations/:id', requireUser, async (req, res, next) => {
  try {
    await db.query('DELETE FROM conversations WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ─────────────────────────────────────────────────────────────
// Chat (streaming via Server-Sent Events). The AI provider is called
// server-side; the browser only ever sees the branded model name.
// body: { conversationId?, message, model?, systemPrompt? }
// ─────────────────────────────────────────────────────────────
const BASE_SYSTEM =
  'You are RishiAI, a helpful AI assistant. You may have tools available ' +
  '(clock, web search, the user\'s connected GitHub/Stripe). Use them when they ' +
  'help answer accurately — e.g. search the web for current facts, or use the ' +
  'clock for the current time — and otherwise just answer directly. When you produce ' +
  'a complete, self-contained document, web page, or code file (especially HTML or SVG), ' +
  'put it in a single fenced code block with a correct language tag (e.g. ```html) ' +
  'so the interface can render it as a live, previewable artifact. Keep prose outside the code block.';

app.post('/api/chat', requireUser, async (req, res, next) => {
  const { message, model, systemPrompt } = req.body || {};
  let { conversationId } = req.body || {};
  if (!message || !message.trim()) return res.status(400).json({ error: 'Empty message' });

  const gate = await quota.checkQuota(req.user);
  if (!gate.allowed) {
    return res.status(429).json({ error: gate.reason, resetAt: gate.resetAt, tier: req.user.tier });
  }

  // Enforce plan access: e.g. RishiAI Max is Max-plan only.
  if (!config.ai.canUse(model, req.user.tier)) {
    return res.status(403).json({ error: 'That model isn’t available on your current plan. Upgrade to use it.' });
  }
  // Map the public brand id (e.g. "rishiai-fast") to the real provider model.
  const realModel = config.ai.resolve(model);

  try {
    if (!conversationId) {
      const title = message.trim().slice(0, 60);
      const { rows } = await db.query(
        'INSERT INTO conversations (user_id, title) VALUES ($1, $2) RETURNING id',
        [req.user.id, title]
      );
      conversationId = rows[0].id;
    } else {
      const own = await db.query('SELECT id FROM conversations WHERE id = $1 AND user_id = $2', [conversationId, req.user.id]);
      if (!own.rows[0]) return res.status(404).json({ error: 'Conversation not found' });
    }

    await db.query('INSERT INTO messages (conversation_id, role, content) VALUES ($1, $2, $3)', [
      conversationId, 'user', message,
    ]);
    await quota.recordMessage(req.user.id);

    const history = await db.query(
      `SELECT role, content FROM messages WHERE conversation_id = $1 AND role <> 'system'
        ORDER BY created_at DESC LIMIT 20`,
      [conversationId]
    );
    const ordered = history.rows.reverse();
    const apiMessages = [{ role: 'system', content: [BASE_SYSTEM, (systemPrompt || '').trim()].filter(Boolean).join('\n\n') }];
    for (const m of ordered) apiMessages.push({ role: m.role, content: m.content });

    if (!config.ai.apiKey) {
      return res.status(500).json({ error: 'AI is not configured yet (missing AI_API_KEY).' });
    }

    // Which tools this user can use this turn (their own connected accounts).
    const conns = req.user.is_guest ? { connected: [], tokens: {} } : await getUserConnections(req.user.id);
    const toolCtx = { user: req.user, connected: conns.connected, tokens: conns.tokens };
    const requestedTools = Array.isArray(req.body.tools) ? req.body.tools : null; // null = all available
    const toolSpecs = tools.specsFor(toolCtx, requestedTools);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders && res.flushHeaders();
    res.write(`event: meta\ndata: ${JSON.stringify({ conversationId })}\n\n`);

    // Anthropic → native Messages API (streams real thinking). Others → OpenAI-compatible.
    const streamer = /anthropic\.com/i.test(config.ai.baseUrl) ? streamNative : streamCompat;
    let full;
    try {
      full = await streamer({
        realModel, apiMessages, toolSpecs, toolCtx, res,
        baseUrl: config.ai.baseUrl, apiKey: config.ai.apiKey,
        reasoning: config.ai.reasoningEffort, workspaceId: config.ai.workspaceId,
      });
    } catch (e) {
      if (e && e.message === 'STREAM_ENDED') return; // error already streamed + ended
      throw e;
    }

    await db.query('INSERT INTO messages (conversation_id, role, content) VALUES ($1, $2, $3)', [
      conversationId, 'assistant', full,
    ]);
    await db.query('UPDATE conversations SET updated_at = NOW() WHERE id = $1', [conversationId]);

    res.write(`event: done\ndata: ${JSON.stringify({ conversationId })}\n\n`);
    res.end();
  } catch (e) {
    console.error('[chat] error', e);
    if (!res.headersSent) return next(e);
    res.write(`event: error\ndata: ${JSON.stringify({ error: 'Server error during generation.' })}\n\n`);
    res.end();
  }
});

// OpenAI-compatible streaming tool loop (for non-Anthropic providers).
async function streamCompat(p) {
  const { realModel, apiMessages, toolSpecs, toolCtx, res, baseUrl, apiKey, reasoning, workspaceId } = p;
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` };
  if (workspaceId) headers['anthropic-workspace-id'] = workspaceId;
  const convo = apiMessages.slice();
  let full = '';
  let step = 0;
  const MAX_STEPS = 6;
  while (step++ < MAX_STEPS) {
    const body = { model: realModel, messages: convo, stream: true, max_tokens: 8192 };
    if (toolSpecs.length) { body.tools = toolSpecs; body.tool_choice = 'auto'; }
    if (reasoning) body.reasoning_effort = reasoning;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 90000);
    let r;
    try { r = await fetch(`${baseUrl}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal: ac.signal }); }
    catch (e) { clearTimeout(timer); res.write(`event: error\ndata: ${JSON.stringify({ error: 'The AI service did not respond in time. Please try again.' })}\n\n`); res.end(); throw new Error('STREAM_ENDED'); }
    if (!r.ok || !r.body) { clearTimeout(timer); const t = await r.text().catch(() => ''); console.error('[ai] compat error', r.status, t.slice(0, 300)); res.write(`event: error\ndata: ${JSON.stringify({ error: 'AI service error (' + r.status + ').' })}\n\n`); res.end(); throw new Error('STREAM_ENDED'); }
    const reader = r.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let stepContent = ''; const toolAcc = {};
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n'); buffer = lines.pop();
      for (const line of lines) {
        const t = line.trim(); if (!t.startsWith('data:')) continue;
        const data = t.slice(5).trim(); if (data === '[DONE]') continue;
        let json; try { json = JSON.parse(data); } catch (_) { continue; }
        const choice = json.choices && json.choices[0]; if (!choice) continue;
        const delta = choice.delta || {};
        const rtext = delta.reasoning_content || delta.reasoning;
        if (rtext) res.write(`event: reasoning\ndata: ${JSON.stringify({ text: rtext })}\n\n`);
        if (delta.content) { stepContent += delta.content; full += delta.content; res.write(`event: delta\ndata: ${JSON.stringify({ text: delta.content })}\n\n`); }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const i = tc.index != null ? tc.index : 0;
            if (!toolAcc[i]) toolAcc[i] = { id: tc.id || ('call_' + i), name: '', arguments: '' };
            if (tc.id) toolAcc[i].id = tc.id;
            if (tc.function && tc.function.name) toolAcc[i].name += tc.function.name;
            if (tc.function && tc.function.arguments) toolAcc[i].arguments += tc.function.arguments;
          }
        }
      }
    }
    clearTimeout(timer);
    const calls = Object.values(toolAcc);
    if (calls.length) {
      convo.push({ role: 'assistant', content: stepContent || null, tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } })) });
      for (const c of calls) {
        res.write(`event: tool\ndata: ${JSON.stringify({ name: c.name, status: 'running' })}\n\n`);
        let result; try { result = await tools.run(c.name, JSON.parse(c.arguments || '{}'), toolCtx); } catch (e) { result = { error: String(e.message || e) }; }
        res.write(`event: tool\ndata: ${JSON.stringify({ name: c.name, status: 'done' })}\n\n`);
        convo.push({ role: 'tool', tool_call_id: c.id, content: typeof result === 'string' ? result : JSON.stringify(result) });
      }
      continue;
    }
    break;
  }
  return full;
}

// Anthropic native Messages API streaming tool loop — streams real thinking.
async function streamNative(p) {
  const { realModel, apiMessages, toolSpecs, toolCtx, res, baseUrl, apiKey, reasoning, workspaceId } = p;
  const headers = { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
  if (workspaceId) headers['anthropic-workspace-id'] = workspaceId;
  const url = `${baseUrl.replace(/\/v1\/?$/, '')}/v1/messages`;
  const systemText = apiMessages[0] && apiMessages[0].role === 'system' ? apiMessages[0].content : '';
  const convo = apiMessages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
  const nativeTools = toolSpecs.map((s) => ({ name: s.function.name, description: s.function.description, input_schema: s.function.parameters || { type: 'object', properties: {} } }));
  const budgetMap = { low: 1024, medium: 4000, high: 10000 };
  const thinkingOn = Boolean(reasoning);
  const budget = budgetMap[reasoning] || 4000;
  // Thinking is capped at `budget`; keep generous room on top for the answer.
  const maxTokens = thinkingOn ? budget + 8192 : 8192;
  let full = '';
  let step = 0;
  const MAX_STEPS = 6;
  while (step++ < MAX_STEPS) {
    const body = { model: realModel, max_tokens: maxTokens, system: systemText, messages: convo, stream: true };
    if (nativeTools.length) { body.tools = nativeTools; body.tool_choice = { type: 'auto' }; }
    if (thinkingOn) body.thinking = { type: 'enabled', budget_tokens: budget };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 90000);
    console.log('[ai-native] request', JSON.stringify({ model: realModel, tools: nativeTools.length, thinking: thinkingOn }));
    let r;
    try { r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ac.signal }); }
    catch (e) { clearTimeout(timer); console.error('[ai-native] fetch failed', e && e.message); res.write(`event: error\ndata: ${JSON.stringify({ error: 'The AI service did not respond in time. Please try again.' })}\n\n`); res.end(); throw new Error('STREAM_ENDED'); }
    if (!r.ok || !r.body) { clearTimeout(timer); const t = await r.text().catch(() => ''); console.error('[ai-native] error', r.status, t.slice(0, 400)); res.write(`event: error\ndata: ${JSON.stringify({ error: 'AI service error (' + r.status + ').' })}\n\n`); res.end(); throw new Error('STREAM_ENDED'); }
    const reader = r.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
    const blocks = {}; let stopReason = null;
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n'); buffer = lines.pop();
      for (const line of lines) {
        const t = line.trim(); if (!t.startsWith('data:')) continue;
        const data = t.slice(5).trim(); if (!data) continue;
        let json; try { json = JSON.parse(data); } catch (_) { continue; }
        const type = json.type;
        if (type === 'content_block_start') {
          const cb = json.content_block || {};
          blocks[json.index] = cb.type === 'thinking' ? { type: 'thinking', thinking: '', signature: '' }
            : cb.type === 'text' ? { type: 'text', text: '' }
            : cb.type === 'tool_use' ? { type: 'tool_use', id: cb.id, name: cb.name, inputJson: '' }
            : { type: cb.type };
        } else if (type === 'content_block_delta') {
          const d = json.delta || {}; const b = blocks[json.index] || {};
          if (d.type === 'thinking_delta') { b.thinking = (b.thinking || '') + d.thinking; res.write(`event: reasoning\ndata: ${JSON.stringify({ text: d.thinking })}\n\n`); }
          else if (d.type === 'signature_delta') { b.signature = d.signature; }
          else if (d.type === 'text_delta') { b.text = (b.text || '') + d.text; full += d.text; res.write(`event: delta\ndata: ${JSON.stringify({ text: d.text })}\n\n`); }
          else if (d.type === 'input_json_delta') { b.inputJson = (b.inputJson || '') + d.partial_json; }
        } else if (type === 'message_delta') {
          if (json.delta && json.delta.stop_reason) stopReason = json.delta.stop_reason;
        } else if (type === 'error') {
          clearTimeout(timer); console.error('[ai-native] stream error', JSON.stringify(json.error || {}));
          res.write(`event: error\ndata: ${JSON.stringify({ error: (json.error && json.error.message) || 'AI error.' })}\n\n`); res.end(); throw new Error('STREAM_ENDED');
        }
      }
    }
    clearTimeout(timer);
    const ordered = Object.keys(blocks).map(Number).sort((a, b) => a - b).map((i) => blocks[i]);
    const toolUses = ordered.filter((b) => b.type === 'tool_use');
    console.log('[ai-native] step', step, 'stop', stopReason, 'textLen', full.length, 'thinking', ordered.some((b) => b.type === 'thinking'), 'tools', toolUses.length);
    if (stopReason === 'tool_use' && toolUses.length) {
      const assistantContent = ordered.map((b) => {
        if (b.type === 'thinking') return { type: 'thinking', thinking: b.thinking, signature: b.signature };
        if (b.type === 'text') return { type: 'text', text: b.text };
        if (b.type === 'tool_use') { let input = {}; try { input = JSON.parse(b.inputJson || '{}'); } catch (_) {} return { type: 'tool_use', id: b.id, name: b.name, input }; }
        return null;
      }).filter(Boolean);
      convo.push({ role: 'assistant', content: assistantContent });
      const toolResults = [];
      for (const tu of toolUses) {
        res.write(`event: tool\ndata: ${JSON.stringify({ name: tu.name, status: 'running' })}\n\n`);
        let input = {}; try { input = JSON.parse(tu.inputJson || '{}'); } catch (_) {}
        let result; try { result = await tools.run(tu.name, input, toolCtx); } catch (e) { result = { error: String(e.message || e) }; }
        res.write(`event: tool\ndata: ${JSON.stringify({ name: tu.name, status: 'done' })}\n\n`);
        toolResults.push({ type: 'tool_result', tool_use_id: tu.id, content: typeof result === 'string' ? result : JSON.stringify(result) });
      }
      convo.push({ role: 'user', content: toolResults });
      continue;
    }
    break;
  }
  return full;
}

// ─────────────────────────────────────────────────────────────
// Admin — manage users' plans (admins only)
// ─────────────────────────────────────────────────────────────
app.get('/api/admin/users', requireAdmin, async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT id, email, name, tier, is_guest, created_at FROM users ORDER BY created_at DESC LIMIT 500`
    );
    const out = rows.map((u) => ({
      ...u,
      isAdmin: config.isAdmin(u.email),
      locked: config.isFreeMax(u.email), // permanent Max, can't be demoted here
    }));
    res.json(out);
  } catch (e) { next(e); }
});

app.post('/api/admin/set-tier', requireAdmin, async (req, res, next) => {
  const { userId, tier } = req.body || {};
  if (!['free', 'pro', 'max'].includes(tier)) return res.status(400).json({ error: 'Invalid tier' });
  if (!userId) return res.status(400).json({ error: 'Missing userId' });
  try {
    const { rows } = await db.query('SELECT email FROM users WHERE id = $1', [userId]);
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });
    if (config.isFreeMax(rows[0].email) && tier !== 'max') {
      return res.status(400).json({ error: 'That account is a permanent Max account and can’t be downgraded.' });
    }
    await db.query('UPDATE users SET tier = $1 WHERE id = $2', [tier, userId]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ─────────────────────────────────────────────────────────────
// Billing (Stripe)
// ─────────────────────────────────────────────────────────────
app.post('/api/billing/checkout', requireUser, async (req, res, next) => {
  if (!stripe) return res.status(400).json({ error: 'Billing not configured' });
  const { tier } = req.body || {};
  const priceId = config.stripe.prices[tier];
  if (!priceId) return res.status(400).json({ error: 'Unknown tier' });
  if (req.user.is_guest) return res.status(400).json({ error: 'Sign in with Google before subscribing.' });

  try {
    const sessionObj = await stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      client_reference_id: String(req.user.id),
      customer_email: req.user.email || undefined,
      metadata: { tier, userId: String(req.user.id) },
      success_url: `${config.appUrl}/?checkout=success`,
      cancel_url: `${config.appUrl}/?checkout=cancel`,
    });
    res.json({ url: sessionObj.url });
  } catch (e) { next(e); }
});

app.post('/api/billing/portal', requireUser, async (req, res, next) => {
  if (!stripe) return res.status(400).json({ error: 'Billing not configured' });
  if (!req.user.stripe_customer_id) return res.status(400).json({ error: 'No subscription found' });
  try {
    const portal = await stripe.billingPortal.sessions.create({
      customer: req.user.stripe_customer_id,
      return_url: config.appUrl,
    });
    res.json({ url: portal.url });
  } catch (e) { next(e); }
});

// ── Static frontend ──
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((err, req, res, next) => {
  console.error('[error]', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Internal server error' });
});

// ── Boot ──
db.init()
  .then(() => {
    app.listen(config.port, () => console.log(`[server] listening on ${config.port} (${config.appUrl})`));
  })
  .catch((err) => {
    console.error('[server] failed to init database:', err);
    process.exit(1);
  });
