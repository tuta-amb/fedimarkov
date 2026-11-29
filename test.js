/* fedimarkov smoke test: fetch real notes from a Sharkey instance, train, generate. */
'use strict';
const FM = require('./markov.js');

async function post(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(url + ' -> HTTP ' + res.status);
  return res.json();
}

(async () => {
  const host = 'mk.absturztau.be';
  const u = await post(`https://${host}/api/users/show`, { username: 'stag', host: null });
  console.log('user:', u.username, 'notes:', u.notesCount);

  const texts = [];
  let untilId = null;
  for (let page = 0; page < 5; page++) {
    const body = { userId: u.id, limit: 100, withRenotes: false, withReplies: false, withChannelNotes: false, withFiles: false };
    if (untilId) body.untilId = untilId;
    const notes = await post(`https://${host}/api/users/notes`, body);
    if (!notes.length) break;
    for (const n of notes) if (typeof n.text === 'string' && n.text.trim()) texts.push(n.text);
    untilId = notes[notes.length - 1].id;
  }
  console.log('fetched notes with text:', texts.length);
  if (texts.length < 50) throw new Error('suspiciously few notes');

  // MFM + URL stripping sanity
  const mfmSample = 'hello $[spin.fast world] and $[x2 $[bounce deep]] https://example.com/x';
  const cleaned = FM.cleanText(mfmSample, { urls: true });
  console.log('mfm clean:', JSON.stringify(cleaned));
  if (cleaned.includes('$[') || cleaned.includes('http')) throw new Error('mfm/url strip failed');

  // formatting-leak stripping sanity
  const dirty = '> quoted line\n<center>**bold** and `code`</center> &gt; escaped\n```\nfenced\n```\na < b <3 ~~gone~~';
  const clean2 = FM.cleanText(dirty, { urls: true });
  console.log('markup clean:', JSON.stringify(clean2));
  if (/&gt;/.test(clean2) || clean2.includes('`') ||
      clean2.includes('**') || clean2.includes('~~') || /<\/?(center|b|i|s|u)>/i.test(clean2) ||
      /^[ \t]*>/m.test(clean2)) {
    throw new Error('markup strip failed');
  }
  if (!clean2.includes('a < b <3')) throw new Error('markup strip ate literal text: ' + JSON.stringify(clean2));

  // MFM with comma args, markdown links inside functions, search syntax
  const mfm2 = '$[flip.h,v flipped,] and $[border video: [label](https://example.com/v) <small>replayed with ?[silicate](https://example.com/mod)</small>]';
  const clean3 = FM.cleanText(mfm2, { urls: true });
  console.log('mfm2 clean:', JSON.stringify(clean3));
  if (clean3.includes('$[') || /\[[^\]]*\]\(/.test(clean3) || clean3.includes('?[') || /<\/?small>/i.test(clean3) || clean3.includes('http')) {
    throw new Error('mfm2 strip failed: ' + JSON.stringify(clean3));
  }

  for (const order of [1, 2, 3]) {
    const chain = new FM.MarkovChain(order);
    let used = 0;
    for (const t of texts) {
      const c = FM.cleanText(t, { urls: true });
      if (c) { chain.addPost(c); used++; }
    }
    console.log(`\norder ${order}: ${used} posts, ${chain.wordCount} words, ${chain.stateCount} states`);
    for (let i = 0; i < 5; i++) {
      const g = chain.generate(60);
      if (!g) throw new Error('generate returned null');
      console.log('  >', g.slice(0, 140));
    }
  }
  console.log('\nOK');
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
