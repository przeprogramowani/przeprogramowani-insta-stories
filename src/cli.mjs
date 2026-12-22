// Usage (newsletter: przeprogramowani | opanuj-ai):
//   node src/cli.mjs generate <newsletter>        → stories/<newsletter>/<date>-<slug>.jpg (+ .pending.json)
//   node src/cli.mjs upload <newsletter>          → uploads the pending image to S3, prints its CDN URL
//   node src/cli.mjs publish <newsletter> [url]   → posts the pending image (uploaded, or served at <url>) as a Story
//   node src/cli.mjs custom <newsletter> <image|clipboard> "<caption>"
//                                                 → renders an ad-hoc Story (no AI), uploads it to S3, posts it
//   node src/cli.mjs reel <newsletter> <video> "<caption>" [cover image]
//                                                 → checks/remuxes the video, uploads it to S3, posts it as a Reel
//   node src/cli.mjs carousel <newsletter> <url|file|clipboard|-|text|draft dir>
//                                                 → 5-slide Reel from long-form content, uploaded to S3 as an unpublished IG container
//   node src/cli.mjs audio <newsletter> [query]   → lists trending music, or searches it, for AUDIO=<id>
//   node src/cli.mjs carousel-publish <newsletter> <draft dir>
//                                                 → publishes that draft (recreates the container if it expired)
// Env: FORCE=1 regenerates even if the latest issue already had a Story. DRY_RUN=1 makes `custom` and `carousel` render only and `reel` prepare only. LINK=<url> adds a shortened link (👉 is.gd/…, LINK_SLUG=<code> for a custom code; the link is opened and checked first) below a `custom` caption. RESEED=1 gives a carousel draft new artwork. AUDIO=<id> sets its track.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { getNewsletter } from './newsletters.mjs';
import { renderStory } from './image.mjs';
import { publishStory, publishReel, permalink, searchAudio } from './instagram.mjs';
import { prepareReel, prepareCover } from './reel.mjs';
import { renderCustom, saveClipboardImage } from './custom.mjs';
import { shortenUrl, checkShortUrl, linkLine } from './shorten.mjs';
import { hostOnS3 } from './hosting.mjs';
import { createCarousel, rerenderCarousel, submitCarousel, publishCarousel } from './carousel.mjs';

const STATE = 'published.json';
const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
const saveState = () => writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n');

/** Expose values to later GitHub Actions steps. */
const output = (k, v) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);

const slug = (s) =>
  s.replace(/ł/g, 'l').replace(/Ł/g, 'L').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 50).replace(/^-|-$/g, '');

const pendingPath = (nl) => `stories/${nl.key}/.pending.json`;

async function generate(nl) {
  const post = await nl.latest();
  console.log(`[${nl.key}] Latest issue: ${post.title} (${post.publishedAt.slice(0, 10)})`);
  if ((state[nl.key] ?? []).some((p) => p.id === post.id) && !process.env.FORCE) {
    console.log('Already published as a Story — nothing to do (set FORCE=1 to override).');
    output('skip', 'true');
    return;
  }
  const { jpg, leads } = await renderStory(post, nl);
  mkdirSync(`stories/${nl.key}`, { recursive: true });
  const file = `stories/${nl.key}/${new Date().toISOString().slice(0, 10)}-${slug(post.title)}.jpg`;
  writeFileSync(file, jpg);
  writeFileSync(pendingPath(nl), JSON.stringify({ id: post.id, title: post.title, link: post.link, leads, file }, null, 2));
  console.log(`Wrote ${file}`);
  output('skip', 'false');
  output('file', file);
}

/** Instagram only fetches public URLs: put the pending image on S3/CloudFront and remember the URL. */
async function upload(nl) {
  const pending = JSON.parse(readFileSync(pendingPath(nl), 'utf8'));
  pending.url = await hostOnS3(pending.file, `insta-stories/${nl.key}`);
  writeFileSync(pendingPath(nl), JSON.stringify(pending, null, 2));
  console.log(`Uploaded ${pending.url}`);
  output('url', pending.url);
}

