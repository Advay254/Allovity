# Front end notes (2.4.0)

## Spacing tokens
Defined in `src/styles/base.css`: `--space-1` to `--space-10` (4, 8, 12, 16, 24, 32, 48, 64, 96, 128 px), `--section-y` (56, 88, 120 px), `--gutter` (20, 24, 32 px), `--card-pad` (24, 32 px) and `--measure` (65ch). Use the tokens, not new pixel values.

## Icons
Public pages call `pico(name, classes)` for feature icons and `pui(name, classes)` for controls. Each page prints one hidden sprite with only the symbols it used. An unknown or old name resolves through `PH_LEGACY`, then to a neutral fallback. The admin picker (`views/admin/partials/field-icon.ejs`) lists the whole library.

## 3D hero and fallbacks
The home hero is separate SVG layers at different depths in a CSS 3D scene (`views/partials/hero-art.ejs`, `src/client/hero-loader.js`). It is flat and still until the script runs. Movement stops under reduced motion and data saver, when the hero is off screen and when the tab is hidden. A WebGL (Three.js) version was built and dropped because the renderer alone is about 130 KB gzipped, over the 130 KB budget.

## Health endpoints
`GET /health` and `GET /ping` answer without touching the database and sit before rate limiting and maintenance mode. Use `/health` as the Render health check path.
