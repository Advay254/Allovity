# Animations for the 404 and maintenance pages

Drop a Lottie file here and the matching page plays it instead of its built-in drawing:

- `not-found.json` for the 404 page
- `maintenance.json` for the maintenance page

Only those two names are served. The file must be plain Lottie JSON (a `.json` export, not `.lottie`), under 1 MB, and it must not use expressions (the light player has none). Use a transparent background and keep it roughly 3:2, because it is shown about 17rem wide.

Under reduced motion, or if the file is missing or broken, the built-in drawing is shown. A new file is picked up within 30 seconds.
