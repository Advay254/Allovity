# Analytics

Visit counting uses your own Umami (Umami Cloud or self-hosted). Nothing is built into the code: the Umami address, website ID, domains and the read-only login are all saved in the admin under Settings, then Analytics. Only the owner can change them. Owners and admins can open the Analytics page.

## What visitors get

- No cookies, no banner. Do Not Track is not acted on, because nothing personal is collected.
- Nothing is sent until the first real interaction on a page: a trusted scroll, tap, mouse move, click or key press. The automatic page view, page speed data and every event wait until then.
- Only `utm_` query parameters and no `#` part leave the page. Pages whose address can carry a secret (the admin area) never load the script. The 404, maintenance and error pages do not load it either.
- The script and the data always go through this site, never to the Umami host, so content blockers see a normal address. The three addresses are made automatically the first time they are needed (random letters and digits, none of the words blockers look for) and are kept. There is nothing to choose or enter.

## Events

Only these are accepted, with only these fields. The loader, the proxy and the server each check the list.

| Event                    | Sent by | Fields                                                            |
| ------------------------ | ------- | ----------------------------------------------------------------- |
| `contact_form_seen`      | browser | none                                                              |
| `contact_form_started`   | browser | none                                                              |
| `contact_form_abandoned` | browser | `field` (which field was last used)                               |
| `contact_form_submitted` | server  | `need`                                                            |
| `scroll_depth`           | browser | `depth` (25, 50, 75, 100)                                         |
| `cta_click`              | browser | `label` (the `data-track` text on the button or link)             |
| `outbound_click`         | browser | `host`                                                            |
| `js_error`               | browser | `message` (120 characters, no query strings, three per page view) |
| `not_found`              | server  | `path`, `referrer` (without query string)                         |
| `maintenance_hit`        | server  | `path`                                                            |
| `assistant_opened`       | browser | none                                                              |
| `assistant_message`      | browser | none                                                              |

Server events pass the visitor's browser string and address to Umami so it can group visits. Known crawlers are skipped.

## Reading the figures

The Analytics page asks Umami for figures with a read-only login. In Umami, create a user whose role can only view, give it access to this website, and enter its username and password in Settings. The password is encrypted with a key derived from `ADMIN_SECRET_KEY` and is never shown again. The browser only ever receives counts. Figures are cached for a minute. If Umami is down, the page says so and the crawler counts still show.

"Test saved login" in Settings checks the connection.

## Crawler counter

Requests whose browser string names a known search or AI crawler are counted per day, per crawler name and site section, in the `crawler_hits` table. Counts are held in memory and written every 30 seconds. No address, browser string or full path is kept. Rows older than 400 days are deleted.

## Page speed

Umami's page speed data is read when your Umami version offers it. If it does not, the card says so.
