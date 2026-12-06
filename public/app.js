// ── State ──
let me = null;
let currentConversationId = null;
let currentModel = null;
let systemPrompt = localStorage.getItem('systemPrompt') || '';
let abortController = null;

// Connectors (per-user account links) and plugins (tools) state.
let myConnectors = [];
let myPlugins = [];
const pluginLabels = {};

const $ = (id) => document.getElementById(id);

// Enabled tool names to send with each chat (default: all available).
function getEnabledTools() {
  const names = myPlugins.map((p) => p.name);
  let disabled = [];
  try { disabled = JSON.parse(localStorage.getItem('disabledTools') || '[]'); } catch (_) {}
  return names.filter((n) => !disabled.includes(n));
}
function setToolEnabled(name, on) {
  let disabled = [];
  try { disabled = JSON.parse(localStorage.getItem('disabledTools') || '[]'); } catch (_) {}
  disabled = disabled.filter((n) => n !== name);
  if (!on) disabled.push(name);
  localStorage.setItem('disabledTools', JSON.stringify(disabled));
}

marked.setOptions({
  breaks: true,
  highlight: (code, lang) => {
    try {
      if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang }).value;
      return hljs.highlightAuto(code).value;
    } catch (_) { return code; }
  },
});

function renderMarkdown(text) {
  return DOMPurify.sanitize(marked.parse(text || ''));
}

// ── Theme ──
function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  localStorage.setItem('theme', t);
}
applyTheme(localStorage.getItem('theme') || 'light');
$('btn-theme').onclick = () => {
  const cur = document.documentElement.getAttribute('data-theme');
  applyTheme(cur === 'dark' ? 'light' : 'dark');
};

// ── Boot ──
async function boot() {
  const res = await fetch('/api/me');
  const data = await res.json();
  if (!data.user) {
    $('auth-screen').classList.remove('hidden');
    $('app').classList.add('hidden');
    $('btn-google').style.display = data.googleEnabled ? '' : 'none';
    return;
  }
  me = data.user;
  currentModel = data.defaultModel;
  $('auth-screen').classList.add('hidden');
  $('app').classList.remove('hidden');

  // Model picker — branded names only (RishiAI Fast / RishiAI Pro).
  const sel = $('model-select');
  sel.innerHTML = '';
  (data.models || []).forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.locked ? `${m.label} 🔒 ${m.requiresTier}` : m.label;
    if (m.locked) opt.disabled = true;
    if (m.id === currentModel && !m.locked) opt.selected = true;
    sel.appendChild(opt);
  });
  sel.onchange = () => { currentModel = sel.value; };

  $('user-name').textContent = me.name + (me.email ? ` · ${me.email}` : '');
  renderQuota(data.quota);
  if (me.isAdmin) $('btn-admin').classList.remove('hidden');

  myConnectors = data.connectors || [];
  myPlugins = data.plugins || [];
  myPlugins.forEach((p) => { pluginLabels[p.name] = p.label; });

  // Feedback after an OAuth connect round-trip.
  const params = new URLSearchParams(location.search);
  if (params.get('connect') === 'ok') showBanner('Account connected. ✓');
  else if (params.get('connect') === 'failed') showBanner('Could not connect that account — please try again.');
  if (params.has('connect')) history.replaceState({}, '', '/');

  await loadConversations();
}

function renderQuota(q) {
  $('plan-badge').textContent = (q.tier || 'free').toUpperCase();
  let text = '';
  if (q.tier === 'free') {
    text = `${q.messagesUsed || 0}/${q.messagesLimit} messages today`;
    if (!q.allowed && q.reason) text = q.reason;
  } else if (q.tier === 'pro') {
    text = q.allowed ? 'Pro · available until 6pm SGT' : (q.reason || 'Closed until midnight SGT');
  } else if (q.tier === 'max') {
    text = 'Max · unlimited';
  }
  $('quota').textContent = text;
  $('btn-upgrade').style.display = q.tier === 'max' ? 'none' : '';
}

