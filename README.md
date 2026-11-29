# fedimarkov

Static web app that fetches someone's public fediverse posts, trains a word-level markov chain on them, and generates new notes in their voice. Entirely client-side: no server, no build step, no dependencies at runtime.

Use it: <https://tuta-amb.github.io/fedimarkov/>

## How it works

1. Paste a handle (`@user@instance.tld`) or a profile URL.
2. The app sniffs the instance's software via nodeinfo, then pages through their posts:
   - Mastodon-compatible API (`/api/v1/accounts/lookup` + `/statuses`) for Mastodon, Pleroma/Akkoma, GoToSocial, etc.
   - Misskey-compatible API (`/api/users/show` + `/api/users/notes`) for Misskey, Sharkey, Firefish, Iceshrimp, etc.
3. Post text is cleaned: HTML stripped for Mastodon; MFM functions, plain tags, `?[search]`, markdown links/emphasis/code, `>` quote markers and stray HTML entities unwound; URLs and mentions optionally removed. Duplicate and very short posts can be dropped from training.
4. Text is tokenized into words, punctuation, emoji and `:custom_emoji:` shortcodes, then trained into a markov chain of selectable order (1-4) with START/END padding, so generated notes have real post shape.
5. The fetched account's profile (avatar, display name, handle, post/follower counts) renders as a profile card, and generated notes land in an infinite-scroll feed of post cards in that account's voice - scroll the page for more, copy per note, reset deals a fresh batch.

Generation details:

- **Variable-order backoff**: when the higher-order context has too few samples, generation falls back to shorter contexts.
- **Overlap rejection**: outputs sharing too many 4-gram shingles with real posts are retried (up to 5 attempts, least overlap wins).
- **Real starts** toggle: begin each note from an actual post's opening words instead of the padded start state.
- **max words 0** samples each note's target length from the real post-length distribution.
- **temp / top k**: sampling temperature and top-k restriction on next-word choice.

Limitations:

- Public posts only. Boosts/renotes are skipped; quote posts count.
- The instance must send CORS headers for its API (Mastodon and Sharkey do; some locked-down instances don't).
- Replies are excluded by default (checkbox to include them).
- Rate limits: the app backs off once on HTTP 429, then gives up.
- ES modules and modern CSS (nesting, container queries, `:has`) - needs a reasonably current browser.

## Running locally

Modules don't load over `file://`, so serve the directory: `python3 -m http.server`, then open `http://localhost:8000`.

`test.mjs` is a node smoke test (not part of the app): it fetches live notes from a Sharkey instance, trains chains at orders 1-3 and prints samples. Run with `node test.mjs`.

## Slop disclaimer

This repo is AI-generated slop, written commit-by-commit by an AI assistant at the account owner's request. Tested with a node smoke test against a live Sharkey instance (fetch, clean, train, generate) plus browser runs against GitHub Pages, including a leak scan of 2,341 real notes for markup that survived the cleaner. Not tested against every fedi software out there. It works, but read the code before you trust it. It's short.
