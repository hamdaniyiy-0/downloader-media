import dns from 'node:dns/promises';
import net from 'node:net';
import { MediaError } from './mediaError.js';
import { isPrivateIPv4, isPrivateIPv6 } from './validateUrl.js';

const ALLOWED_MEDIA_CDN_SUFFIXES = [
  'tiktokcdn.com',
  'tiktokcdn-us.com',
  'tiktokcdn-eu.com',
  'tiktokcdn-va.com',
  'tiktokv.com',
  'ibytedtos.com',
  'byteoversea.com',
  'byteimg.com',
  'tikwm.com',
  'cdninstagram.com',
  'fbcdn.net',
];

const PRIVATE_HOST_SUFFIXES = ['.local', '.localhost', '.internal', '.home'];
const MAX_REDIRECTS = 4;
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif']);

function isAllowedCdnHost(host: string): boolean {
  return ALLOWED_MEDIA_CDN_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

/**
 * Validasi URL media dari CDN resmi + blokir localhost/IP privat (anti-SSRF).
 * Dipakai oleh proxy foto dan streaming ZIP.
 */
export async function assertAllowedMediaUrl(rawUrl: unknown): Promise<URL> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new MediaError('URL media tidak valid.', 400);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new MediaError('URL media tidak valid.', 400);
  }

  if (parsed.protocol !== 'https:') {
    throw new MediaError('URL media harus memakai HTTPS.', 400);
  }
  if (parsed.username || parsed.password) {
    throw new MediaError('URL media tidak boleh memuat kredensial.', 400);
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (
    !host ||
    host === 'localhost' ||
    PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new MediaError('URL media mengarah ke alamat lokal/privat.', 400);
  }

  if (!isAllowedCdnHost(host)) {
    throw new MediaError('Host media tidak termasuk CDN yang diizinkan.', 400);
  }

  const bareHost = host.replace(/^\[|\]$/g, '');
  if (net.isIP(bareHost) === 4 && isPrivateIPv4(bareHost)) {
    throw new MediaError('URL media mengarah ke IP privat.', 400);
  }
  if (net.isIP(bareHost) === 6 && isPrivateIPv6(bareHost)) {
    throw new MediaError('URL media mengarah ke IP privat.', 400);
  }

  if (!net.isIP(bareHost)) {
    let addresses: Array<{ address: string; family: number }>;
    try {
      addresses = await dns.lookup(bareHost, { all: true, verbatim: true });
    } catch (error) {
      throw new MediaError('Host media tidak dapat diverifikasi.', 502, errorMessage(error));
    }
    for (const address of addresses) {
      if (net.isIP(address.address) === 4 && isPrivateIPv4(address.address)) {
        throw new MediaError('URL media mengarah ke IP privat.', 400);
      }
      if (net.isIP(address.address) === 6 && isPrivateIPv6(address.address)) {
        throw new MediaError('URL media mengarah ke IP privat.', 400);
      }
    }
  }

  return parsed;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

export interface AllowedMediaResponse {
  response: Response;
  finalUrl: URL;
  dispose: () => void;
}

/**
 * Fetch media CDN dengan validasi allowlist di setiap redirect dan timeout
 * yang tetap aktif selama body dibaca.
 */
export async function openAllowedMedia(
  rawUrl: unknown,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<AllowedMediaResponse> {
  if (options.signal?.aborted) throw abortError();

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 60_000;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  const dispose = () => {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  };

  try {
    let currentUrl = await assertAllowedMediaUrl(rawUrl);
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      let response: Response;
      const referer = /instagram|fbcdn/.test(currentUrl.hostname)
        ? 'https://www.instagram.com/'
        : 'https://www.tiktok.com/';
      try {
        response = await fetch(currentUrl, {
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            Accept: 'image/avif,image/webp,image/*,video/*,*/*;q=0.8',
            Referer: referer,
            'User-Agent': BROWSER_USER_AGENT,
          },
        });
      } catch (error) {
        dispose();
        if (options.signal?.aborted) throw abortError();
        if (timedOut) throw new MediaError('Permintaan media CDN melebihi batas waktu.', 504);
        throw new MediaError('Gagal menghubungi CDN media.', 502, errorMessage(error));
      }

      if (isRedirectStatus(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => undefined);
        if (!location) {
          dispose();
          throw new MediaError('Pengalihan CDN media tanpa tujuan.', 502);
        }
        currentUrl = await assertAllowedMediaUrl(new URL(location, currentUrl).toString());
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        dispose();
        throw new MediaError(`CDN media membalas HTTP ${response.status}.`, 502);
      }

      return { response, finalUrl: currentUrl, dispose };
    }

    dispose();
    throw new MediaError('Terlalu banyak pengalihan dari CDN media.', 502);
  } catch (error) {
    dispose();
    throw error;
  }
}

export function detectImageExtension(contentType: string | null, url: URL): string {
  const type = (contentType ?? '').toLowerCase();
  if (type.includes('image/png')) return 'png';
  if (type.includes('image/webp')) return 'webp';
  if (type.includes('image/gif')) return 'gif';
  if (type.includes('image/avif')) return 'avif';
  if (type.includes('image/jpeg') || type.includes('image/jpg')) return 'jpg';

  const ext = url.pathname.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_EXTENSIONS.has(ext) ? ext : 'jpg';
}

export function sanitizeMediaName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 100)
    .trim();
  return cleaned || fallback;
}
