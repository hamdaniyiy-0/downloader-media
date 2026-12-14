import dns from 'node:dns/promises';
import net from 'node:net';
import { writeFile } from 'node:fs/promises';
import { MediaError } from './mediaError.js';
import { isPrivateIPv4, isPrivateIPv6 } from './validateUrl.js';

/**
 * Pengunduh cover art resmi (YouTube/Spotify CDN) untuk disematkan ke MP3.
 * Allowlist host + pengecekan IP privat di setiap redirect (anti-SSRF).
 */

const ALLOWED_ARTWORK_SUFFIXES = [
  'ytimg.com',
  'googleusercontent.com',
  'ggpht.com',
  'scdn.co',
  'spotifycdn.com',
  'spotifycdn.net',
];

const PRIVATE_HOST_SUFFIXES = ['.local', '.localhost', '.internal', '.home'];
const MAX_REDIRECTS = 3;
const MAX_ARTWORK_BYTES = 6 * 1024 * 1024;
const ARTWORK_TIMEOUT_MS = 15_000;
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CONTENT_TYPE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

const URL_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif']);

function isAllowedArtworkHost(host: string): boolean {
  return ALLOWED_ARTWORK_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

async function assertAllowedArtworkUrl(rawUrl: string | URL): Promise<URL> {
  let parsed: URL;
  try {
    parsed = rawUrl instanceof URL ? rawUrl : new URL(rawUrl);
  } catch {
    throw new MediaError('URL cover art tidak valid.', 400);
  }

  if (parsed.protocol !== 'https:') {
    throw new MediaError('Cover art harus memakai HTTPS.', 400);
  }
  if (parsed.username || parsed.password) {
    throw new MediaError('Cover art tidak boleh memuat kredensial.', 400);
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (
    !host ||
    host === 'localhost' ||
    PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
    !isAllowedArtworkHost(host)
  ) {
    throw new MediaError('Host cover art tidak termasuk CDN resmi yang diizinkan.', 400);
  }

  const bareHost = host.replace(/^\[|\]$/g, '');
  if (net.isIP(bareHost) === 4 && isPrivateIPv4(bareHost)) {
    throw new MediaError('Cover art mengarah ke IP privat.', 400);
  }
  if (net.isIP(bareHost) === 6 && isPrivateIPv6(bareHost)) {
    throw new MediaError('Cover art mengarah ke IP privat.', 400);
  }

  if (!net.isIP(bareHost)) {
    let addresses: Array<{ address: string; family: number }>;
    try {
      addresses = await dns.lookup(bareHost, { all: true, verbatim: true });
    } catch (error) {
      throw new MediaError(
        'Host cover art tidak dapat diverifikasi.',
        502,
        error instanceof Error ? error.message : String(error),
      );
    }
    for (const address of addresses) {
      if (net.isIP(address.address) === 4 && isPrivateIPv4(address.address)) {
        throw new MediaError('Cover art mengarah ke IP privat.', 400);
      }
      if (net.isIP(address.address) === 6 && isPrivateIPv6(address.address)) {
        throw new MediaError('Cover art mengarah ke IP privat.', 400);
      }
    }
  }

  return parsed;
}

function extensionFor(contentType: string | null, url: URL): string {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (CONTENT_TYPE_EXTENSIONS[type]) return CONTENT_TYPE_EXTENSIONS[type];

  const ext = url.pathname.split('.').pop()?.toLowerCase() ?? '';
  return URL_EXTENSIONS.has(ext) ? ext : 'jpg';
}

/**
 * Download cover art ke `destinationBase` + ekstensi sesuai content-type.
 * Mengembalikan path file, atau null jika cover tidak tersedia (unduhan MP3
 * tetap dilanjutkan tanpa sampul).
 */
export async function downloadCoverArt(
  rawUrl: string,
  destinationBase: string,
  options: { signal?: AbortSignal } = {},
): Promise<string | null> {
  if (!rawUrl || !/^https:\/\//i.test(rawUrl)) return null;
  if (options.signal?.aborted) throw abortError();

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ARTWORK_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let currentUrl = await assertAllowedArtworkUrl(rawUrl);

    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      let response: Response;
      try {
        response = await fetch(currentUrl, {
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
            'User-Agent': BROWSER_USER_AGENT,
          },
        });
      } catch (error) {
        if (options.signal?.aborted) throw abortError();
        if (timedOut) throw new MediaError('Permintaan cover art melebihi batas waktu.', 504);
        throw new MediaError(
          'Gagal menghubungi CDN cover art.',
          502,
          error instanceof Error ? error.message : String(error),
        );
      }

      if (isRedirectStatus(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => undefined);
        if (!location) {
          throw new MediaError('Pengalihan cover art tanpa tujuan.', 502);
        }
        currentUrl = await assertAllowedArtworkUrl(new URL(location, currentUrl));
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        console.warn(`[cover] CDN cover membalas HTTP ${response.status}. Lanjut tanpa sampul.`);
        return null;
      }

      const declared = Number(response.headers.get('content-length') ?? '0');
      if (Number.isFinite(declared) && declared > MAX_ARTWORK_BYTES) {
        await response.body?.cancel().catch(() => undefined);
        console.warn('[cover] File cover terlalu besar. Lanjut tanpa sampul.');
        return null;
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length === 0) return null;
      if (buffer.length > MAX_ARTWORK_BYTES) {
        console.warn('[cover] File cover terlalu besar. Lanjut tanpa sampul.');
        return null;
      }

      const extension = extensionFor(response.headers.get('content-type'), currentUrl);
      const filePath = `${destinationBase}.${extension}`;
      await writeFile(filePath, buffer);
      return filePath;
    }

    console.warn('[cover] Terlalu banyak pengalihan cover art. Lanjut tanpa sampul.');
    return null;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
