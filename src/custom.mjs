import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { STORY } from './config.mjs';
import { composeCustom } from './layout.mjs';

// pango (via sharp) measures caption lines; point it at the bundled fonts instead of a system config.
process.env.FONTCONFIG_FILE ??= new URL('../assets/fonts/fonts.conf', import.meta.url).pathname;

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
    // Instagram's classic look for a black-and-white picture: black text on white.
    return { panel: 'linear-gradient(135deg, rgba(28, 30, 38, 0.9), rgba(14, 15, 20, 0.9))', accent: 'hsl(220, 10%, 55%)', urlColor: 'hsl(220, 20%, 85%)', highlight: '#ffffff', highlightText: '#111111' };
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
    // Caption line background: the picture's main hue, bright like Instagram's text highlight.
    highlight: hslHex(h1, 70, 48),
    highlightText: luminance(hslHex(h1, 70, 48)) > 0.45 ? '#111111' : '#ffffff',
  };
}

function hslHex(h, s, l) {
  s /= 100; l /= 100;
  const f = (n) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return `#${[f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

// Caption text is drawn in Inter Bold, like Instagram's own text tool; lines are at most this wide.
const CAPTION_WIDTH = 860;

/** Width in px of `text` in Inter Bold at `size` px, measured with pango. Emoji count as two wide letters. */
async function textWidth(text, size) {
  const safe = text.replace(/\p{Extended_Pictographic}\uFE0F?/gu, 'MM').replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const { width } = await sharp({ text: { text: safe, font: `Inter Bold ${size}`, fontfile: 'assets/fonts/Inter-Bold.ttf', dpi: 72 } }).metadata();
  return width;
}

/** Break the caption into lines no wider than `max` px, keeping the user's own line breaks. */
async function wrap(caption, size, max = CAPTION_WIDTH) {
  const lines = [];
  for (const para of caption.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && (await textWidth(next, size)) > max) { lines.push(line); line = word; } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

/** Caption lines and font size: big for short captions, smaller for long ones, shrunk until every line fits. */
async function layoutCaption(caption) {
  let size = caption.length <= 50 ? 64 : caption.length <= 100 ? 56 : caption.length <= 180 ? 46 : 40;
  for (;; size -= 4) {
    let lines = await wrap(caption, size);
    const widths = await Promise.all(lines.map((l) => textWidth(l, size)));
    if (Math.max(...widths) <= CAPTION_WIDTH || size <= 28) {
      // Balance: the narrowest width that still gives the same number of lines, so no word hangs alone.
      for (let max = CAPTION_WIDTH - 40; max > 300; max -= 40) {
        const tighter = await wrap(caption, size, max);
        if (tighter.length > lines.length || (await Promise.all(tighter.map((l) => textWidth(l, size)))).some((w) => w > max)) break;
        lines = tighter;
      }
      return { lines, size };
    }
  }
}

/** Small deterministic angles from the caption, so a preview and its post look the same but Stories differ. */
function looseAngles(seedText) {
  const hash = createHash('sha1').update(seedText).digest();
  const pick = (byte, min, max) => min + (hash[byte] / 255) * (max - min);
  const sign = hash[0] & 1 ? 1 : -1;
  return { thumbTilt: +(sign * pick(1, 0.6, 1.8)).toFixed(2), captionTilt: +(-sign * pick(2, 1.5, 3.5)).toFixed(2) };
}

/**
 * Ad-hoc Story from a thumbnail (local path or http URL) and a caption → 1080x1920 JPEG. No AI calls.
 * The screenshot and the caption sit at slight, opposite angles and the caption uses Instagram-style
 * per-line highlights, so the Story looks put together by hand rather than templated. `tilt` (degrees)
 * overrides the caption's angle; `link` is an optional chip under the caption (see linkLine() in shorten.mjs).
 */
export async function renderCustom(input, caption, brand, tilt, link = '') {
  const raw = /^https?:\/\//.test(input)
    ? Buffer.from(await (await fetch(input)).arrayBuffer())
    : readFileSync(input);
  const png = await sharp(raw).rotate().png().toBuffer();
  const { width, height } = await sharp(png).metadata();
  // Panel, borders and link take their colours from the picture; PANEL (brand.panelOverride) still wins.
  brand = { ...brand, ...(await imagePalette(png)), ...(brand.panelOverride ? { highlight: brand.panelOverride } : {}) };
  // Background: the same picture, cropped to 9:16, blurred and darkened so the card and caption stand out.
  const background = await sharp(png)
    .resize(STORY.width, STORY.height, { fit: 'cover' })
    .blur(40)
    .modulate({ brightness: 0.45 })
    .png()
    .toBuffer();
  // Resize once with Lanczos (the Przeprogramowani wordmark is only 313×46) rather than letting resvg stretch it.
  const imageOnly = !caption;
  const logo = !imageOnly && brand.logo && (await sharp(brand.logo).resize({ height: brand.logoHeight ?? LOGO_HEIGHT, kernel: 'lanczos3' }).png().toBuffer({ resolveWithObject: true }));
  const look = looseAngles(caption || png.toString('base64'));
  if (imageOnly) look.thumbTilt = tilt ?? +(Math.sign(look.thumbTilt) * (2 + Math.abs(look.thumbTilt))).toFixed(2);
  else if (tilt !== undefined) look.captionTilt = tilt;
  const text = imageOnly ? { lines: [], size: 0, link } : { ...(await layoutCaption(caption)), link };
  const story = await composeCustom(background, { png, width, height }, text, brand, logo && { png: logo.data, width: logo.info.width, height: logo.info.height }, look);
  return sharp(story).jpeg({ quality: 92 }).toBuffer();
}