// ── Auth actions ──
$('btn-guest').onclick = async () => {
  await fetch('/api/auth/guest', { method: 'POST' });
  boot();
};
$('btn-google').onclick = () => { window.location.href = '/api/auth/google'; };
$('btn-logout').onclick = async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  location.reload();
};

// ── Conversations ──
async function loadConversations() {
  const res = await fetch('/api/conversations');
  const list = await res.json();
  const el = $('conv-list');
  el.innerHTML = '';
  list.forEach((c) => {
    const item = document.createElement('div');
    item.className = 'conv-item' + (c.id == currentConversationId ? ' active' : '');
    item.innerHTML = `<span>${escapeHtml(c.title)}</span><span class="del" title="Delete">✕</span>`;
    item.querySelector('span').onclick = () => openConversation(c.id);
    item.onclick = (e) => { if (!e.target.classList.contains('del')) openConversation(c.id); };
    item.querySelector('.del').onclick = async (e) => {
      e.stopPropagation();
      await fetch(`/api/conversations/${c.id}`, { method: 'DELETE' });
      if (c.id == currentConversationId) newChat();
      loadConversations();
    };
    el.appendChild(item);
  });
}

async function openConversation(id) {
  currentConversationId = id;
  const res = await fetch(`/api/conversations/${id}`);
  const data = await res.json();
  $('messages').innerHTML = '';
  data.messages.forEach((m) => addMessage(m.role, m.content));
  loadConversations();
  closeSidebar();
}

function newChat() {
  currentConversationId = null;
  $('messages').innerHTML = '';
  const empty = document.createElement('div');
  empty.className = 'empty-state';
  empty.innerHTML = '<div class="logo-dot big"></div><h2>How can I help you today?</h2>';
  $('messages').appendChild(empty);
  loadConversations();
}
$('btn-new').onclick = newChat;

// ── Rendering messages ──
function addMessage(role, content) {
  const empty = $('messages').querySelector('.empty-state');
  if (empty) empty.remove();
  const wrap = document.createElement('div');
  wrap.className = `msg ${role}`;
  wrap.innerHTML = `
    <div class="role">${role === 'user' ? 'You' : 'AI'}</div>
    <div class="body"></div>`;
  const body = wrap.querySelector('.body');
  if (role === 'assistant') {
    body.innerHTML = renderMarkdown(content);
    processArtifacts(body);
    addCopyButton(wrap, () => content);
  } else {
    body.textContent = content;
  }
  $('messages').appendChild(wrap);
  scrollDown();
  return body;
}

function addCopyButton(wrap, getText) {
  const actions = document.createElement('div');
  actions.className = 'msg-actions';
  const copy = document.createElement('button');
  copy.textContent = 'Copy';
  copy.onclick = () => { navigator.clipboard.writeText(getText()); copy.textContent = 'Copied'; setTimeout(() => (copy.textContent = 'Copy'), 1200); };
  actions.appendChild(copy);
  wrap.querySelector('.body').appendChild(actions);
}

function scrollDown() { const m = $('messages'); m.scrollTop = m.scrollHeight; }
function escapeHtml(s) { const d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML; }

// ── Artifacts (Claude-style live preview panel) ──
const artifacts = {};
let artifactSeq = 0;

function processArtifacts(bodyEl) {
  bodyEl.querySelectorAll('pre').forEach((pre) => {
    const codeEl = pre.querySelector('code');
    if (!codeEl) return;
    const code = codeEl.textContent || '';
    const m = (codeEl.className || '').match(/language-([\w-]+)/);
    const lang = m ? m[1].toLowerCase() : '';
    const lines = code.split('\n').length;
    const isWeb = ['html', 'svg', 'xml'].includes(lang) || /^\s*(<!doctype html|<html[\s>]|<svg[\s>])/i.test(code);
    const big = lines >= 15;
    if (!isWeb && !big) return;

    const id = 'a' + (++artifactSeq);
    const kind = isWeb ? 'web' : 'code';
    const title = isWeb ? 'Live preview' : ((lang || 'code') + ' file');
    artifacts[id] = { code, lang, kind, title };

    const card = document.createElement('div');
    card.className = 'artifact-card';
    card.innerHTML = `<span class="art-ic">${kind === 'web' ? '🖼️' : '📄'}</span>` +
      `<span class="art-meta"><b>${escapeHtml(title)}</b><small>${escapeHtml(lang || 'text')} · ${lines} lines</small></span>` +
      `<span class="art-open">Open ›</span>`;
    card.onclick = () => openArtifact(id);
    pre.replaceWith(card);
  });
}

