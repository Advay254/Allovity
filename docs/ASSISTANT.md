# AI assistant

An optional chat button on the public pages. It answers questions from your published pages, using a model provider you choose. It is off until you turn it on in Settings, AI assistant (owner only).

## Setup

1. Pick any provider that follows the common chat format (OpenAI, OpenRouter, Groq, Together, a hosted open model and many others) and enter its address up to the version, for example `https://api.example.com/v1`. It must start with `https://` and use a public host name.
2. Paste the API key. It is stored encrypted with a key derived from `ADMIN_SECRET_KEY`, is never shown again, and a blank box on a later save keeps it.
3. Press Load models and pick one (or type its name), then Test connection.
4. Add your own instructions if you want (tone, what to emphasise). The safety rules always come first and cannot be removed.
5. Turn it on.

## What it can read

Only published content: pages, services, products, projects, updates and legal pages, through four tools (list pages, read a page, search, offer a link). Drafts, archived items, enquiries, settings and anything in the admin are not reachable. Everything it reads is handed to the model as data with a notice not to follow instructions inside it. If a model does not support tools, the best three matching pages are given to it instead.

## Limits

Reply length, temperature, longest visitor message, messages per visitor per hour (shared database counter) and messages per day for all visitors. Conversations are kept only in the visitor's own tab. The server keeps daily totals (conversations, messages, tool lookups, failed replies) and no message text. Provider requests go through the same guard as media storage: public addresses only, no redirects, a 30 second limit.

## Privacy

The visitor's questions go to the provider you chose. Say so in your privacy page if that matters to you (the default text already mentions the assistant when it is on).
