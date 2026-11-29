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

  const START = '\u0002';
  const END = '\u0003';

  class MarkovChain {
    constructor(order) {
      this.order = Math.max(1, Math.min(4, order || 2));
      // levels[j-1]: Map of j-token context key -> array of next tokens
      // (one entry per occurrence, so frequency is sampling weight).
      this.levels = [];
      for (let j = 1; j <= this.order; j++) this.levels.push(new Map());
      this.starts = [];        // token arrays (length <= order) that began a real post
      this.lengths = [];       // word count of every training post
      this.shingles = new Set(); // 4-gram keys across all posts, for overlap checks
      this.postTexts = new Set(); // exact normalized posts, for short-output overlap
      this.wordCount = 0;
      this.postCount = 0;
    }

    _key(words) { return words.join(STATE_SEP); }

    addPost(text) {
      const words = tokenize(text);
      if (words.length === 0) return;
      this.postCount++;
      this.wordCount += words.length;
      this.lengths.push(words.length);
      this.postTexts.add(words.join(' '));
      for (let i = 0; i + 4 <= words.length; i++) {
        this.shingles.add(this._key(words.slice(i, i + 4)));
      }
      this.starts.push(words.slice(0, this.order));
      for (let j = 1; j <= this.order; j++) {
        // Pad the left edge with START, close with END: post shape is learned.
        const seq = new Array(j).fill(START).concat(words, [END]);
        const m = this.levels[j - 1];
        for (let i = 0; i + j < seq.length; i++) {
          const key = this._key(seq.slice(i, i + j));
          let arr = m.get(key);
          if (!arr) { arr = []; m.set(key, arr); }
          arr.push(seq[i + j]);
        }
      }
    }

    get stateCount() { return this.levels[this.order - 1].size; }

    // Candidate continuations for ctx, backing off to shorter contexts when
    // the higher-order one has fewer than minSamples samples.
    _next(ctx, minSamples) {
      for (let j = Math.min(this.order, ctx.length); j >= 1; j--) {
        const arr = this.levels[j - 1].get(this._key(ctx.slice(-j)));
        if (arr && (j === 1 || arr.length >= minSamples)) return arr;
      }
      return null;
    }

    _walk(opts, rng) {
      const k = this.order;
      let ctx;
      if (opts.shape === 'real' && this.starts.length) {
        ctx = this.starts[Math.floor(rng() * this.starts.length)].slice();
        while (ctx.length < k) ctx.unshift(START);
      } else {
        ctx = new Array(k).fill(START);
      }
      const cap = Math.max(1, opts.maxWords || 60);
      const out = [];
      for (let guard = 0; guard < 4096 && out.length < cap; guard++) {
        const nexts = this._next(ctx, opts.minSamples || 2);
        if (!nexts) break;
        const next = nexts[Math.floor(rng() * nexts.length)];
        if (next === END) break;
        out.push(next);
        ctx.push(next);
        ctx = ctx.slice(-k);
      }
      return out.join(' ');
    }

    // Fraction of the output's 4-grams that appear verbatim in training
    // posts. Outputs under 4 words check exact-post match instead.
    _overlap(text) {
      const words = tokenize(text);
      if (words.length === 0) return 1;
      if (words.length < 4) return this.postTexts.has(words.join(' ')) ? 1 : 0;
      let hit = 0, tot = 0;
      for (let i = 0; i + 4 <= words.length; i++) {
        tot++;
        if (this.shingles.has(this._key(words.slice(i, i + 4)))) hit++;
      }
      return hit / tot;
    }

    // Generate one note. opts: {maxWords, shape ('pad'|'real'), minSamples,
    // overlapTries, overlapMax}. Retries when the output overlaps training
    // posts too much, keeping the least-overlapping attempt.
    generate(maxWords, rng, opts) {
      if (this.postCount === 0) return null;
      const rand = rng || Math.random;
      const o = Object.assign({ maxWords, shape: 'pad', minSamples: 2, overlapTries: 5, overlapMax: 0.6 }, opts || {});
      let best = null, bestOv = Infinity;
      for (let t = 0; t < Math.max(1, o.overlapTries); t++) {
        const text = this._walk(o, rand);
        if (!text) continue;
        const ov = this._overlap(text);
        if (ov < bestOv) { best = text; bestOv = ov; }
        if (ov <= o.overlapMax) break;
      }
      return best;
    }
  }

  return { MarkovChain, cleanText, stripMfm, stripUrls, stripMentions, stripMarkdown, stripQuoteMarkers, stripTags, stripLinks, stripSearch, decodeEntities, tokenize };
});
