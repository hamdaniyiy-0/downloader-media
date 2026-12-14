import { MediaError } from './mediaError.js';
import { validateUrl } from './validateUrl.js';

/**
 * Ekstraktor metadata publik Spotify (track, album, playlist) tanpa API key.
 * Sumber data: halaman embed resmi open.spotify.com yang memuat JSON
 * `__NEXT_DATA__`. Tidak ada audio Spotify yang diunduh — hanya metadata
 * (judul, artis, album, durasi, cover) untuk dicocokkan dengan audio publik.
 */

const SPOTIFY_PAGE_HOST = 'open.spotify.com';
const SPOTIFY_SHORT_HOSTS = new Set(['spotify.link', 'www.spotify.link']);
const SPOTIFY_TIMEOUT_MS = 12_000;
const SPOTIFY_MAX_BYTES = 4 * 1024 * 1024;
const SPOTIFY_MAX_REDIRECTS = 3;
export const SPOTIFY_COLLECTION_LIMIT = 25;
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SPOTIFY_ID_PATTERN = /^[A-Za-z0-9]{10,40}$/;
export type SpotifyKind = 'track' | 'album' | 'playlist';

interface SpotifyImageSource {
  url?: string;
  width?: number;
  height?: number;
  maxWidth?: number;
  maxHeight?: number;
}

interface SpotifyArtist {
  name?: string;
}

interface SpotifyTrackEntry {
  uri?: string;
  id?: string;
  title?: string;
  name?: string;
  subtitle?: string;
  duration?: number;
  artists?: SpotifyArtist[];
  coverArt?: { sources?: SpotifyImageSource[] };
  visualIdentity?: { image?: SpotifyImageSource[] };
}

interface SpotifyEntity {
  type?: string;
  name?: string;
  title?: string;
  subtitle?: string;
  duration?: number;
  uri?: string;
  id?: string;
  artists?: SpotifyArtist[];
  album?: { name?: string };
  coverArt?: { sources?: SpotifyImageSource[] };
  visualIdentity?: { image?: SpotifyImageSource[] };
  trackList?: SpotifyTrackEntry[];
}

interface SpotifyNextData {
  props?: {
    pageProps?: {
      state?: {
        data?: {
          entity?: SpotifyEntity;
          defaultEntity?: SpotifyEntity;
        };
      };
    };
  };
}

export interface SpotifyTrackData {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSeconds: number;
  thumbnailUrl: string;
}

export interface SpotifyPlaylistData {
  title: string;
  sourceUrl: string;
  items: Array<{
    id: string;
    url: string;
    title: string;
    author: string;
    durationSeconds: number;
    thumbnailUrl: string;
  }>;
}

