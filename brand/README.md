# Brand assets

These are the official Allovity artwork files, supplied by the owner.

| File                | Purpose                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `mark.png`          | The Allovity mark on a transparent 512 by 512 square. Source for the header and footer mark and the favicons.      |
| `logo-on-light.png` | The mark with the wordmark in dark navy, transparent, for light backgrounds. Emitted as `brand.logo-on-light.png`. |
| `og-image.png`      | The 1200 by 630 social sharing image. Used as is.                                                                  |

The build (`npm run build:assets`) makes everything else from these files: the favicons and `favicon.ico` (the mark), and the app icons (the mark centred on the brand's dark navy square, `#050b1e`).

## How to replace them

1. Replace the PNG files here, keeping the same names and sizes: `mark.png` square and transparent, `og-image.png` 1200 by 630.
2. Commit. The next deploy rebuilds every derived icon.

The header, footer and admin show the mark through `views/partials/symbol.ejs`.

## Notes

- The wordmark in `logo-on-light.png` was recoloured from white to the brand navy so it reads on the light site. The brand sheet lists a palette (two blues, a dark navy, a slate and white). The site's colour tokens have not been changed to match it.
- The files are raster. If vector originals exist, an SVG mark would stay sharper at large sizes.
