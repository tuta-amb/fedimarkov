/* fedimarkov - UI + fedi fetching layer. */
import { MarkovChain, cleanText } from './markov.js?v=6';

const $ = (id) => document.getElementById(id);
const input = $('handle');
const fetchBtn = $('fetch');
const stopBtn = $('stop');
const resetBtn = $('reset');
const statusEl = $('status');
const errorEl = $('error');
const feedEl = $('feed');
const statsEl = $('stats');
const profileEl = $('profile');
const sentinelEl = $('sentinel');

let abort = false;
let chain = null;
let postsUsed = 0;
let profile = null;

// ---------- handle parsing ----------

function parseHandle(raw) {
  let s = raw.trim();
  if (!s) throw new Error('enter a handle like @user@instance.tld or a profile URL');
  if (/^https?:\/\//i.test(s)) {
    const u = new URL(s);
    const m = u.pathname.match(/^\/@([A-Za-z0-9_.-]+)(?:@([A-Za-z0-9_.:-]+))?\/?$/);
    if (m) {
      // Mastodon/Misskey style: /@user on the instance; /@user@other = remote view
      return { host: (m[2] || u.host).toLowerCase(), user: m[1] };
    }
    const mu = u.pathname.match(/^\/users\/([A-Za-z0-9_.-]+)\/?$/);
    if (mu) return { host: u.host.toLowerCase(), user: mu[1] };
    throw new Error('could not parse that profile URL - use @user@instance.tld');
  }
  s = s.replace(/^@/, '');
  const parts = s.split('@');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error('handle must look like user@instance.tld');
  }
  return { host: parts[1].toLowerCase(), user: parts[0] };
}

// ---------- http helpers ----------

