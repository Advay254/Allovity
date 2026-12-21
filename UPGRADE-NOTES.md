# Upgrade notes: 2.4.0

| Area | Change |
|---|---|
| Dependencies | New dev dependency `@phosphor-icons/core` (icons are generated into the repo, nothing extra at runtime). Run `npm install`. |
| Environment variables | None new. |
| Schema | One idempotent step on the `assistant` settings row (moves untouched old defaults to the new ones, once). No new tables or columns. |
| New settings | AI assistant: "Suggested questions" and "Off-topic reply"; "Run checks" button. |
| New defaults | Reply length 450, creativity 0.2, visitor message 300, 15 per hour, 300 per day. Values you changed yourself are kept. |
| Render | Health check path: `/health`. |
| Build | `npm run build:assets` as before. |
