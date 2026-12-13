import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { STORY } from './config.mjs';
import { composeCustom } from './layout.mjs';

const LOGO_HEIGHT = 72;

const osa = (...lines) => execFileSync('osascript', lines.flatMap((l) => ['-e', l]), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/**
 * Save the macOS clipboard's image as stories/custom/clipboard-<hash>.png and return that path, so the
 * dry run and the real run read the same file even if the clipboard changes in between. A file copied in
 * Finder wins over the clipboard's picture data (which is then just the file's icon).
 */
export async function saveClipboardImage() {
  let raw;
  try {
    raw = readFileSync(osa('POSIX path of (the clipboard as «class furl»)'));
  } catch {
    const tmp = `stories/custom/.clipboard-${process.pid}`;
    mkdirSync('stories/custom', { recursive: true });
    for (const cls of ['«class PNGf»', 'JPEG picture', 'TIFF picture']) {
      try {
        osa(`set f to open for access POSIX file "${process.cwd()}/${tmp}" with write permission`, 'set eof f to 0', `write (the clipboard as ${cls}) to f`, 'close access f');
        raw = readFileSync(tmp);
        break;
      } catch {
        try { osa(`close access POSIX file "${process.cwd()}/${tmp}"`); } catch {}
      }
    }
    rmSync(tmp, { force: true });
  }
  if (!raw?.length) throw new Error('No image on the clipboard (copy an image or an image file first)');
  const file = `stories/custom/clipboard-${createHash('sha1').update(raw).digest('hex').slice(0, 8)}.png`;
  writeFileSync(file, await sharp(raw).png().toBuffer());
  return file;
}

/**
 * Colours for the caption panel, the borders and the link, taken from the picture itself, so every Story
 * matches its screenshot instead of a fixed brand palette. Hues are counted on a 64×64 copy, each pixel
 * weighted by how vivid it is (saturated, mid-lightness); the two strongest hues become a dark diagonal
 * gradient behind the white text. A grey picture gets a neutral, slightly cool palette.
 */
export async function imagePalette(png) {
  const { data, info } = await sharp(png).resize(64, 64, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const BINS = 36;
  const weight = new Array(BINS).fill(0);
  const sat = new Array(BINS).fill(0);
  for (let i = 0; i < data.length; i += info.channels) {
    const [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
    if (d < 0.08) continue;
    const s = d / (1 - Math.abs(2 * l - 1));
    const hue = (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
    const w = s * (1 - Math.abs(2 * l - 1));
    const bin = Math.floor(hue / (360 / BINS)) % BINS;
    weight[bin] += w;
    sat[bin] += s * w;
  }
  const total = weight.reduce((a, b) => a + b, 0);
  // Under ~3% vivid pixels the picture is effectively grey: don't invent a colour it doesn't have.
  if (total < 64 * 64 * 0.03) {
    return { panel: 'linear-gradient(135deg, rgba(28, 30, 38, 0.9), rgba(14, 15, 20, 0.9))', accent: 'hsl(220, 10%, 55%)', urlColor: 'hsl(220, 20%, 85%)' };
  }
  // Smooth over neighbouring bins so one hue split across two bins still wins.
  const score = weight.map((w, i) => w + 0.5 * (weight[(i + BINS - 1) % BINS] + weight[(i + 1) % BINS]));
  const order = score.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]);
  const hueOf = (bin) => Math.round((bin + 0.5) * (360 / BINS));
  const h1 = hueOf(order[0][1]);
  // Second colour: the strongest hue at least 40° away, if it's reasonably present; else a neighbour of the first.
  const far = order.find(([v, i]) => Math.min(Math.abs(hueOf(i) - h1), 360 - Math.abs(hueOf(i) - h1)) >= 40 && v >= order[0][0] * 0.25);
  const h2 = far ? hueOf(far[1]) : (h1 + 30) % 360;
  const s1 = Math.round(Math.min(70, Math.max(35, (sat[order[0][1]] / weight[order[0][1]]) * 70)));
  return {
    panel: `linear-gradient(135deg, hsla(${h1}, ${s1}%, 17%, 0.9), hsla(${h2}, ${s1}%, 11%, 0.9))`,
    accent: `hsl(${h1}, 75%, 62%)`,
    urlColor: `hsl(${h1}, 90%, 82%)`,
  };
}

/**
 * Ad-hoc Story from a thumbnail (local path or http URL) and a caption → 1080x1920 JPEG. No AI calls.
 * `tilt` rotates the caption panel by that many degrees, like a loose handwritten note. `link` is an
 * optional extra line under the caption (see linkLine() in shorten.mjs).
 */
export async function renderCustom(input, caption, brand, tilt = 0, link = '') {
  const raw = /^https?:\/\//.test(input)
    ? Buffer.from(await (await fetch(input)).arrayBuffer())
    : readFileSync(input);
  const png = await sharp(raw).rotate().png().toBuffer();
  const { width, height } = await sharp(png).metadata();
  // Panel, borders and link take their colours from the picture; PANEL (brand.panelOverride) still wins.
  brand = { ...brand, ...(await imagePalette(png)), ...(brand.panelOverride ? { panel: brand.panelOverride } : {}) };
  // Background: the same picture, cropped to 9:16, blurred and darkened so the card and caption stand out.
  const background = await sharp(png)
    .resize(STORY.width, STORY.height, { fit: 'cover' })
    .blur(40)
    .modulate({ brightness: 0.45 })
    .png()
    .toBuffer();
  // Resize once with Lanczos (the Przeprogramowani wordmark is only 313×46) rather than letting resvg stretch it.
  const logo = brand.logo && (await sharp(brand.logo).resize({ height: brand.logoHeight ?? LOGO_HEIGHT, kernel: 'lanczos3' }).png().toBuffer({ resolveWithObject: true }));
  const story = await composeCustom(background, { png, width, height }, caption, brand, logo && { png: logo.data, width: logo.info.width, height: logo.info.height }, tilt, link);
  return sharp(story).jpeg({ quality: 92 }).toBuffer();
}