async function fetchJson(url, opts) {
  const res = await fetch(url, opts);
  if (res.status === 429) {
    const wait = Math.min(30000, parseInt(res.headers.get('Retry-After') || '5', 10) * 1000);
    setStatus(`rate limited, waiting ${Math.round(wait / 1000)}s...`);
    await sleep(wait);
    const retry = await fetch(url, opts);
    if (!retry.ok) throw new Error(`${url} -> HTTP ${retry.status} after rate-limit retry`);
    return retry.json();
  }
  if (!res.ok) {
    const err = new Error(`${url} -> HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function detectSoftware(host) {
  try {
    const well = await fetchJson(`https://${host}/.well-known/nodeinfo`);
    const link = (well.links || []).find((l) => /nodeinfo.*2\.[01]$/.test(l.rel || ''));
    if (link) {
      const ni = await fetchJson(link.href);
      const name = ((ni.software && ni.software.name) || '').toLowerCase();
      if (name) return name;
    }
  } catch (e) { /* fall through to probing */ }
  // Probe: mastodon lookup first, then misskey users/show.
  try {
    await fetchJson(`https://${host}/api/v1/instance`);
    return 'mastodon-compatible';
  } catch (e) { /* not mastodon-ish */ }
  try {
    await fetchJson(`https://${host}/api/meta`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    return 'misskey-compatible';
  } catch (e) { /* not misskey-ish */ }
  return 'unknown';
}

const MISSKEY_FAMILY = ['misskey', 'sharkey', 'firefish', 'iceshrimp', 'catodon', 'cherrypick', 'foundkey', 'meisskey', 'tanuki'];

// ---------- mastodon-compatible ----------

async function mastodonFetch(host, user, opts) {
  const acct = await fetchJson(`https://${host}/api/v1/accounts/lookup?acct=${encodeURIComponent(user)}`);
  const profile = {
    name: acct.display_name || acct.username,
    handle: '@' + (acct.acct.includes('@') ? acct.acct : `${acct.acct}@${host}`),
    avatar: acct.avatar || '',
    url: acct.url || `https://${host}/@${acct.username}`,
    posts: acct.statuses_count,
    following: acct.following_count,
    followers: acct.followers_count,
  };
  const texts = [];
  let url = `https://${host}/api/v1/accounts/${acct.id}/statuses?limit=40` +
    `&exclude_reblogs=true&exclude_replies=${opts.includeReplies ? 'false' : 'true'}`;
  while (url && !abort) {
    if (opts.maxPosts && texts.length >= opts.maxPosts) break;
    const page = await fetchJson(url);
    if (!Array.isArray(page) || page.length === 0) break;
    for (const st of page) {
      const t = htmlToText(st.content || '');
      if (t) texts.push(t);
    }
    setStatus(`fetched ${texts.length} posts (mastodon api)...`);
    url = page.length === 40
      ? `https://${host}/api/v1/accounts/${acct.id}/statuses?limit=40` +
        `&exclude_reblogs=true&exclude_replies=${opts.includeReplies ? 'false' : 'true'}` +
        `&max_id=${page[page.length - 1].id}`
      : null;
    await sleep(120);
  }
  return { texts, profile };
}

function htmlToText(html) {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  const doc = new DOMParser().parseFromString(withBreaks, 'text/html');
  return doc.documentElement.textContent || '';
}

// ---------- misskey-compatible ----------

async function misskeyFetch(host, user, opts) {
  const u = await fetchJson(`https://${host}/api/users/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user, host: null }),
  });
  if (!u || !u.id) throw new Error('user not found on that instance');
  const profile = {
    name: u.name || u.username,
    handle: `@${u.username}@${u.host || host}`,
    avatar: u.avatarUrl || '',
    url: `https://${host}/@${u.username}`,
    posts: u.notesCount,
    following: u.followingCount,
    followers: u.followersCount,
  };
  const texts = [];
  let untilId = null;
  while (!abort) {
    if (opts.maxPosts && texts.length >= opts.maxPosts) break;
    const body = {
      userId: u.id,
      limit: 100,
      withRenotes: false,
      withReplies: !!opts.includeReplies,
      withChannelNotes: false,
      withFiles: false,
    };
    if (untilId) body.untilId = untilId;
    const page = await fetchJson(`https://${host}/api/users/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!Array.isArray(page) || page.length === 0) break;
    for (const n of page) {
      // Keep own notes and quote-renotes (renoteId + own text); drop pure boosts.
      if (typeof n.text === 'string' && n.text.trim()) texts.push(n.text);
    }
    setStatus(`fetched ${texts.length} notes (misskey api)...`);
    if (page.length < 100) break;
    untilId = page[page.length - 1].id;
    await sleep(120);
  }
  return { texts, profile };
}

// ---------- UI ----------

function setStatus(msg) { statusEl.textContent = msg; }
function setError(msg) {
  errorEl.textContent = msg || '';
  errorEl.hidden = !msg;
}
function setBusy(b) {
  fetchBtn.disabled = b;
  stopBtn.hidden = !b;
  input.disabled = b;
}

const fmtCount = (n) => (typeof n === 'number' ? n.toLocaleString() : '?');

function renderProfile() {
  if (!profile) {
    profileEl.hidden = true;
    return;
  }
  const img = $('pavatar');
  img.hidden = !profile.avatar;
  if (profile.avatar) {
    img.onerror = () => { img.hidden = true; };
    img.src = profile.avatar;
  }
  const nameA = $('pname');
  nameA.textContent = profile.name;
  nameA.href = profile.url;
  $('phandle').textContent = profile.handle;
  $('pstats').textContent =
    `${fmtCount(profile.posts)} posts · ${fmtCount(profile.following)} following · ${fmtCount(profile.followers)} followers`;
  profileEl.hidden = false;
}

async function run() {
  abort = false;
  setError('');
  clearFeed();
  statsEl.textContent = '';
  chain = null;
  profile = null;
  renderProfile();
  let target;
  try {
    target = parseHandle(input.value);
  } catch (e) {
    setError(e.message);
    return;
  }
  setBusy(true);
  try {
    const opts = {
      includeReplies: $('replies').checked,
      maxPosts: parseInt($('maxposts').value, 10) || 0,
    };
    setStatus(`detecting software on ${target.host}...`);
    const software = await detectSoftware(target.host);
    setStatus(`${target.host} runs ${software}, fetching @${target.user}...`);
    let result;
    if (MISSKEY_FAMILY.includes(software) || software === 'misskey-compatible') {
      result = await misskeyFetch(target.host, target.user, opts);
    } else if (software !== 'unknown') {
      result = await mastodonFetch(target.host, target.user, opts);
    } else {
      throw new Error(`don't know how to talk to ${target.host} (no mastodon or misskey api)`);
    }
    if (result.texts.length === 0) {
      setStatus('done');
      setError(`no usable posts found for @${target.user}@${target.host} (private, empty, or all boosts?)`);
      return;
    }
    profile = result.profile;
    renderProfile();
    const order = parseInt($('order').value, 10) || 2;
    const cleanOpts = { urls: $('stripurls').checked, mentions: $('stripmentions').checked, mfm: true };
    chain = new MarkovChain(order, {
      dedupe: $('dedupe').checked,
      minWords: parseInt($('minwords').value, 10) || 0,
    });
    for (const t of result.texts) {
      const c = cleanText(t, cleanOpts);
      if (c) chain.addPost(c);
    }
    postsUsed = chain.postCount;
    setStatus(`done - trained on ${postsUsed.toLocaleString()} posts`);
    statsEl.textContent =
      `${postsUsed.toLocaleString()} posts · ${chain.wordCount.toLocaleString()} words · ` +
      `${chain.stateCount.toLocaleString()} states · order ${chain.order}`;
    resetFeed();
  } catch (e) {
    setStatus('failed');
    setError(e.message + ' - if this is a CORS error, the instance blocks browser access');
  } finally {
    setBusy(false);
  }
}

// ---------- feed ----------

const FEED_BATCH = 20;

function clearFeed() {
  feedEl.textContent = '';
  resetBtn.disabled = true;
}

function avatarEl(cls) {
  const img = document.createElement('img');
  img.className = cls;
  img.alt = '';
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  if (profile && profile.avatar) {
    img.onerror = () => { img.hidden = true; };
    img.src = profile.avatar;
  } else {
    img.hidden = true;
  }
  return img;
}

function makeNoteEl(text) {
  const card = document.createElement('article');
  card.className = 'note-card';

  const head = document.createElement('header');
  head.className = 'note-head';
  head.appendChild(avatarEl('note-avatar'));
  const who = document.createElement('div');
  who.className = 'note-who';
  const name = document.createElement('span');
  name.className = 'note-name';
  name.textContent = profile ? profile.name : '';
  const handle = document.createElement('span');
  handle.className = 'note-handle';
  handle.textContent = profile ? profile.handle : '';
  who.appendChild(name);
  who.appendChild(handle);
  head.appendChild(who);

  const body = document.createElement('div');
  body.className = 'note-text';
  body.textContent = text;

  const actions = document.createElement('footer');
  actions.className = 'note-actions';
  const btn = document.createElement('button');
  btn.className = 'note-copy';
  btn.textContent = 'copy';
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'copied';
      setTimeout(() => { btn.textContent = 'copy'; }, 1200);
    } catch (err) { /* clipboard blocked; user can select text */ }
  });
  actions.appendChild(btn);

  card.appendChild(head);
  card.appendChild(body);
  card.appendChild(actions);
  return card;
}

