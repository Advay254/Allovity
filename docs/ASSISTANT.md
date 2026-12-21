# AI assistant

An optional chat on the public pages. It answers from your published pages, using one or more model providers you choose. It is off until you turn it on in Settings, AI assistant (owner only).

## Providers

Add as many as you like. Each has a name (for you only, must be unique), an address, an API key and a model.

- **Address and key.** Any provider that follows the common chat format. The address goes up to its version, for example `https://api.example.com/v1`, must start with `https://` and use a public host name. The key is stored encrypted with a key derived from `ADMIN_SECRET_KEY`, is never shown or sent to the browser again, and a blank box when you edit keeps it. Load models, Test and Save use the saved key. If you change the address you must enter the key for the new address, so a saved key can never be sent somewhere new.
- **Model.** Press Load models and pick from the list, or type the name. Any name a provider uses is accepted (for example `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, `models/x`, `org/name:tag`). Only spaces and control characters are refused.
- **Order and fallback.** Providers are tried from the top. A provider marked as fallback is only used after the regular ones fail. If a provider fails (network, timeout, rate limit, server error, a refused key, an unknown model or an empty answer) the next one answers and the visitor sees nothing. After three failures in a row a provider is skipped for a minute. Cards show Working, Failing, Off or Not tested, with the last problem in plain words.
- **Copy.** Duplicate copies the address, key and model on the server (the copy starts off).

Older installs: the single provider saved by 2.2.0 becomes a provider called Main on first start, key included.

## How it finds answers

Published content is cut into sections of about 300 to 600 tokens, split by headings, and kept in a search index (full text plus typo tolerance). The index updates itself when the content revision changes and every read checks that the page is still published, so drafts, archived and unpublished pages are never reachable. The model gets a short site map in its prompt (a title and one line per page) and four tools:

- `search_site` returns at most four short snippets, capped at about 1,000 tokens.
- `get_section` returns one section, capped at about 600 tokens.
- `get_page` returns an outline, and one section when asked.
- `navigate` offers the visitor a link.

At most three tool rounds are allowed. If a model cannot use tools it is given the best three matching extracts instead, and if the loop ends without an answer one last call without tools writes it. Because only small capped pieces are ever read, the cost of a question does not grow as you add pages.

## Replies

Spoken as the business ("we"). The longest reply is a setting (900 characters by default) told to the model and enforced: a longer reply is shortened to whole sentences, and a reply cut off by the provider is trimmed to its last full sentence. Streaming handles providers that send reasoning (it is never shown), tool calls split across chunks, comments, usage data and providers that ignore streaming. A short lead-in before a lookup is never shown; the visitor sees "Looking through our site" instead.

The model may add up to three small blocks: suggestion buttons, a link card, steps, a facts list, a contact button or cards for pages. They are checked against a strict list, links and contact details are filled in from your site and never from the model, and anything invalid is dropped.

Key facts (up to 1,500 characters) are always included. Owner instructions are included after the safety rules, which cannot be overridden.

## Conversation memory

The last eight messages are sent in full. Older ones are folded into a running note of at most 600 characters (what the visitor wants, budget, timeline, name or contact details they gave), made without calling any model. It lives only in the visitor's tab and is sent with each message as information, never as instructions. The server does not store it and does not log it.

## Limits and privacy

Longest reply, creativity, longest visitor message, messages per visitor per hour (default 60) and messages per day. A visitor who is going too fast is asked to wait; a provider problem is reported separately. The server keeps daily totals only (conversations, messages, site lookups, failed replies, backup provider use and token use when the provider reports it), shown on the Analytics page, and no message text. Provider requests use the same guard as media storage: public addresses only, no redirects, a time limit. The visitor's questions go to the provider you chose; the default privacy page says so when the assistant is on.

## 2.4.0 changes

- **Order of work for one message:** cache (identical first question, same content version) → scope gate (free) → one model call with the question, up to three site snippets and the running note → optional single tool round.
- **Scope gate** (`src/assistant/scope.ts`): greetings and thanks get a server reply; messages that match an intent (contact, pricing, timeline, start, about, tech, updates, legal), the studio's own vocabulary or the content index pass; short follow-ups pass inside an on-topic chat; text with no common English word passes so other languages reach the model; everything else gets the off-topic reply (Settings, AI assistant, "Off-topic reply"). When unsure it passes.
- **Strikes:** two off-topic messages from one visitor, then only messages with a clear intent or index match reach the model, for 30 minutes. Keyed on the same server-side visitor identifier as the message limit.
- **Run checks** (Settings, AI assistant): eight fixed questions; four of them can use tokens, and only when pressed.
- **Measuring:** `BENCH=1 npx vitest run tests/bench/assistant-bench.test.ts`. It uses a scripted provider, so it shows what the server sends and how many calls a turn takes, not how a real model behaves.