export function isSpotifyHost(host: string): boolean {
  return host === SPOTIFY_PAGE_HOST || SPOTIFY_SHORT_HOSTS.has(host);
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeWhitespace(value: string | undefined): string {
  return (value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function joinArtists(entity: SpotifyEntity): string {
  const names = (entity.artists ?? [])
    .map((artist) => normalizeWhitespace(artist.name))
    .filter(Boolean);
  if (names.length > 0) return names.join(', ');
  return normalizeWhitespace(entity.subtitle);
}

interface SpotifyImageEntity {
  coverArt?: { sources?: SpotifyImageSource[] };
  visualIdentity?: { image?: SpotifyImageSource[] };
}

function pickImage(entity: SpotifyImageEntity): string {
  const sources = [
    ...(entity.coverArt?.sources ?? []),
    ...(entity.visualIdentity?.image ?? []),
  ].filter((source) => typeof source.url === 'string' && source.url.startsWith('https://'));

  const best = sources.sort((a, b) => {
    const area = (source: SpotifyImageSource) =>
      (source.width ?? source.maxWidth ?? 0) * (source.height ?? source.maxHeight ?? 0);
    return area(b) - area(a);
  })[0];
  return best?.url ?? '';
}

function parseEmbedKind(pathname: string): { kind: SpotifyKind; id: string } | null {
  const segments = pathname.split('/').filter(Boolean);
  while (segments.length > 0 && segments[0].startsWith('intl-')) {
    segments.shift();
  }
  const [kind, id] = segments;
  if (
    (kind === 'track' || kind === 'album' || kind === 'playlist') &&
    id &&
    SPOTIFY_ID_PATTERN.test(id)
  ) {
    return { kind, id };
  }
  return null;
}

async function readLimitedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new MediaError('Halaman Spotify terlalu besar untuk diproses.', 502);
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new MediaError('Halaman Spotify terlalu besar untuk diproses.', 502);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.releaseLock();
  }
}

async function fetchWithTimeout(
  url: URL,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Response> {
  if (options.signal?.aborted) throw abortError();

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? SPOTIFY_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    return response;
  } catch (error) {
    if (options.signal?.aborted) throw abortError();
    if (timedOut) throw new MediaError('Permintaan ke Spotify melebihi batas waktu.', 504);
    throw new MediaError('Gagal menghubungi Spotify.', 502, errorMessage(error));
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Resolusi tautan pendek spotify.link secara aman: setiap hop wajib HTTPS,
 * melewati allowlist host (validateUrl juga memblokir IP privat/localhost),
 * maksimal 3 pengalihan, dengan timeout.
 */
export async function resolveSpotifyUrl(url: URL, signal?: AbortSignal): Promise<URL> {
  let current = url;

  for (let hop = 0; hop <= SPOTIFY_MAX_REDIRECTS; hop += 1) {
    const host = current.hostname.toLowerCase().replace(/\.$/, '');
    if (host === SPOTIFY_PAGE_HOST) return current;
    if (!SPOTIFY_SHORT_HOSTS.has(host)) {
      throw new MediaError('Tautan Spotify tidak valid.', 400);
    }

    let response: Response;
    try {
      response = await fetchWithTimeout(current, { signal });
    } catch (error) {
      if (signal?.aborted) throw abortError();
      throw error;
    }

    const location = response.headers.get('location');
    await response.body?.cancel().catch(() => undefined);

    if (response.status >= 300 && response.status < 400 && location) {
      let next: URL;
      try {
        next = validateUrl(new URL(location, current).toString());
      } catch (error) {
        throw new MediaError(
          'Tautan pendek Spotify mengarah ke alamat yang tidak diizinkan.',
          400,
          errorMessage(error),
        );
      }
      current = next;
      continue;
    }

    throw new MediaError(
      'Tautan pendek Spotify tidak dapat dibuka. Gunakan tautan track/album/playlist langsung.',
      422,
    );
  }

  throw new MediaError('Terlalu banyak pengalihan dari tautan pendek Spotify.', 502);
}

function extractNextData(html: string): SpotifyEntity {
  const marker = html.indexOf('id="__NEXT_DATA__"');
  if (marker < 0) {
    throw new MediaError('Metadata Spotify tidak ditemukan pada halaman publik.', 422);
  }
  const open = html.indexOf('>', marker);
  const close = html.indexOf('</script>', open + 1);
  if (open < 0 || close < 0) {
    throw new MediaError('Metadata Spotify tidak dapat dibaca.', 422);
  }

  let parsed: SpotifyNextData;
  try {
    parsed = JSON.parse(html.slice(open + 1, close)) as SpotifyNextData;
  } catch {
    throw new MediaError('Metadata Spotify tidak dapat dibaca.', 422);
  }

  const data = parsed.props?.pageProps?.state?.data;
  const entity = data?.entity ?? data?.defaultEntity;
  if (!entity || typeof entity !== 'object') {
    throw new MediaError('Metadata Spotify kosong atau tidak publik.', 422);
  }
  return entity;
}

async function fetchEntity(
  kind: SpotifyKind,
  id: string,
  signal?: AbortSignal,
): Promise<SpotifyEntity> {
  const embedUrl = new URL(`https://${SPOTIFY_PAGE_HOST}/embed/${kind}/${id}`);
  const response = await fetchWithTimeout(embedUrl, { signal });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    const status = response.status === 404 ? 404 : 502;
    throw new MediaError(
      response.status === 404
        ? 'Konten Spotify tidak ditemukan atau tidak publik.'
        : `Spotify membalas HTTP ${response.status}. Coba lagi beberapa saat lagi.`,
      status,
    );
  }
  const html = await readLimitedText(response, SPOTIFY_MAX_BYTES);
  return extractNextData(html);
}

function entityToTrack(
  entity: SpotifyEntity,
  kind: SpotifyKind,
  id: string,
  albumHint: string,
): SpotifyTrackData {
  const title = normalizeWhitespace(entity.name ?? entity.title);
  if (!title) {
    throw new MediaError('Judul lagu Spotify tidak dapat dibaca.', 422);
  }
  const durationMs = Number(entity.duration);
  const albumFromEntity = normalizeWhitespace(entity.album?.name);
  return {
    id,
    title,
    artist: joinArtists(entity) || 'Tidak diketahui',
    album: kind === 'album' ? normalizeWhitespace(entity.name) : albumFromEntity || albumHint,
    durationSeconds:
      Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs / 1000) : 0,
    thumbnailUrl: pickImage(entity),
  };
}

export async function inspectSpotifyTrack(
  url: URL,
  signal?: AbortSignal,
): Promise<SpotifyTrackData> {
  const resolved = await resolveSpotifyUrl(url, signal);
  const parsed = parseEmbedKind(resolved.pathname);
  if (!parsed) {
    throw new MediaError(
      'Tautan Spotify tidak valid. Gunakan tautan track, album, atau playlist publik.',
      400,
    );
  }
  if (parsed.kind !== 'track') {
    throw new MediaError(
      `Tautan Spotify berupa ${parsed.kind}. Muat sebagai daftar lagu agar bisa memilih track.`,
      422,
    );
  }

  const entity = await fetchEntity('track', parsed.id, signal);
  const albumHint = normalizeWhitespace(resolved.searchParams.get('album') ?? '').slice(0, 120);
  return entityToTrack(entity, 'track', parsed.id, albumHint);
}

export async function inspectSpotifyCollection(
  url: URL,
  signal?: AbortSignal,
): Promise<SpotifyPlaylistData> {
  const resolved = await resolveSpotifyUrl(url, signal);
  const parsed = parseEmbedKind(resolved.pathname);
  if (!parsed) {
    throw new MediaError(
      'Tautan Spotify tidak valid. Gunakan tautan track, album, atau playlist publik.',
      400,
    );
  }

  if (parsed.kind === 'track') {
    const track = await inspectSpotifyTrack(resolved, signal);
    return {
      title: track.title,
      sourceUrl: resolved.toString(),
      items: [
        {
          id: track.id,
          url: `https://${SPOTIFY_PAGE_HOST}/track/${track.id}`,
          title: track.title,
          author: track.artist,
          durationSeconds: track.durationSeconds,
          thumbnailUrl: track.thumbnailUrl,
        },
      ],
    };
  }

  const entity = await fetchEntity(parsed.kind, parsed.id, signal);
  const albumName =
    parsed.kind === 'album' ? normalizeWhitespace(entity.name ?? entity.title) : '';

  const items: SpotifyPlaylistData['items'] = [];
  for (const entry of entity.trackList ?? []) {
    if (items.length >= SPOTIFY_COLLECTION_LIMIT) break;

    const uri = entry.uri ?? '';
    const id = SPOTIFY_ID_PATTERN.test(entry.id ?? '')
      ? (entry.id as string)
      : uri.startsWith('spotify:track:')
        ? uri.slice('spotify:track:'.length)
        : '';
    if (!id) continue;

    const title = normalizeWhitespace(entry.title ?? entry.name);
    if (!title) continue;

    const durationMs = Number(entry.duration);
    const query = albumName ? `?album=${encodeURIComponent(albumName)}` : '';

    items.push({
      id,
      url: `https://${SPOTIFY_PAGE_HOST}/track/${id}${query}`,
      title,
      author:
        (entry.artists ?? [])
          .map((artist) => normalizeWhitespace(artist.name))
          .filter(Boolean)
          .join(', ') ||
        normalizeWhitespace(entry.subtitle) ||
        'Tidak diketahui',
      durationSeconds:
        Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs / 1000) : 0,
      thumbnailUrl: pickImage(entry) || pickImage(entity),
    });
  }

  if (items.length === 0) {
    throw new MediaError('Album/playlist Spotify kosong atau tidak berisi lagu publik.', 422);
  }

  return {
    title: normalizeWhitespace(entity.name ?? entity.title) || 'Playlist Spotify',
    sourceUrl: resolved.toString(),
    items,
  };
}
