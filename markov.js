/* fedimarkov - markov chain text generation, environment-agnostic (browser global + node).
   Pure text in, pure text out: no DOM, no fetch. */

(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FediMarkov = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const STATE_SEP = '';

  // Remove MFM (Misskey Flavored Markdown) function wrappers, keeping inner text.
  // $[name content] -> content, innermost first so nesting unwinds.
  // Name/args: any run of non-space non-brackets ($[flip.h,v ...], $[border.color=red,width=2 ...]).
  // Content must be bracket-free: convert markdown links first (see cleanText).
  function stripMfm(text) {
    let out = text;
    let prev = null;
    let guard = 0;
    while (prev !== out && guard < 50) {
      prev = out;
      out = out.replace(/\$\[[^\s\[\]]+[ \t]+([^\[\]]*)\]/g, '$1');
      guard++;
    }
    // Anything still unparseable (brackets inside content): drop the marker, keep the text.
    return out.replace(/\$\[/g, '');
  }

  // MFM search syntax ?[query] -> query, eating an optional trailing (url)
  function stripSearch(text) {
    return text.replace(/\?\[([^\[\]]*)\](\([^)\s]*\))?/g, '$1');
  }

  // Markdown links/images [text](url) / ![alt](url) -> text/alt.
  // Runs before stripMfm so link brackets don't break MFM unwinding.
  // Text group excludes '[' so nested $[... [x](y)] matches the inner link.
  function stripLinks(text) {
    return text.replace(/!?\[([^\[\]]*)\]\([^)\s]*\)/g, '$1');
  }

  // Decode the few HTML entities that leak through when a source was
  // already text (Misskey notes) but its author typed escaped markup.
  function decodeEntities(text) {
    return text
      .replace(/&gt;/gi, '>')
      .replace(/&lt;/gi, '<')
      .replace(/&quot;/gi, '"')
      .replace(/&#0?39;|&apos;/gi, "'")
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&');
  }

  // Remove MFM plain tags (<center>, <small>, <i>, <b>, <u>, <s>, <plain>)
  // and any other stray html-ish tags. Requires a letter after '<', so
  // literal text like 'a < b' or '<3' survives.
  function stripTags(text) {
    return text.replace(/<\/?[a-zA-Z][^>]*>/g, ' ');
  }

  // Unwrap markdown-ish emphasis and code, keeping the inner text.
  function stripMarkdown(text) {
    let t = text;
    t = t.replace(/```([\s\S]*?)```/g, '$1');   // code fences
    t = t.replace(/`([^`]*)`/g, '$1');           // inline code
    t = t.replace(/\*\*\*([^*]*)\*\*\*/g, '$1');
    t = t.replace(/\*\*([^*]*)\*\*/g, '$1');     // bold
    t = t.replace(/__([^_]*)__/g, '$1');
    t = t.replace(/~~([^~]*)~~/g, '$1');         // strikethrough
    return t;
  }

  // Drop '> ' quote markers (MFM/markdown blockquotes) at line starts.
  function stripQuoteMarkers(text) {
    return text.replace(/^[ \t]*(?:>[ \t]?)+/gm, '');
  }

  function stripUrls(text) {
    return text.replace(/https?:\/\/[^\s<>"')]+/gi, ' ');
  }

  function stripMentions(text) {
    // @user and @user@host
    return text.replace(/@[A-Za-z0-9_.-]+(?:@[A-Za-z0-9_.:-]+)?/g, ' ');
  }

  // Normalize a raw post body into trainable text.
  // options: { urls: bool (strip), mentions: bool (strip), mfm: bool (unwind MFM) }
  function cleanText(raw, options) {
    const opts = Object.assign({ urls: true, mentions: false, mfm: true }, options || {});
    let t = String(raw == null ? '' : raw);
    t = decodeEntities(t);
    t = stripSearch(t);
    t = stripLinks(t);
    if (opts.mfm) t = stripMfm(t);
    t = stripTags(t);
    t = stripMarkdown(t);
    t = stripQuoteMarkers(t);
    if (opts.urls) t = stripUrls(t);
    if (opts.mentions) t = stripMentions(t);
    // Misskey/Sharkey quote-of-url lines and stray markup whitespace
    t = t.replace(/[ \t]+/g, ' ');
    t = t.replace(/ ?\n ?/g, '\n');
    return t.trim();
  }

  function tokenize(text) {
    return text.split(/\s+/).filter(Boolean);
  }

  class MarkovChain {
    constructor(order) {
      this.order = Math.max(1, Math.min(4, order || 2));
      this.chain = new Map();   // stateKey -> array of next words (one entry per occurrence)
      this.starts = [];         // stateKeys that begin a post
      this.terminals = new Set();// stateKeys that end a post
      this.wordCount = 0;
      this.postCount = 0;
    }

    _key(words) { return words.join(STATE_SEP); }

    addPost(text) {
      const words = tokenize(text);
      if (words.length === 0) return;
      this.postCount++;
      this.wordCount += words.length;
      const k = this.order;
      if (words.length <= k) {
        const key = this._key(words);
        this.starts.push(key);
        this.terminals.add(key);
        return;
      }
      this.starts.push(this._key(words.slice(0, k)));
      this.terminals.add(this._key(words.slice(words.length - k)));
      for (let i = 0; i + k < words.length; i++) {
        const key = this._key(words.slice(i, i + k));
        let arr = this.chain.get(key);
        if (!arr) { arr = []; this.chain.set(key, arr); }
        arr.push(words[i + k]);
      }
    }

    get stateCount() { return this.chain.size; }

    // Generate one note. Returns string, or null if the chain is empty.
    generate(maxWords, rng) {
      if (this.starts.length === 0) return null;
      const rand = rng || Math.random;
      const cap = Math.max(1, maxWords || 60);
      let key = this.starts[Math.floor(rand() * this.starts.length)];
      const out = key.split(STATE_SEP).slice();
      for (let guard = 0; guard < 4096 && out.length < cap; guard++) {
        const nexts = this.chain.get(key);
        const terminal = this.terminals.has(key);
        // A state that ended a real post ends the generated one too, most of
        // the time; keep walking sometimes so very common endings don't
        // truncate everything. Never stop before producing anything.
        if (out.length > this.order && terminal && (!nexts || nexts.length === 0 || rand() < 0.6)) break;
        if (!nexts || nexts.length === 0) break;
        out.push(nexts[Math.floor(rand() * nexts.length)]);
        key = this._key(out.slice(out.length - this.order));
      }
      return out.join(' ');
    }
  }

  return { MarkovChain, cleanText, stripMfm, stripUrls, stripMentions, stripMarkdown, stripQuoteMarkers, stripTags, stripLinks, stripSearch, decodeEntities, tokenize };
});
