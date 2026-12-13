// Link shortening for captions. is.gd (no key, plain-text answer) is the main service: it keeps custom codes
// of up to 30 characters (`shorturl`, e.g. is.gd/10xworkflow, easy to retype). da.gd (open source,
// https://github.com/dagd/dagd) is the fallback; it cuts codes to 10 characters, so it only gets codes that fit.
const q = (slug) => (slug ? `&shorturl=${encodeURIComponent(slug)}` : '');
const SHORTENERS = [
  { host: 'is.gd', maxSlug: 30, api: (url, slug) => `https://is.gd/create.php?format=simple&url=${encodeURIComponent(url)}${q(slug)}` },
  { host: 'da.gd', maxSlug: 10, api: (url, slug) => `https://da.gd/s?url=${encodeURIComponent(url)}${q(slug)}` },
];
const SHORT_HOSTS = SHORTENERS.map((s) => s.host);

/**
 * Return a short https URL for `url` (with the custom code `slug` if given), trying each shortener in turn.
 * A link that is already short is returned as is, so the real run can reuse the dry run's link.
 */
export async function shortenUrl(url, slug) {
  if (!/^https?:\/\//.test(url)) throw new Error(`Not a link: ${url}`);
  if (slug && !/^[A-Za-z0-9_]{3,30}$/.test(slug)) throw new Error(`LINK_SLUG "${slug}": use 3-30 letters, digits or _`);
  if (SHORT_HOSTS.includes(new URL(url).host)) return url;
  const errors = [];
  for (const { host, maxSlug, api } of SHORTENERS) {
    if (slug?.length > maxSlug) continue;
    try {
      const res = await fetch(api(url, slug), { signal: AbortSignal.timeout(10_000) });
      const body = (await res.text()).trim();
      if (res.ok && /^https?:\/\/\S+$/.test(body) && (!slug || body.endsWith(`/${slug}`))) return body;
      errors.push(`${host}: ${res.status} ${body.slice(0, 80)}`);
    } catch (e) {
      errors.push(`${host}: ${e.message}`);
    }
  }
  throw new Error(`Could not shorten ${url} (${errors.join('; ')})`);
}

/**
 * Open the short link without following it and check that it redirects (to `expected`, when known).
 * Returns the target. Run before every render, so a broken or mistyped link never reaches a Story.
 */
export async function checkShortUrl(short, expected) {
  const res = await fetch(short, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  const target = res.headers.get('location');
  if (res.status < 300 || res.status >= 400 || !target) throw new Error(`${short} does not redirect (HTTP ${res.status}) — nothing was rendered or posted`);
  if (SHORT_HOSTS.includes(new URL(target, short).host)) throw new Error(`${short} redirects to another short link (${target})`);
  if (expected && !SHORT_HOSTS.includes(new URL(expected).host) && target !== expected) throw new Error(`${short} redirects to ${target}, not ${expected}`);
  return target;
}

/** Caption line for a link: 👉 plus the short URL without its scheme (people retype it, they can't tap it). */
export const linkLine = (shortUrl) => `👉 ${shortUrl.replace(/^https?:\/\//, '')}`;