async function publish(nl, url) {
  const pending = JSON.parse(readFileSync(pendingPath(nl), 'utf8'));
  url ??= pending.url;
  if (!url) throw new Error('Nothing uploaded yet — run `upload` first or pass the public URL of the image');
  const mediaId = await publishStory(url, nl.instagramUserIdEnv);
  (state[nl.key] ??= []).push({ id: pending.id, title: pending.title, url, leads: pending.leads, mediaId, at: new Date().toISOString() });
  saveState();
  console.log(`[${nl.key}] Published Story ${mediaId} for "${pending.title}"`);
}

/** Local, immediate Story: thumbnail + caption, posted with the newsletter's brand colours and IG account. */
async function custom(nl, image, caption) {
  // An empty caption ('') gives an image-only Story: the picture as large as fits, tilted, no logo or text.
  if (!image || caption === undefined) throw new Error('custom needs an image (path, URL or `clipboard`) and a caption (\'\' for none)');
  caption = caption.replace(/\\n/g, '\n').trim();
  // LINK=<url> shortens the link and adds it under the caption as "👉 is.gd/xyz" (LINK_SLUG=<code> picks the code). Pass the printed short
  // link as LINK in the real run: it is kept as is, so the post matches the preview.
  let link = '';
  if (process.env.LINK) {
    const short = await shortenUrl(process.env.LINK, process.env.LINK_SLUG);
    const target = await checkShortUrl(short, process.env.LINK);
    console.log(`Short link: ${short} → ${target} (checked)`);
    link = linkLine(short);
  }
  if (caption.length > 280) throw new Error(`Caption is ${caption.length} chars — keep it under 280 so it fits below the image`);
  mkdirSync('stories/custom', { recursive: true });
  if (image === 'clipboard') {
    image = await saveClipboardImage();
    console.log(`Clipboard image saved to ${image} (pass this path when posting)`);
  }
  // Without a caption the name comes from the image: a local file's content, or the URL itself.
  const name = caption ? slug(caption) : `image-${createHash('sha1').update(/^https?:/.test(image) ? image : readFileSync(image)).digest('hex').slice(0, 8)}`;
  const file = `stories/custom/${new Date().toISOString().slice(0, 10)}-${name}.jpg`;
  // Panel colours come from the image (imagePalette); PANEL=<css colour> overrides the panel's background.
  const brand = { ...nl.brand, panelOverride: process.env.PANEL };
  writeFileSync(file, await renderCustom(image, caption, brand, process.env.TILT === undefined ? undefined : Number(process.env.TILT), link));
  console.log(`Wrote ${file}`);
  if (process.env.DRY_RUN) return;
  const url = await hostOnS3(file);
  const mediaId = await publishStory(url, nl.instagramUserIdEnv);
  console.log(`[${nl.key}] Published Story ${mediaId} (${url})`);
}

/** Post a local video as a Reel with the given caption (and optional cover image). Not recorded in published.json. */
async function reel(nl, video, caption, cover) {
  if (!video || !caption) throw new Error('reel needs a video file and a caption');
  caption = caption.replace(/\\n/g, '\n').trim();
  if (caption.length > 2200) throw new Error(`Caption is ${caption.length} chars — Instagram allows 2200`);
  if ((caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).length > 30) throw new Error('Instagram allows at most 30 hashtags');
  const { file, info, warnings } = prepareReel(video);
  console.log(`Wrote ${file}: ${info.width}×${info.height}, ${info.duration.toFixed(1)} s, ${info.fps.toFixed(0)} fps, ${info.video}/${info.audio ?? 'no audio'}, ${info.sizeMb.toFixed(1)} MB${info.reencoded ? ' (re-encoded)' : ''}`);
  for (const w of warnings) console.log(`Warning: ${w}`);
  const coverFile = cover && (await prepareCover(cover, file));
  if (coverFile) console.log(`Wrote ${coverFile}`);
  if (process.env.DRY_RUN) return;
  const url = await hostOnS3(file, 'insta-stories/reels');
  const coverUrl = coverFile && (await hostOnS3(coverFile, 'insta-stories/reels'));
  console.log(`Uploaded ${url} — waiting for Instagram to process the video…`);
  const mediaId = await publishReel(url, caption, { instagramUserIdEnv: nl.instagramUserIdEnv, coverUrl });
  console.log(`[${nl.key}] Published Reel ${mediaId} ${await permalink(mediaId).catch(() => '')}`);
}