function openArtifact(id) {
  const a = artifacts[id];
  if (!a) return;
  $('artifact-panel').classList.remove('hidden');
  $('artifact-panel').dataset.id = id;
  $('artifact-title').textContent = a.title;

  const codeHost = $('artifact-code').querySelector('code');
  codeHost.className = a.lang ? 'language-' + a.lang : '';
  codeHost.textContent = a.code;
  try { hljs.highlightElement(codeHost); } catch (_) {}

  if (a.kind === 'web') {
    a.errors = []; // fresh error capture each time it runs
    const hasDoc = /<!doctype|<html[\s>]/i.test(a.code);
    const page = hasDoc ? a.code : `<!doctype html><meta charset="utf-8"><body style="margin:0;font-family:sans-serif">${a.code}</body>`;
    $('artifact-frame').srcdoc = injectErrorCapture(page);
    $('tab-preview').style.display = '';
    $('artifact-test').style.display = '';
    setArtifactTab('preview');
  } else {
    $('tab-preview').style.display = 'none';
    $('artifact-test').style.display = 'none';
    setArtifactTab('code');
  }
  closeSidebar();
}

// Wrap artifact HTML so it reports runtime/console errors back to the app.
function injectErrorCapture(html) {
  const script =
    '<' + 'script>(function(){function s(t,m){try{parent.postMessage({__rishiArtifact:1,t:t,m:String(m)},"*");}catch(e){}}' +
    'window.addEventListener("error",function(e){s("error",(e.message||"")+(e.filename?(" @ "+e.filename+":"+e.lineno):""));});' +
    'window.addEventListener("unhandledrejection",function(e){s("error","Unhandled rejection: "+((e.reason&&e.reason.message)||e.reason));});' +
    'var _e=console.error;console.error=function(){s("console",[].join.call(arguments," "));_e.apply(console,arguments);};})();<' + '/script>';
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, script + '</body>');
  if (/<\/html>/i.test(html)) return html.replace(/<\/html>/i, script + '</html>');
  return html + script;
}

// Collect errors the running artifact reports.
window.addEventListener('message', (ev) => {
  const d = ev.data;
  if (!d || !d.__rishiArtifact) return;
  const id = $('artifact-panel').dataset.id;
  if (!id || !artifacts[id]) return;
  artifacts[id].errors = artifacts[id].errors || [];
  if (artifacts[id].errors.length < 30) artifacts[id].errors.push((d.t === 'console' ? 'console.error: ' : '') + d.m);
});

// "Test & fix": send the run result (errors or all-clear) back to the AI.
$('artifact-test').onclick = () => {
  const id = $('artifact-panel').dataset.id;
  const a = artifacts[id];
  if (!a) return;
  const errs = a.errors || [];
  const msg = errs.length
    ? `Test the page you generated ("${a.title}"). Running it in the browser produced these runtime/console errors:\n\n${errs.slice(0, 15).join('\n')}\n\nPlease fix the code and return the corrected, complete HTML in one code block.`
    : `I ran the page you generated ("${a.title}") in the browser and it threw no runtime or console errors. Please review the code for bugs or improvements and return an updated complete HTML if anything needs changing.`;
  input.value = msg;
  input.dispatchEvent(new Event('input'));
  $('composer').requestSubmit();
};

function setArtifactTab(tab) {
  $('artifact-frame').classList.toggle('hidden', tab !== 'preview');
  $('artifact-code').classList.toggle('hidden', tab !== 'code');
  $('tab-preview').classList.toggle('active', tab === 'preview');
  $('tab-code').classList.toggle('active', tab === 'code');
}

