# fedimarkov

Static web app that fetches someone's public fediverse posts, trains a word-level markov chain on them, and generates new notes in their voice. Entirely client-side: no server, no build step, no dependencies at runtime.

Use it: <https://tuta-amb.github.io/fedimarkov/>

## How it works

1. Paste a handle (`@user@instance.tld`) or a profile URL.
2. The app sniffs the instance's software via nodeinfo, then pages through their posts:
   - Mastodon-compatible API (`/api/v1/accounts/lookup` + `/statuses`) for Mastodon, Pleroma/Akkoma, GoToSocial, etc.
   - Misskey-compatible API (`/api/users/show` + `/api/users/notes`) for Misskey, Sharkey, Firefish, Iceshrimp, etc.
3. Post text is cleaned (HTML stripped for Mastodon; MFM functions, plain tags, markdown emphasis/code, `>` quote markers and stray HTML entities unwound for Misskey and friends; URLs optionally removed) and fed into a markov chain of selectable order (1-4).
4. Generated notes land in a scrollable feed - scroll for more, copy per note, reset deals a fresh batch.

Limitations:

- Public posts only. Boosts/renotes are skipped; quote posts count.
- The instance must send CORS headers for its API (Mastodon and Sharkey do; some locked-down instances don't).
- Replies are excluded by default (checkbox to include them).
- Rate limits: the app backs off once on HTTP 429, then gives up.

## Running locally

Any static file server works, e.g. `python3 -m http.server`, then open `index.html`. Opening the file directly (`file://`) also works in most browsers since everything is same-directory.

`test.js` is a node smoke test (not part of the app): it fetches live notes from a Sharkey instance, trains chains at orders 1-3 and prints samples. Run with `node test.js`.

## Slop disclaimer

This repo is AI-generated slop, written commit-by-commit by an AI assistant at the account owner's request. Tested with a node smoke test against a live Sharkey instance (fetch, clean, train, generate) plus a manual CORS check against mastodon.social; the browser UI itself was exercised once against GitHub Pages. Not tested against every fedi software out there. It works, but read the code before you trust it. It's short.