function appendNotes(count) {
  if (!chain) return;
  const genOpts = {
    shape: $('realshape').checked ? 'real' : 'pad',
    temperature: parseFloat($('temp').value) || 1,
    topK: parseInt($('topk').value, 10) || 0,
    maxWords: parseInt($('maxwords').value, 10) || 0,
  };
  const frag = document.createDocumentFragment();
  let added = 0;
  for (let i = 0; i < count; i++) {
    const note = chain.generate(genOpts.maxWords, null, genOpts);
    if (!note) break;
    frag.appendChild(makeNoteEl(note));
    added++;
  }
  if (added) {
    feedEl.appendChild(frag);
    resetBtn.disabled = false;
  }
}

// Reset = clear the feed and deal a fresh batch.
function resetFeed() {
  clearFeed();
  appendNotes(FEED_BATCH);
}

// Infinite scroll: a sentinel after the feed deals more notes when it nears
// the viewport. The window scrolls, so the feed is the page.
const io = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting && chain && feedEl.childElementCount) appendNotes(10);
  }
}, { rootMargin: '600px' });
io.observe(sentinelEl);

fetchBtn.addEventListener('click', run);
stopBtn.addEventListener('click', () => { abort = true; setStatus('stopping after current page...'); });
resetBtn.addEventListener('click', resetFeed);
input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !fetchBtn.disabled) run(); });