/** Long-form content → local draft; without DRY_RUN also an unpublished container. A draft dir re-renders that draft. */
async function carousel(nl, source) {
  if (!source) throw new Error('carousel needs a source: URL, file, `clipboard`, `-` (stdin), pasted text or an existing draft directory');
  const isDraftDir = existsSync(`${source}/draft.json`);
  const dir = isDraftDir ? source : await createCarousel(source, nl, (title) => `stories/carousels/${new Date().toISOString().slice(0, 10)}-${slug(title)}`);
  const draft = await rerenderCarousel(dir, nl);
  console.log(`[${nl.key}] Draft ${dir} (world: ${draft.world}, seed: ${draft.seed})`);
  for (const f of draft.images) console.log(`Wrote ${f}`);
  console.log(`Wrote ${draft.video} (${draft.durationS} s, silent until the track is attached)`);
  console.log(`Track: ${draft.audio ? `${draft.audio.artist} - ${draft.audio.title} ${draft.audio.preview ?? ''}` : 'none yet'}`);
  console.log(`Caption:\n${draft.caption}`);
  if (process.env.DRY_RUN) return;
  const { containerId } = await submitCarousel(dir, nl);
  console.log(`[${nl.key}] Draft Reel container ${containerId} is ready and NOT published. It expires in 24 h and isn't visible in the Instagram app.`);
  console.log(`Publish: node src/cli.mjs carousel-publish ${nl.key} ${dir}`);
}

/** Tracks that can be attached through the API: trending ones without a query. */
async function audio(nl, query) {
  for (const t of await searchAudio(query, nl.instagramUserIdEnv)) console.log(`${t.audio_id}  ${Math.round(t.duration_in_ms / 1000)} s  ${t.display_artist} - ${t.title}  ${t.on_platform_audio_preview_link ?? `https://www.instagram.com/reels/audio/${t.audio_id}/`}`);
}

async function carouselPublish(nl, dir) {
  if (!dir) throw new Error('carousel-publish needs a draft directory');
  const mediaId = await publishCarousel(dir, nl);
  console.log(`[${nl.key}] Published Reel ${mediaId} ${await permalink(mediaId).catch(() => '')}`);
}

const [cmd, key, arg, arg2, arg3] = process.argv.slice(2);
try {
  const nl = getNewsletter(key);
  if (cmd === 'generate') await generate(nl);
  else if (cmd === 'upload') await upload(nl);
  else if (cmd === 'publish') await publish(nl, arg);
  else if (cmd === 'custom') await custom(nl, arg, arg2);
  else if (cmd === 'reel') await reel(nl, arg, arg2, arg3);
  else if (cmd === 'carousel') await carousel(nl, arg);
  else if (cmd === 'audio') await audio(nl, arg);
  else if (cmd === 'carousel-publish') await carouselPublish(nl, arg);
  else throw new Error('Usage: node src/cli.mjs generate <newsletter> | upload <newsletter> | publish <newsletter> [url] | custom <newsletter> <image|clipboard> "<caption>" | reel <newsletter> <video> "<caption>" [cover] | carousel <newsletter> <source> | audio <newsletter> [query] | carousel-publish <newsletter> <draft dir>');
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