$('tab-preview').onclick = () => setArtifactTab('preview');
$('tab-code').onclick = () => setArtifactTab('code');
$('artifact-close').onclick = () => $('artifact-panel').classList.add('hidden');
$('artifact-copy').onclick = () => {
  const a = artifacts[$('artifact-panel').dataset.id];
  if (a) navigator.clipboard.writeText(a.code);
};
$('artifact-download').onclick = () => {
  const a = artifacts[$('artifact-panel').dataset.id];
  if (!a) return;
  const ext = a.kind === 'web' ? 'html' : (a.lang || 'txt');
  const url = URL.createObjectURL(new Blob([a.code], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url; link.download = `artifact.${ext}`; link.click();
  URL.revokeObjectURL(url);
};

// ── Sending ──
const input = $('input');
input.addEventListener('input', () => {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 200) + 'px';
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('composer').requestSubmit(); }
});

$('composer').onsubmit = async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || abortController) return;

  addMessage('user', text);
  input.value = '';
  input.style.height = 'auto';
  $('banner').classList.add('hidden');

  // Build the assistant bubble: a (hidden) reasoning panel + the answer area.
  const emptyState = $('messages').querySelector('.empty-state');
  if (emptyState) emptyState.remove();
  const wrap = document.createElement('div');
  wrap.className = 'msg assistant';
  wrap.innerHTML =
    '<div class="role">AI</div>' +
    '<div class="body">' +
      '<div class="tool-activity hidden"></div>' +
      '<div class="reasoning hidden collapsed">' +
        '<button type="button" class="reasoning-head">💭 Thinking<span class="chev">▾</span></button>' +
        '<div class="reasoning-content"></div>' +
      '</div>' +
      '<div class="answer"><span class="thinking"><span></span><span></span><span></span></span></div>' +
    '</div>';
  $('messages').appendChild(wrap);
  const toolActivityEl = wrap.querySelector('.tool-activity');
  const reasoningEl = wrap.querySelector('.reasoning');
  const reasoningContent = wrap.querySelector('.reasoning-content');
  const answerEl = wrap.querySelector('.answer');
  reasoningEl.querySelector('.reasoning-head').onclick = () => reasoningEl.classList.toggle('collapsed');
  scrollDown();

  let full = '';
  let reasoningText = '';
  let answerStarted = false;

  toggleSending(true);
  abortController = new AbortController();

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: currentConversationId, message: text, model: currentModel, systemPrompt, tools: getEnabledTools() }),
      signal: abortController.signal,
    });

    if (res.status === 429 || res.status === 403) {
      const err = await res.json();
      wrap.remove();
      showBanner(err.error || 'Not available on your plan.');
      await refreshQuota();
      return;
    }
    if (!res.ok || !res.body) {
      let msg = 'Error contacting server.';
      try { const j = await res.json(); if (j.error) msg = j.error; } catch (_) {}
      answerEl.innerHTML = renderMarkdown('⚠️ ' + msg);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop();
      for (const part of parts) {
        const lines = part.split('\n');
        const event = (lines.find((l) => l.startsWith('event:')) || '').slice(6).trim();
        const dataLine = (lines.find((l) => l.startsWith('data:')) || '').slice(5).trim();
        if (!dataLine) continue;
        const payload = JSON.parse(dataLine);
        if (event === 'meta') {
          currentConversationId = payload.conversationId;
        } else if (event === 'tool') {
          toolActivityEl.classList.remove('hidden');
          const label = pluginLabels[payload.name] || payload.name;
          let chip = toolActivityEl.querySelector('[data-tool="' + payload.name + '"]');
          if (!chip) { chip = document.createElement('span'); chip.className = 'tool-chip'; chip.dataset.tool = payload.name; toolActivityEl.appendChild(chip); }
          chip.textContent = (payload.status === 'done' ? '✓ ' : '⏳ ') + label;
          chip.classList.toggle('done', payload.status === 'done');
          scrollDown();
        } else if (event === 'reasoning') {
          reasoningText += payload.text;
          reasoningEl.classList.remove('hidden', 'collapsed'); // show + expand while thinking
          reasoningContent.textContent = reasoningText;
          scrollDown();
        } else if (event === 'delta') {
          if (!answerStarted) {
            answerStarted = true;
            answerEl.innerHTML = '';
            if (reasoningText) reasoningEl.classList.add('collapsed'); // fold thinking once answering
          }
          full += payload.text;
          answerEl.innerHTML = renderMarkdown(full);
          scrollDown();
        } else if (event === 'error') {
          answerEl.innerHTML = renderMarkdown('⚠️ ' + payload.error);
        }
      }
    }

    answerEl.innerHTML = full ? renderMarkdown(full) : '';
    processArtifacts(answerEl);
    if (full) {
      const actions = document.createElement('div');
      actions.className = 'msg-actions';
      const copy = document.createElement('button');
      copy.textContent = 'Copy';
      copy.onclick = () => { navigator.clipboard.writeText(full); copy.textContent = 'Copied'; setTimeout(() => (copy.textContent = 'Copy'), 1200); };
      actions.appendChild(copy);
      answerEl.appendChild(actions);
    }
    await loadConversations();
    await refreshQuota();
  } catch (err) {
    if (err.name === 'AbortError') {
      if (!full) wrap.remove(); // stopped before any text
    } else { answerEl.textContent = 'Connection error.'; }
  } finally {
    toggleSending(false);
    abortController = null;
  }
};

