import net from 'node:net';

const ALLOWED_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'tiktok.com',
  'www.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
  'm.tiktok.com',
  'instagram.com',
  'www.instagram.com',
  'instagr.am',
  'open.spotify.com',
  'spotify.link',
  'www.spotify.link',
]);

const URL_IN_TEXT_PATTERN = /https?:\/\/[^\s<>"'`]+/i;

export function extractFirstUrl(raw: string): string {
  const match = URL_IN_TEXT_PATTERN.exec(raw);
  if (!match) return raw.trim();
  return match[0].replace(/[),.!?;:\]}]+$/, '');
}

const PRIVATE_HOST_SUFFIXES = ['.local', '.localhost', '.internal', '.home'];

export class UrlValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UrlValidationError';
  }
}

export function isPrivateIPv4(host: string): boolean {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }

  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

export function isPrivateIPv6(host: string): boolean {
  const normalized = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
    return true;
  }
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (normalized.startsWith('::ffff:127.')) return true;
  return false;
}

/**
 * Validasi ketat URL sumber. Hanya HTTPS + allowlist domain resmi yang lolos.
 * Host berupa IP privat, localhost, atau suffix internal selalu ditolak.
 */
export function validateUrl(raw: unknown): URL {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new UrlValidationError('Tautan tidak valid. Masukkan URL video yang lengkap.');
  }

  if (raw.length > 2048) {
    throw new UrlValidationError('Tautan terlalu panjang. Gunakan tautan video asli.');
  }

  let parsed: URL;
  try {
    parsed = new URL(extractFirstUrl(raw));
  } catch {
    throw new UrlValidationError('Tautan tidak valid. Pastikan URL diawali https://.');
  }

  if (parsed.protocol !== 'https:') {
    throw new UrlValidationError('Tautan tidak valid. Hanya tautan HTTPS yang didukung.');
  }

  if (parsed.username || parsed.password) {
    throw new UrlValidationError('Tautan tidak valid. Kredensial di dalam URL tidak diizinkan.');
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');

  if (!host || host === 'localhost' || PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw new UrlValidationError('Tautan tidak valid. Alamat lokal atau privat tidak diizinkan.');
  }

  const withoutBrackets = host.replace(/^\[|\]$/g, '');
  if (net.isIP(withoutBrackets) === 4 && isPrivateIPv4(withoutBrackets)) {
    throw new UrlValidationError('Tautan tidak valid. Alamat IP privat tidak diizinkan.');
  }
  if (net.isIP(withoutBrackets) === 6 && isPrivateIPv6(withoutBrackets)) {
    throw new UrlValidationError('Tautan tidak valid. Alamat IP privat tidak diizinkan.');
  }

  if (!ALLOWED_HOSTS.has(host)) {
    throw new UrlValidationError(
      'Tautan tidak valid. Gunakan tautan dari YouTube, YouTube Music, TikTok, Instagram, atau Spotify.',
    );
  }

  return parsed;
}

export type SupportedPlatform =
  | 'youtube'
  | 'youtube-music'
  | 'tiktok'
  | 'instagram'
  | 'spotify';

export function platformFromUrl(url: URL): SupportedPlatform {
  const host = url.hostname.toLowerCase();
  if (host === 'music.youtube.com') return 'youtube-music';
  if (host === 'open.spotify.com' || host === 'spotify.link' || host === 'www.spotify.link') {
    return 'spotify';
  }
  if (host.includes('youtube') || host === 'youtu.be') return 'youtube';
  if (host.includes('tiktok')) return 'tiktok';
  return 'instagram';
}
