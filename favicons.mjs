import { createHash } from 'node:crypto';

const types = new Set([
  'image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/svg+xml',
  'image/vnd.microsoft.icon', 'image/webp', 'image/x-icon',
]);

function sites(project) {
  return [...new Set([project.localUrl, project.tailnetUrl, project.otherUrl, ...(project.extraUrls ?? []).map(link => link.url)].filter(Boolean))];
}

export function faviconPath(project) {
  const version = createHash('sha256').update(JSON.stringify([sites(project), project.repository])).digest('base64url').slice(0, 12);
  return `/api/projects/${project.id}/favicon?v=${version}`;
}

function sameSite(address, page) {
  const url = URL.parse(address, page);
  return url?.origin === page.origin && !url.username && !url.password ? url : null;
}

async function fetchFrom(start, budget) {
  const signal = AbortSignal.any([budget, AbortSignal.timeout(1200)]);
  let url = start;
  for (let redirects = 0; url && redirects < 4; redirects++) {
    const response = await fetch(url, { redirect: 'manual', signal, headers: { 'user-agent': 'Codash' } });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel();
    url = location ? sameSite(location, url) : null;
  }
}

async function readBytes(response, limit, prefix = false) {
  if (!response.body) return null;
  const chunks = [];
  let remaining = limit;
  for await (const chunk of response.body) {
    if (!prefix && chunk.length > remaining) return null;
    chunks.push(chunk.subarray(0, remaining));
    remaining -= Math.min(chunk.length, remaining);
    if (prefix && !remaining) break;
  }
  return Buffer.concat(chunks);
}

function declaredIcons(html, page) {
  const candidates = new Map();
  for (const [, attributes] of html.matchAll(/<link\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    const attrs = new Map();
    for (const [, key, quoted, single, bare] of attributes.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/g)) {
      attrs.set(key.toLowerCase(), quoted ?? single ?? bare);
    }
    const rel = attrs.get('rel')?.toLowerCase().split(/\s+/) ?? [];
    const normal = rel.includes('icon');
    const href = attrs.get('href');
    if (!href || (!normal && !rel.includes('apple-touch-icon'))) continue;
    const url = sameSite(href.replaceAll('&amp;', '&'), page);
    if (url) candidates.set(url.href, normal ? 0 : 1);
  }
  return [...candidates].sort((a, b) => a[1] - b[1]).slice(0, 4).map(([href]) => href);
}

async function pageIcons(site, signal) {
  const response = await fetchFrom(site, signal);
  const type = response?.headers.get('content-type')?.toLowerCase();
  if (response?.ok && type?.includes('text/html')) {
    const body = await readBytes(response, 96 * 1024, true);
    return declaredIcons(body?.toString('utf8') ?? '', new URL(response.url));
  }
  await response?.body?.cancel();
  return [];
}

async function imageAt(url, signal) {
  const response = await fetchFrom(url, signal);
  const type = response?.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const possibleIco = type === 'application/octet-stream' && url.pathname.toLowerCase().endsWith('.ico');
  if (!response?.ok || (!types.has(type) && !possibleIco)) {
    await response?.body?.cancel();
    return null;
  }
  const body = await readBytes(response, 512 * 1024);
  if (!body?.length) return null;
  if (possibleIco && (body.length < 4 || body.readUInt32LE(0) !== 0x00010000)) return null;
  return { body, type: possibleIco ? 'image/x-icon' : type };
}

export async function loadFavicon(project) {
  const signal = AbortSignal.timeout(4200);
  const tried = new Set();
  for (const address of sites(project)) {
    const site = new URL(address);
    const declared = await pageIcons(site, signal).catch(() => []);
    for (const href of [...declared, new URL('/favicon.ico', site).href]) {
      if (tried.has(href)) continue;
      tried.add(href);
      const icon = await imageAt(new URL(href), signal).catch(() => null);
      if (icon) return icon;
      if (signal.aborted) return null;
    }
  }
  return null;
}
