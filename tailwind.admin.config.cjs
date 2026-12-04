const theme = require('./tailwind.theme.cjs');

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './views/admin/**/*.ejs',
    './views/partials/symbol.ejs',
    './views/partials/icon-*.ejs',
    './src/client/admin/**/*.js',
  ],
  // Classes that views assemble from parts (for example 'avatar--' plus a number) never appear
  // as whole words in a template, so they are listed here to survive the purge.
  safelist: [
    'avatar--1',
    'avatar--2',
    'avatar--3',
    'avatar--4',
    'avatar--5',
    'avatar--6',
    'avatar--sm',
    'avatar--lg',
    'avatar--xl',
    'alert-danger',
    'alert-warning',
    'alert-success',
    'alert-info',
    'list--c1',
    'list--c2',
    'list--c3',
    'list--c4',
    'status-success',
    'status-warning',
    'status-danger',
    'status-primary',
  ],
  theme: { screens: theme.screens, extend: theme.extend },
  plugins: theme.plugins,
};
