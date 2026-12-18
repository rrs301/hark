# Hark landing page

A static site with no build step: `index.html`, `styles.css`, `script.js`, `favicon.svg`, `settings.png` and `og.png`.

## Preview locally

    npx serve .        # or: python3 -m http.server

## Deploy on Vercel

1. Import the repository in Vercel.
2. Set **Root Directory** to `landing`.
3. Framework preset: **Other**. Leave the build command and output directory empty.
4. Deploy.

Or from this folder: `npx vercel` (then `npx vercel --prod`).

## Before going live

- The download buttons always fetch `Hark.dmg` from the newest GitHub release, so give every release a file with that name.
- `og.png` is the social preview image. Retake it after big hero changes.
