# Media library

Images for the site live in a bucket you own, on any S3-compatible service (Cloudflare R2, Backblaze B2, Amazon S3, MinIO and others). The site stores only records about them. This version adds the library and the tools to use it. Public pages do not use it yet.

## Set up storage (Owner only)

1. In your storage service, create a bucket and an access key that can read, write and delete objects in it. Allowing only that bucket is best.
2. Sign in, open Settings, then Media storage.
3. Enter the endpoint (the host only, for example `s3.us-east-1.amazonaws.com`), the bucket, the region (use `auto` for Cloudflare R2), the access key ID and the secret access key.
4. Optional: a public address, if the bucket serves images publicly at its own address (a custom domain or a public bucket address). If set, visitors load images from there and the site only allows that one address for images. If empty, the site serves images itself.
5. Turn on "Allow uploads", save, then press "Test saved settings". The test writes, reads back and deletes one tiny file and explains any failure in plain terms (wrong key, wrong bucket, wrong region, missing permission, unreachable).

Every change on this screen asks for your current password unless you entered it in the last 5 minutes. The secret key is encrypted with a key derived from `ADMIN_SECRET_KEY`, never shown again and never written to logs or the audit log. Leaving the secret field blank keeps the saved one. "Remove saved keys" deletes the keys and turns storage off. Images already in the bucket stay there.

The endpoint, bucket and region are locked while any image exists, because every stored address depends on them.

## What happens to an upload

1. Cheap checks first, before reading the file: you are signed in and allowed, the request comes from this site, storage is on and not full, you are under your hourly limit (30 by default), the declared size fits the limit, and the processing line is not full.
2. The forgery token must be the first part of the form (or sent as a header). It is checked as it arrives. A file sent before a valid token is refused and not kept.
3. The file is identified from its first bytes (JPEG, PNG, WebP or AVIF). The name and the claimed type are ignored. SVG, GIF, PDF and everything else are refused.
4. Only the image header is read to learn the size. Images over the pixel limit (40 million by default) or over 16,000 pixels on a side are refused before any full decode.
5. The same image is stored once: a hash of the bytes finds an existing copy and returns it.
6. One image is processed at a time by default. Processing has a time limit.
7. The server makes fresh WebP files: widths 480, 960 and 1600 when the source is at least that wide, plus an original capped at 2400 on its longest side. Nothing is enlarged. Orientation is applied and all metadata, including location data, is dropped. The file you uploaded is not kept.
8. A record is created in the uploading state, the files are written to the bucket under `allovity-media/<id>/`, and the record becomes ready. If anything fails in between, the files and the record are removed.

## Serving images

- With no public address, images come from the site at `/media/<id>/<size>.webp` where size is `w480`, `w960`, `w1600` or `original`. Only ready images and those four names are served. Anything else, including a missing or deleted image, gets the same plain 404. If the bucket fails the answer is a short 502 that is not cached.
- Responses are images only: `nosniff`, inline, a policy that allows nothing, cross-origin embedding allowed, and a one-year immutable cache. The address of an image never changes what it shows, so an ETag from the content hash supports 304 answers. A small in-memory cache avoids repeated trips to the bucket (`MEDIA_CACHE_MB`).
- With a public address, `variantAddress` builds addresses on it and the site's content security policy gains exactly that origin for images, and nothing else.

## Using images in content and pages

- Add a field with `kind: 'image'` to a content definition. The form gets a picker: search, upload and choose. An image without alt text must be given alt text (or marked decorative) in the library first.
- On a page, call `imageTag(publicUrl, image, options)` from `src/media/urls.ts` with an image's id, alt text and variants. It writes an `img` with `srcset`, `sizes`, `width` and `height`, `alt` (empty for decorative images), `loading="lazy"` or `fetchpriority="high"` for a priority image, and `data-placeholder` with the dominant colour. The policy has no inline styles, so include `media/placeholder.js` on pages that use the helper; it applies the colour from the data attribute.
- Titles and alt text can be edited later. If published content uses the image, the content revision rises so the change is picked up.

## Deleting

An image used by any content, current or published, cannot be deleted. Unused images are deleted with the password step: the record is marked deleting (hidden at once), the files are removed from the bucket, then the record is removed. If the bucket refuses, the image stays hidden and a sweeper finishes the job.

## Crash safety

A sweeper runs every ten minutes. Anything stuck in uploading or deleting for over an hour is cleaned: all four possible files are deleted, then the record. It claims a few records at a time with a lock that skips rows other instances hold, so several instances never fight. It needs saved keys: with none, stuck records wait.

## Safe outbound connections

The bucket address is typed by a person, so it is untrusted.

- The server connects only to the address it checked, on every connection: any name that resolves to a private, loopback, link-local, shared, reserved, multicast or metadata address (including IPv6 forms such as mapped, NAT64 and 6to4) is refused. A name that later points somewhere else is checked again.
- Redirects are never followed.
- Connect time, total time and response size are limited.
- Only `allovity-media/<uuid>/<size>.webp` keys (and a test key) can be read, written or deleted. No path from a visitor reaches the bucket.
- `MEDIA_ALLOW_PRIVATE_ENDPOINTS=true` relaxes the address rules and allows plain http, for a gateway on a private network. It logs a warning at every start.

Requests are signed with Signature Version 4, written in this repository (`src/media/sigv4.ts`) and checked against the examples AWS publishes. Writing it avoids a large cloud SDK and keeps the connection under the guard above.

## Limits you can change

In the admin: largest upload (up to `MEDIA_MAX_UPLOAD_MB`) and total space. In the environment: `MEDIA_MAX_UPLOAD_MB`, `MEDIA_MAX_PIXELS`, `MEDIA_CONCURRENCY`, `MEDIA_UPLOADS_PER_HOUR`, `MEDIA_CACHE_MB`. See `docs/ENVIRONMENT.md`.

## Known limits

- Animated images, SVG and GIF are not supported.
- The storage test uses the saved settings, not unsaved form values.
- Alt text is checked when content is saved, not again at publish time.
- Space used is the sum of stored variants and is checked before and after processing; two uploads finishing at the same moment can overshoot the limit by one image.
- Self-hosted services that need unusual signing may fail the test. Path-style addresses can be switched on for MinIO-like services.
