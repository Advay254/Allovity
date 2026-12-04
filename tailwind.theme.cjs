// Single source of truth for design tokens. Both Tailwind configs (public and
// admin) import this file, and the CSS custom properties are generated from
// it, so a colour is defined exactly once. The site is light only. Colours are exposed as RGB triplets
// so opacity utilities such as bg-primary/20 work.
const plugin = require('tailwindcss/plugin');

const palette = {
  bg: '#F7F9FC',
  surface: '#FFFFFF',
  raised: '#FFFFFF',
  fg: '#0B1220',
  muted: '#4A5B78',
  primary: '#246BFE',
  'primary-hover': '#1B55D4',
  'primary-fg': '#FFFFFF',
  link: '#1B55D4',
  line: '#D9E0EC',
  'line-strong': '#7A8BA8',
  success: '#0B7A5F',
  warning: '#8A5700',
  danger: '#C0293A',
  // Admin tokens (v1.5.0). Soft tints for backgrounds behind the semantic text colours, a
  // sunken neutral for wells, and six avatar pairs (background, then dark text).
  'primary-soft': '#EAF1FF',
  'success-soft': '#E4F4EE',
  'warning-soft': '#FBF0DA',
  'danger-soft': '#FCE8EA',
  'neutral-soft': '#EBEFF6',
  sunken: '#EDF1F7',
  'avatar-1': '#DCE8FF',
  'avatar-1-fg': '#14398F',
  'avatar-2': '#D6F1E6',
  'avatar-2-fg': '#0B5A45',
  'avatar-3': '#FCE6C4',
  'avatar-3-fg': '#7A4B00',
  'avatar-4': '#F8DCE0',
  'avatar-4-fg': '#8F1F2E',
  'avatar-5': '#E5DDFA',
  'avatar-5-fg': '#4B2F9A',
  'avatar-6': '#D3EDF1',
  'avatar-6-fg': '#0E5766',
};

// Effect values that are not colours in the palette sense.
const effects = { glow: '0.12', shadow: '11 18 32' };

function rgbTriplet(hex) {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
}

function variables() {
  const vars = {};
  for (const [name, hex] of Object.entries(palette)) {
    vars[`--c-${name}`] = rgbTriplet(hex);
  }
  vars['--glow-alpha'] = effects.glow;
  vars['--shadow-rgb'] = effects.shadow;
  return vars;
}

const paletteVariables = plugin(({ addBase }) => {
  addBase({ ':root': variables() });
});

const colors = Object.fromEntries(
  Object.keys(palette).map((name) => [name, `rgb(var(--c-${name}) / <alpha-value>)`]),
);

const fallbackSans = [
  'ui-sans-serif',
  'system-ui',
  '-apple-system',
  'Segoe UI',
  'Roboto',
  'Helvetica Neue',
  'Arial',
  'sans-serif',
];

module.exports = {
  palette,
  screens: { xs: '400px', sm: '640px', md: '768px', lg: '1024px', xl: '1280px' },
  extend: {
    colors,
    fontFamily: {
      display: ['"Space Grotesk Variable"', ...fallbackSans],
      sans: ['"Inter Variable"', '"Inter Fallback"', ...fallbackSans],
      mono: ['"JetBrains Mono Variable"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
    },
    fontSize: {
      caption: ['0.8125rem', { lineHeight: '1.25rem' }],
      small: ['0.9375rem', { lineHeight: '1.5rem' }],
      // Admin scale: page title 24, section title 18, body 15, caption 13.
      'a-title': ['1.5rem', { lineHeight: '1.75rem', letterSpacing: '-0.015em' }],
      'a-section': ['1.125rem', { lineHeight: '1.5rem', letterSpacing: '-0.01em' }],
      'a-body': ['0.9375rem', { lineHeight: '1.4rem' }],
      'a-label': ['0.875rem', { lineHeight: '1.25rem' }],
      'a-caption': ['0.8125rem', { lineHeight: '1.125rem' }],
      body: ['1rem', { lineHeight: '1.65rem' }],
      lead: ['clamp(1.0625rem, 1rem + 0.35vw, 1.3125rem)', { lineHeight: '1.6' }],
      h3: [
        'clamp(1.25rem, 1.1rem + 0.6vw, 1.5rem)',
        { lineHeight: '1.3', letterSpacing: '-0.01em' },
      ],
      h2: [
        'clamp(1.875rem, 1.3rem + 2.4vw, 3rem)',
        { lineHeight: '1.1', letterSpacing: '-0.025em' },
      ],
      h1: [
        'clamp(2.25rem, 1.4rem + 3.6vw, 4rem)',
        { lineHeight: '1.05', letterSpacing: '-0.03em' },
      ],
      display: [
        'clamp(2.5rem, 1.2rem + 6.2vw, 5.5rem)',
        { lineHeight: '1.02', letterSpacing: '-0.035em' },
      ],
    },
    borderRadius: { sm: '6px', md: '10px', lg: '16px', xl: '24px' },
    boxShadow: {
      'soft-1': '0 1px 2px rgb(var(--shadow-rgb) / 0.06), 0 2px 8px rgb(var(--shadow-rgb) / 0.05)',
      'soft-2':
        '0 8px 28px -8px rgb(var(--shadow-rgb) / 0.22), 0 2px 6px rgb(var(--shadow-rgb) / 0.08)',
      'elev-1': '0 1px 2px rgb(var(--shadow-rgb) / 0.22), 0 1px 1px rgb(var(--shadow-rgb) / 0.12)',
      'elev-2':
        '0 12px 32px -10px rgb(var(--shadow-rgb) / 0.45), 0 2px 6px rgb(var(--shadow-rgb) / 0.2)',
    },
    transitionDuration: { fast: '150ms', normal: '250ms' },
    keyframes: {
      'fade-up': {
        from: { opacity: '0', transform: 'translateY(8px)' },
        to: { opacity: '1', transform: 'translateY(0)' },
      },
      spin: { to: { transform: 'rotate(360deg)' } },
      shake: {
        '0%, 100%': { transform: 'translateX(0)' },
        '20%': { transform: 'translateX(-5px)' },
        '40%': { transform: 'translateX(5px)' },
        '60%': { transform: 'translateX(-3px)' },
        '80%': { transform: 'translateX(3px)' },
      },
      'sheet-up': {
        from: { transform: 'translateY(100%)' },
        to: { transform: 'translateY(0)' },
      },
      'toast-in': {
        from: { opacity: '0', transform: 'translateY(-8px)' },
        to: { opacity: '1', transform: 'translateY(0)' },
      },
      drift: {
        '0%, 100%': { transform: 'translate3d(0, 0, 0) rotate(0deg)' },
        '50%': { transform: 'translate3d(12px, -16px, 0) rotate(8deg)' },
      },
    },
    animation: {
      'fade-up': 'fade-up 250ms ease-out both',
      'fade-up-late': 'fade-up 250ms ease-out 80ms both',
      spin: 'spin 700ms linear infinite',
      shake: 'shake 250ms ease-in-out 1',
      'sheet-up': 'sheet-up 200ms ease-out both',
      'toast-in': 'toast-in 200ms ease-out both',
      drift: 'drift 18s ease-in-out infinite',
    },
  },
  plugins: [paletteVariables],
};
