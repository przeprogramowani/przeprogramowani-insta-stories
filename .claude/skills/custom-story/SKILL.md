---
name: custom-story
description: Render an ad-hoc 9:16 Instagram Story from a thumbnail (local path, https URL or the macOS clipboard) and a short caption, preview it, and post it to the Przeprogramowani or Opanuj.AI Instagram account right away. Use when the user wants to post a one-off Story with an image and a note, e.g. "wrzuć story z tą miniaturką", "opublikuj relację z dopiskiem", "zrób story z tego obrazka", "mam obrazek w schowku", "post this thumbnail as a Story". Excludes: the weekly newsletter Stories (those run from GitHub Actions via `cli.mjs generate`), feed posts, Reels and video (use the reel skill).
---

# Custom Story

Wraps `node src/cli.mjs custom <newsletter> <image> "<caption>"` (`src/custom.mjs`). The command renders
the thumbnail at a slight angle over its own blurred copy with the caption below in Instagram's text-tool
style (one rounded highlight per line, tilted the other way), coloured from the picture itself, with the brand logo (if it has one) above the thumbnail. No AI calls, so it costs
nothing. The JPEG lands in `stories/custom/` (gitignored). Without `DRY_RUN=1` it uploads the JPEG to S3
(`hostOnS3` in `src/hosting.mjs`, public through CloudFront) and posts it to Instagram immediately.
Nothing is committed to git.

**Posting is public and can't be silently undone.** Always preview first and post only after the user
approves that preview in this conversation.

## 1. Collect the inputs

| Input | Rules |
|---|---|
| `newsletter` | `przeprogramowani` (default) or `opanuj-ai`. Picks the logo and the IG account; the colours come from the image. Ask only if the context doesn't make it clear. |
| `image` | Local path (make it absolute), an `https://` URL, or the literal `clipboard` when the user says the image is in the clipboard / "skopiowane" / "w schowku". Any format `sharp` reads (JPEG, PNG, WebP…). For YouTube thumbnails, `https://i.ytimg.com/vi/<id>/maxresdefault.jpg` works. |
| `caption` | Polish unless the user says otherwise, ≤280 chars; 50–120 reads best. `\n` breaks the line. Use the user's wording as-is. If they ask you to write it, draft one and get their OK before rendering. Pass `''` only when the user wants no text: the Story is then just the picture, larger and tilted, without the logo. |
| `TILT` (env, optional) | Degrees for the caption's angle instead of the automatic one (a small tilt from a hash of the caption), e.g. `TILT=0` for level text. With an empty caption it sets the picture's angle. Pass the same value in the dry run and the real run. |
| `LINK` (env, optional) | A URL to add under the caption as a `👉 is.gd/xyz` chip. Use it when the user gives a link to go with the Story or asks for a shortened one. Add `LINK_SLUG=<code>` (3-30 letters, digits, `_`) for a code that's easy to retype, e.g. `is.gd/10xworkflow`; suggest one from the topic and fall back to a random code if it's taken. The shortener is is.gd (da.gd as fallback, only for codes of up to 10 characters, since it cuts longer ones). Every run opens the short link first and stops unless it redirects to the original URL; the dry run prints `Short link: https://is.gd/… → <target> (checked)`. **Pass that short link as `LINK` in the real run** (short links are kept as is and checked again), and confirm the printed target is the right page. Stories can't carry a clickable link sticker through the API, so the link is only something to retype. Don't put the link in the caption text itself. |
| `PANEL` (env, optional) | CSS colour for the caption's line highlights instead of the one taken from the picture, e.g. `PANEL='#ffffff'`. Pass the same value in the dry run and the real run. |

## 2. Preflight

Run from the repo root, with Node 22 (the default shell node can't load `sharp`):

```bash
export PATH=~/.nvm/versions/node/v22.22.0/bin:$PATH
aws sts get-caller-identity --query Arn --output text | sed -E 's/[0-9]{12}/<acct>/'   # aws CLI logged in
for k in META_ACCESS_TOKEN INSTAGRAM_USER_ID STORIES_S3_BUCKET STORIES_CDN_BASE; do printf '%s: %s chars\n' "$k" "$(grep -E "^$k=" .env | cut -d= -f2- | tr -d '\n' | wc -c)"; done
```

Never print secret values; check them by length only. If a variable is missing or `aws` isn't logged in,
stop and tell the user what's missing (the bucket and CDN base come from the user; see `.env.example`).

## 3. Preview (dry run)

Quote the caption in **single quotes** so `$`, `!` and backticks stay literal. Write a `'` as `'\''`.

```bash
DRY_RUN=1 node src/cli.mjs custom przeprogramowani /abs/path/thumb.png 'Nowy odcinek już jest!\nLink w bio'
```

With `clipboard` it first prints `Clipboard image saved to stories/custom/clipboard-<hash>.png`: a file
copied in Finder is used as that file, otherwise the clipboard's picture data (PNG, JPEG or TIFF). **Use
that saved path instead of `clipboard` in step 4**, so the post is exactly the preview even if the
clipboard changes meanwhile.

It prints `Wrote stories/custom/<date>-<slug>.jpg`. **Read that image** and check that:
- the caption is complete, the Polish diacritics are right and no line runs off the screen,
- the thumbnail isn't cropped badly or too small (a very tall image gets narrow),
- with `clipboard`: it is the image the user meant (not a file icon or an older copy),
- nothing important sits above y≈250 or below y≈1700 (Instagram's UI covers those areas).

Show the user the preview path, the account it will go to and the exact caption, then ask for an
explicit go-ahead. If they want changes, re-run the dry run with the new inputs.

## 4. Post

Only after the user approves, run the same command without `DRY_RUN`. It re-renders the same image,
uploads it to S3, waits until the CDN URL answers and publishes:

```bash
node src/cli.mjs custom przeprogramowani /abs/path/thumb.png 'Nowy odcinek już jest!\nLink w bio'
```

Success ends with `[<newsletter>] Published Story <mediaId> (<url>)`. Report the media id and the
CDN URL.

The preview stays in `stories/custom/` (gitignored); delete it if the user declines.

## Failures

| Message | Meaning / action |
|---|---|
| `Missing STORIES_S3_BUCKET` / `STORIES_CDN_BASE` | Ask the user for the values and add them to `.env` (never to tracked files). |
| `aws` error (`AccessDenied`, `Unable to locate credentials`, expired token) | Nothing was posted. The user has to log in or fix the aws CLI credentials. |
| `Uploaded, but … is not reachable — nothing was posted` | The file is in S3 but the CDN doesn't serve it. Open the URL; if it starts answering, publish it with `node -e "import('./src/instagram.mjs').then(m => m.publishStory('<url>'))"`. Pass `'OPANUJ_AI_INSTAGRAM_USER_ID'` as the second argument when the account is opanuj-ai and that secret is set. Re-running the command is also safe: the same image gets the same S3 key. |
| `Graph … (#190)` / `OAuthException` | The Meta token is invalid or its data access lapsed. The user has to regenerate it; see the Secrets section in `CLAUDE.md`. |
| `Container ERROR` | Instagram couldn't fetch the image. Check that the printed URL opens. |
| `Caption is N chars` | Shorten it with the user. |
| `No image on the clipboard` | Ask the user to copy the image (or the image file in Finder) again. |