$('btn-stop').onclick = () => { if (abortController) abortController.abort(); };

function toggleSending(sending) {
  $('btn-send').classList.toggle('hidden', sending);
  $('btn-stop').classList.toggle('hidden', !sending);
}

async function refreshQuota() {
  const res = await fetch('/api/me');
  const data = await res.json();
  if (data.quota) renderQuota(data.quota);
}

function showBanner(text) { const b = $('banner'); b.textContent = text; b.classList.remove('hidden'); }

// ── Settings modal ──
$('btn-settings').onclick = () => { $('system-prompt').value = systemPrompt; $('settings-modal').classList.remove('hidden'); };
$('settings-cancel').onclick = () => $('settings-modal').classList.add('hidden');
$('settings-save').onclick = () => {
  systemPrompt = $('system-prompt').value;
  localStorage.setItem('systemPrompt', systemPrompt);
  $('settings-modal').classList.add('hidden');
};

// ── Upgrade modal ──
$('btn-upgrade').onclick = () => $('upgrade-modal').classList.remove('hidden');
$('upgrade-cancel').onclick = () => $('upgrade-modal').classList.add('hidden');
document.querySelectorAll('.plan button[data-tier]').forEach((btn) => {
  btn.onclick = async () => {
    const res = await fetch('/api/billing/checkout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier: btn.dataset.tier }),
    });
    const data = await res.json();
    if (data.url) window.location.href = data.url;
    else alert(data.error || 'Could not start checkout.');
  };
});
$('btn-portal').onclick = async () => {
  const res = await fetch('/api/billing/portal', { method: 'POST' });
  const data = await res.json();
  if (data.url) window.location.href = data.url;
  else alert(data.error || 'No subscription to manage.');
};

// ── Admin modal ──
$('btn-admin').onclick = () => { $('admin-modal').classList.remove('hidden'); loadAdminUsers(); };
$('admin-close').onclick = () => $('admin-modal').classList.add('hidden');

