
## Phosphor Icons

- Package: `@phosphor-icons/core` 2.1.1 (dev dependency, used only by `scripts/generate-phosphor.mjs`).
- Licence: MIT, copyright (c) 2023 Phosphor Icons. https://phosphoricons.com
- Use: 146 duotone icons and 20 bold control glyphs are copied into `src/lib/phosphor-data.ts` at build time. Nothing is loaded from another domain at runtime. To add an icon, edit the list in the script and run `node scripts/generate-phosphor.mjs`.
- The admin interface keeps its own icon set (Lucide, ISC licence).