async function loadAdminUsers() {
  const host = $('admin-users');
  host.innerHTML = 'Loading…';
  const res = await fetch('/api/admin/users');
  if (!res.ok) { host.textContent = 'Not authorized.'; return; }
  const users = await res.json();
  host.innerHTML = '';
  users.forEach((u) => {
    const row = document.createElement('div');
    row.className = 'admin-row';
    const name = u.is_guest ? 'Guest' : (u.name || u.email || ('User ' + u.id));
    const tags = [u.isAdmin ? 'admin' : '', u.locked ? 'permanent max' : ''].filter(Boolean).join(' · ');
    row.innerHTML =
      `<div class="au-info"><b>${escapeHtml(name)}</b>` +
      `<small>${escapeHtml(u.email || (u.is_guest ? 'guest account' : '—'))}${tags ? ' · ' : ''}<span class="au-tag">${escapeHtml(tags)}</span></small></div>`;
    const sel = document.createElement('select');
    ['free', 'pro', 'max'].forEach((t) => {
      const o = document.createElement('option');
      o.value = t; o.textContent = t.toUpperCase();
      if (t === u.tier) o.selected = true;
      sel.appendChild(o);
    });
    if (u.locked) sel.disabled = true; // permanent Max accounts can't be changed here
    sel.onchange = async () => {
      sel.disabled = true;
      const r = await fetch('/api/admin/set-tier', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: u.id, tier: sel.value }),
      });
      const d = await r.json().catch(() => ({}));
      sel.disabled = false;
      if (!r.ok) { alert(d.error || 'Could not update.'); loadAdminUsers(); }
    };
    row.appendChild(sel);
    host.appendChild(row);
  });
  if (users.length === 0) host.textContent = 'No users yet.';
}

// ── Connectors & plugins modal ──
$('btn-connectors').onclick = () => { renderConnectors(); renderPlugins(); $('connectors-modal').classList.remove('hidden'); };
$('connectors-close').onclick = () => $('connectors-modal').classList.add('hidden');
$('conn-search').oninput = renderConnectors;

function renderConnectors() {
  const host = $('connectors-list');
  host.innerHTML = '';
  if (!myConnectors.length) { host.innerHTML = '<p class="sub">No account connectors are configured on this server.</p>'; return; }
  const q = ($('conn-search').value || '').trim().toLowerCase();
  // Configured/connected first, then alphabetical; filtered by search.
  const items = myConnectors
    .filter((c) => !q || c.label.toLowerCase().includes(q))
    .sort((a, b) => (Number(b.connected) - Number(a.connected)) || (Number(b.available) - Number(a.available)) || a.label.localeCompare(b.label));
  if (!items.length) { host.innerHTML = '<p class="sub">No matches.</p>'; return; }
  items.forEach((c) => {
    const row = document.createElement('div');
    row.className = 'conn-row';
    const status = !c.available ? '<span class="conn-muted">Not set up on server</span>'
      : c.connected ? '<span class="conn-ok">Connected</span>'
      : '<span class="conn-muted">Not connected</span>';
    row.innerHTML = `<div class="conn-info"><b>${escapeHtml(c.label)}</b> ${status}</div>`;
    const btn = document.createElement('button');
    btn.className = 'btn ' + (c.connected ? 'btn-ghost' : 'btn-primary');
    btn.style.fontSize = '13px'; btn.style.padding = '6px 12px';
    if (me.isGuest) {
      btn.textContent = 'Sign in first'; btn.disabled = true;
    } else if (!c.available) {
      btn.textContent = 'Unavailable'; btn.disabled = true;
    } else if (c.connected) {
      btn.textContent = 'Disconnect';
      btn.onclick = async () => { await fetch(`/api/connectors/${c.id}/disconnect`, { method: 'POST' }); c.connected = false; renderConnectors(); };
    } else {
      btn.textContent = 'Connect';
      btn.onclick = () => { window.location.href = `/api/connectors/${c.id}/connect`; };
    }
    row.appendChild(btn);
    host.appendChild(row);
  });
}

function renderPlugins() {
  const host = $('plugins-list');
  host.innerHTML = '';
  if (!myPlugins.length) { host.innerHTML = '<p class="sub">No plugins available.</p>'; return; }
  const enabled = getEnabledTools();
  myPlugins.forEach((p) => {
    const row = document.createElement('label');
    row.className = 'plugin-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = enabled.includes(p.name);
    cb.onchange = () => setToolEnabled(p.name, cb.checked);
    const span = document.createElement('span');
    span.textContent = p.label;
    row.appendChild(cb); row.appendChild(span);
    host.appendChild(row);
  });
}

// ── Mobile sidebar ──
$('btn-menu').onclick = () => $('sidebar').classList.toggle('open');
function closeSidebar() { $('sidebar').classList.remove('open'); }

boot();
