import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MediaError } from './mediaError.js';
import { inspectSpotifyCollection, inspectSpotifyTrack } from './spotify.js';
import { downloadTikTokFallback, inspectTikTokFallback } from './tiktokFallback.js';
import { platformFromUrl, type SupportedPlatform } from './validateUrl.js';
import {
  downloadAudioWithInnertube,
  extractYoutubeVideoId,
  fetchYoutubeLengthSeconds,
  inspectWithInnertube,
} from './youtubei.js';

export { MediaError } from './mediaError.js';

const INSPECT_TIMEOUT_MS = 45_000;
const DOWNLOAD_TIMEOUT_MS = Number(process.env.MEDIAVAULT_DOWNLOAD_TIMEOUT_MS || 300_000);
const MAX_STDOUT_BYTES = 10 * 1024 * 1024;
const MAX_STDERR_BYTES = 128 * 1024;
const MAX_LOGGED_STDERR_CHARS = 8_000;
const NETWORK_ATTEMPTS = 3;
const NETWORK_RETRY_DELAY_MS = 600;
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const COOKIES_FILENAME = 'ytdlp-cookies.txt';

let cookiesCache: { raw: string; file: Promise<string | null> } | null = null;

/**
 * Decode YTDLP_COOKIES_B64 (format Netscape cookies.txt) ke file sementara.
 * Berguna untuk YouTube/Instagram yang meminta login pada IP data center.
 */
function getCookiesFile(): Promise<string | null> {
  const raw = process.env.YTDLP_COOKIES_B64?.trim();
  if (!raw) return Promise.resolve(null);
  if (cookiesCache?.raw === raw) return cookiesCache.file;

  const file = (async () => {
    try {
      const decoded = Buffer.from(raw, 'base64').toString('utf8');
      if (!decoded.trim()) {
        console.warn('[yt-dlp] YTDLP_COOKIES_B64 kosong setelah di-decode. Cookies diabaikan.');
        return null;
      }
      if (!decoded.includes('Netscape HTTP Cookie File')) {
        console.warn(
          '[yt-dlp] Peringatan: cookies yang di-decode tidak terlihat seperti format Netscape cookies.txt.',
        );
      }

      // Log diagnostik aman: jumlah baris cookie + domain penting saja.
      // Jangan pernah mencetak nilai cookie/token.
      const cookieLines = decoded
        .split(/\r?\n/)
        .filter((line) => {
          const trimmed = line.trim();
          return trimmed.length > 0 && !trimmed.startsWith('#');
        }).length;
      const hasYoutubeDomain = /(^|\s|\.)youtube\.com(\s|$)/im.test(decoded);
      console.log(
        `[cek] Cookies YTDLP_COOKIES_B64 aktif (${cookieLines} baris, youtube.com: ${
          hasYoutubeDomain ? 'ya' : 'tidak'
        })`,
      );

      // Railway/Linux memakai /tmp; Windows memakai direktori temp OS.
      const directory = process.platform === 'win32' ? os.tmpdir() : '/tmp';
      await mkdir(directory, { recursive: true });
      const cookiesPath = path.join(directory, COOKIES_FILENAME);
      await writeFile(cookiesPath, decoded, { mode: 0o600 });
      return cookiesPath;
    } catch (error) {
      console.error('[yt-dlp] Gagal menyiapkan YTDLP_COOKIES_B64:', error);
      return null;
    }
  })();

  cookiesCache = { raw, file };
  return file;
}

// `default` (tv+web) memberi daftar format terlengkap sekaligus mendukung cookies.
// Client mobile diletakkan paling akhir sebagai fallback tanpa cookies.
const YOUTUBE_PLAYER_CLIENTS = ['default', 'web', 'mweb', 'tv', 'android', 'ios', 'android_vr'] as const;
const YOUTUBE_COOKIE_UNSUPPORTED_CLIENTS = new Set(['android', 'ios', 'android_vr']);
const YOUTUBE_TRACKING_PARAMS = ['drli', 'si', 'feature', 'pp', 'ab_channel'];
let jsRuntimeArgsCache: Promise<string[]> | null = null;

function normalizeYoutubeUrl(url: URL): URL {
  const platform = platformFromUrl(url);
  if (platform !== 'youtube' && platform !== 'youtube-music') return url;
  const copy = new URL(url.toString());
  for (const param of YOUTUBE_TRACKING_PARAMS) {
    copy.searchParams.delete(param);
  }
  const list = copy.searchParams.get('list');
  if (copy.searchParams.has('v') && ((list && list.startsWith('RD')) || copy.searchParams.has('start_radio'))) {
    copy.searchParams.delete('list');
    copy.searchParams.delete('index');
    copy.searchParams.delete('start_radio');
  }
  return copy;
}

function toStandardYoutubeWatchUrl(url: URL): URL | null {
  if (url.hostname.toLowerCase() !== 'music.youtube.com') return null;
  const videoId = url.searchParams.get('v');
  if (!videoId) return null;
  const standard = new URL(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`);
  const list = url.searchParams.get('list');
  if (list && !list.startsWith('RD')) standard.searchParams.set('list', list);
  return standard;
}

/**
 * Periksa sekali kemampuan yt-dlp terpasang, lalu pilih JS runtime:
 * Deno bila ada (Railway), fallback Node di mesin lokal Windows.
 * `--remote-components ejs:npm` mengaktifkan komponen EJS resmi untuk
 * menyelesaikan signature/n-challenge YouTube.
 */
function getJsRuntimeArgs(): Promise<string[]> {
  if (jsRuntimeArgsCache) return jsRuntimeArgsCache;

  const ytdlpBin = process.env.YTDLP_BIN?.trim();
  const command = ytdlpBin || 'python';
  const args = ytdlpBin ? ['--help'] : ['-m', 'yt_dlp', '--help'];

  jsRuntimeArgsCache = (async () => {
    const help = await runProcess(command, args, { timeoutMs: 8_000 }).catch(() => null);
    if (!help || !help.stdout.includes('--js-runtimes')) return [];

    let runtime = process.env.YTDLP_JS_RUNTIME?.trim();
    if (!runtime) {
      const hasDeno = await runProcess('deno', ['--version'], { timeoutMs: 5_000 })
        .then(() => true)
        .catch(() => false);
      runtime = hasDeno ? 'deno' : 'node';
    }

    const jsArgs = ['--js-runtimes', runtime];

    if (help.stdout.includes('--remote-components')) {
      jsArgs.push('--remote-components', 'ejs:npm');
    }

    console.log(`[yt-dlp] JS runtime untuk YouTube: ${runtime}`);
    return jsArgs;
  })();

  return jsRuntimeArgsCache;
}

async function commonYtdlpArgs(
  url: URL,
  options: { allowPlaylist?: boolean; playerClient?: string } = {},
): Promise<string[]> {
  const args = ['--no-warnings', '--quiet', '--no-progress'];
  if (!options.allowPlaylist) {
    args.push('--no-playlist');
  }
  const platform = platformFromUrl(url);

  if (platform === 'youtube' || platform === 'youtube-music') {
    const client = options.playerClient ?? YOUTUBE_PLAYER_CLIENTS[0];
    args.push('--extractor-args', `youtube:player_client=${client}`);

    // Server PO Token bgutil (dijalankan entrypoint container). Menentukan
    // base_url eksplisit membuat plugin tetap benar bila port diubah.
    const potPort = process.env.BGUTIL_POT_PORT?.trim() || '4416';
    args.push(
      '--extractor-args',
      `youtubepot-bgutilhttp:base_url=http://127.0.0.1:${potPort}`,
    );

    args.push(...(await getJsRuntimeArgs()));
  }

  const proxy = process.env.YTDLP_PROXY?.trim();
  if (proxy) {
    args.push('--proxy', proxy);
  }

  if (platform === 'tiktok' || platform === 'instagram') {
    args.push('--user-agent', BROWSER_USER_AGENT);
  }

  if (platform === 'tiktok') {
    args.push(
      '--extractor-args',
      'tiktok:api_hostname=api22-normal-c-useast2a.tiktokv.com',
      '--impersonate',
      'chrome',
      '--referer',
      'https://www.tiktok.com/',
    );
    const chainToken = process.env.TIKTOK_CHAIN_TOKEN?.trim();
    if (chainToken) {
      args.push('--add-header', `Cookie:tt_chain_token=${chainToken}`);
    }
  }

  const cookiesFile = await getCookiesFile();
  const clientSupportsCookies =
    !options.playerClient || !YOUTUBE_COOKIE_UNSUPPORTED_CLIENTS.has(options.playerClient);
  if (cookiesFile && clientSupportsCookies) {
    args.push('--cookies', cookiesFile);
  } else if (cookiesFile) {
    console.log(
      `[yt-dlp] Client "${options.playerClient}" tidak mendukung cookies; menjalankan tanpa --cookies.`,
    );
  }

  return args;
}

/**
 * Resolver DNS milik curl_cffi (dipakai yt-dlp untuk impersonasi TikTok)
 * sesekali gagal me-resolve host secara acak di Windows. Error ini bersifat
 * sementara sehingga aman untuk dicoba ulang.
 */
function isTransientNetworkError(error: MediaError): boolean {
  return error.status === 502 && error.message.startsWith('Tidak dapat menghubungi platform');
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortError('aborted'));
    };
    if (signal?.aborted) {
      clearTimeout(timer);
      reject(new AbortError('aborted'));
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

interface RetryOptions {
  timeoutMs: number;
  fallbackMessage: string;
  signal?: AbortSignal;
  cleanup?: () => Promise<void> | void;
}

async function runYtdlpWithRetry(args: string[], options: RetryOptions): Promise<ProcessResult> {
  let lastError: MediaError | undefined;
  const ytdlpBin = process.env.YTDLP_BIN?.trim();
  const command = ytdlpBin || 'python';
  const commandArgs = ytdlpBin ? args : ['-m', 'yt_dlp', ...args];

  for (let attempt = 1; attempt <= NETWORK_ATTEMPTS; attempt += 1) {
    try {
      return await runProcess(command, commandArgs, {
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      });
    } catch (error) {
      const mediaError = friendlyProcessError(error, options.fallbackMessage);
      lastError = mediaError;

      if (!isTransientNetworkError(mediaError) || attempt === NETWORK_ATTEMPTS) {
        throw mediaError;
      }

      console.error(
        `[yt-dlp] Kegagalan koneksi sementara (percobaan ${attempt}/${NETWORK_ATTEMPTS}). Mencoba ulang...`,
      );
      await options.cleanup?.();
      await delay(NETWORK_RETRY_DELAY_MS * attempt, options.signal);
    }
  }

  throw lastError ?? new MediaError(options.fallbackMessage, 502);
}

interface RawFormat {
  format_id?: string;
  format_note?: string;
  url?: string;
  ext?: string;
  width?: number;
  height?: number;
  fps?: number;
  vcodec?: string;
  acodec?: string;
  filesize?: number;
  filesize_approx?: number;
  tbr?: number;
  protocol?: string;
}

interface RawInfo {
  id?: string;
  extractor_key?: string;
  title?: string;
  uploader?: string;
  channel?: string;
  creator?: string;
  artist?: string;
  album?: string;
  track?: string;
  duration?: number;
  thumbnail?: string;
  thumbnails?: Array<{ url?: string; width?: number; height?: number }>;
  formats?: RawFormat[];
  entries?: RawInfo[];
  format_id?: string;
  ext?: string;
  url?: string;
  webpage_url?: string;
  has_drm?: boolean;
  is_live?: boolean;
  availability?: string;
}

export interface VideoFormat {
  type: 'video';
  formatId: string;
  label: string;
  resolution: string;
  ext: 'mp4';
  approxSizeBytes: number;
}

export interface AudioFormat {
  type: 'audio';
  formatId: 'mp3-320';
  label: 'MP3 320kbps';
  resolution: 'Audio';
  ext: 'mp3';
  approxSizeBytes: number;
}

export interface InspectResultData {
  platform: SupportedPlatform;
  title: string;
  author: string;
  durationSeconds: number;
  thumbnailUrl: string;
  previewUrl?: string;
  mediaType?: 'video' | 'images' | 'audio';
  images?: string[];
  audioUrl?: string;
  album?: string;
  warning?: string;
  recommendedFormat: VideoFormat | AudioFormat;
  availableFormats: Array<VideoFormat | AudioFormat>;
}

export interface PlaylistItemData {
  id: string;
  url: string;
  title: string;
  author: string;
  durationSeconds: number;
  thumbnailUrl: string;
}

export interface PlaylistResultData {
  platform: SupportedPlatform;
  title: string;
  sourceUrl: string;
  items: PlaylistItemData[];
}

class TimeoutError extends Error {}
class AbortError extends Error {}

interface ProcessResult {
  stdout: string;
  stderr: string;
}

function runProcess(
  command: string,
  args: string[],
  options: { timeoutMs: number; signal?: AbortSignal; stdoutLimit?: number },
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let overflowed = false;
    let stdout = '';
    let stderr = '';
    const stdoutLimit = options.stdoutLimit ?? MAX_STDOUT_BYTES;

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve({ stdout, stderr });
    };

    let child: ReturnType<typeof spawn>;
    try {
      // spawn + array argumen, tanpa shell: URL pengguna tidak pernah
      // diinterpretasikan sebagai perintah shell.
      child = spawn(command, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      });
    } catch (error) {
      reject(new MediaError(`Gagal menjalankan ${command}.`, 500, String(error)));
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      console.error(`[${command}] Timeout setelah ${options.timeoutMs} ms. Proses dihentikan.`);
      child.kill('SIGKILL');
    }, options.timeoutMs);

    const onAbort = () => {
      aborted = true;
      child.kill('SIGKILL');
    };

    // Selalu tangkap event 'error' agar server tidak crash (unhandled 'error').
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (error.code === 'ENOENT') {
        console.error(`[${command}] Binary tidak ditemukan: ${error.message}`);
        finish(
          new MediaError(
            `${command} belum terpasang atau tidak ada di PATH server. Hubungi administrator.`,
            500,
            error.message,
          ),
        );
        return;
      }
      console.error(`[${command}] Gagal menjalankan proses: ${error.message}`);
      finish(new MediaError(`Gagal menjalankan ${command}.`, 500, error.message));
    });

    // Kumpulkan stdout sebagai stream, dengan batas keras 10MB.
    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      stdout += chunk.toString();
      if (stdout.length > stdoutLimit) {
        overflowed = true;
        console.error(
          `[${command}] Output stdout melebihi ${Math.round(stdoutLimit / 1024 / 1024)} MB. Proses dihentikan.`,
        );
        child.kill('SIGKILL');
      }
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      stderr += chunk.toString();
      if (stderr.length > MAX_STDERR_BYTES) {
        stderr = stderr.slice(-MAX_STDERR_BYTES);
      }
    });

    child.on('close', (code) => {
      if (settled) return;

      if (timedOut) {
        finish(
          new MediaError(
            `Proses melebihi batas waktu ${Math.round(options.timeoutMs / 1000)} detik dan dihentikan.`,
            500,
            stderr.trim().slice(-MAX_LOGGED_STDERR_CHARS),
          ),
        );
        return;
      }

      if (aborted) {
        finish(new AbortError('aborted'));
        return;
      }

      if (overflowed) {
        finish(new MediaError('Output metadata terlalu besar untuk diproses.', 500, stderr.trim().slice(-MAX_LOGGED_STDERR_CHARS)));
        return;
      }

      if (code === 0) {
        finish();
        return;
      }

      // Jangan telan pesan asli yt-dlp: tampilkan penuh di terminal server
      // (Railway Deploy Logs) agar penyebab blokir cloud bisa dipantau.
      const rawStderr = stderr.trim();
      console.error(
        `[yt-dlp] Proses gagal (exit code ${code ?? 'unknown'}). stderr lengkap:\n${rawStderr || '(stderr kosong)'}`,
      );
      const mediaError = mediaErrorFromOutput(
        stderr,
        `yt-dlp berhenti dengan exit code ${code ?? 'unknown'} tanpa pesan detail.`,
      );
      mediaError.detail = rawStderr.slice(-MAX_LOGGED_STDERR_CHARS) || undefined;
      finish(mediaError);
    });

    if (options.signal?.aborted) {
      onAbort();
      finish(new AbortError('aborted'));
      return;
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function mediaErrorFromOutput(output: string, fallback: string): MediaError {
  const trimmed = output.trim().slice(-MAX_LOGGED_STDERR_CHARS);
  const text = trimmed.toLowerCase();

  // Konten tanpa video (foto/slideshow) dibedakan dari video privat.
  if (
    text.includes('no video in this post') ||
    text.includes('there is no video') ||
    text.includes('does not contain video') ||
    text.includes('no video could be found') ||
    text.includes('no video formats found') ||
    text.includes('photo post') ||
    text.includes('slideshow')
  ) {
    return new MediaError(
      'Konten ini tidak memiliki stream video (kemungkinan hanya foto/slideshow) atau formatnya tidak didukung.',
      422,
    );
  }

  if (text.includes('drm protected') || text.includes('this video is drm')) {
    return new MediaError(
      'Video/audio ini dilindungi DRM oleh platform.',
      403,
      trimmed || undefined,
    );
  }

  // Butuh login/verifikasi bot: jangan disamakan dengan video privat.
  if (
    text.includes('sign in to confirm') ||
    text.includes('confirm you’re not a bot') ||
    text.includes("confirm you're not a bot") ||
    text.includes('login required') ||
    text.includes('requires authentication') ||
    text.includes('cookies') ||
    text.includes('account') ||
    text.includes('age-restricted') ||
    text.includes('age restricted') ||
    text.includes('inappropriate for some users') ||
    text.includes('captcha')
  ) {
    return new MediaError(
      'Platform meminta login/verifikasi bot. Coba lagi beberapa saat lagi atau gunakan tautan lain.',
      403,
      trimmed || undefined,
    );
  }

  if (
    text.includes('private video') ||
    text.includes('this video is private') ||
    text.includes('video is unavailable') ||
    text.includes('has been removed') ||
    text.includes('not available in your country') ||
    text.includes('requested content is not available') ||
    text.includes('this content is not available')
  ) {
    return new MediaError('Video bersifat privat, dihapus, atau dibatasi wilayah.', 422);
  }

  if (
    text.includes('too many requests') ||
    text.includes('rate-limit') ||
    text.includes('rate limit')
  ) {
    return new MediaError('Platform membatasi akses saat ini. Coba lagi beberapa saat lagi.', 429);
  }

  if (text.includes('ip address is blocked') || text.includes('blocked from accessing')) {
    return new MediaError(
      'Platform memblokir akses dari IP server untuk konten ini. Coba konten lain atau gunakan koneksi lain.',
      403,
    );
  }

  if (text.includes('http error 403') || text.includes('403 forbidden')) {
    return new MediaError('Platform menolak akses (HTTP 403). Coba lagi beberapa saat lagi.', 502, trimmed || undefined);
  }

  if (text.includes('http error 405') || text.includes('405 method not allowed')) {
    return new MediaError('Platform menolak request (HTTP 405). Coba lagi beberapa saat lagi.', 502);
  }

  if (
    text.includes('could not resolve host') ||
    text.includes('failed to perform, curl') ||
    text.includes('unable to download webpage') ||
    text.includes('network is unreachable') ||
    text.includes('connection refused') ||
    text.includes('connection reset')
  ) {
    return new MediaError(
      'Tidak dapat menghubungi platform. Periksa koneksi internet server lalu coba lagi.',
      502,
    );
  }

  if (
    text.includes('unable to extract webpage video data') ||
    text.includes('unable to extract universal data') ||
    text.includes('unable to extract webpage data')
  ) {
    return new MediaError('Konten tidak dapat dibaca. Platform membatasi akses atau tautan tidak publik.', 422);
  }

  if (text.includes('unsupported url')) {
    return new MediaError('Tautan tidak didukung. Pastikan ini adalah URL video publik.', 400);
  }

  if (text.includes('requested format is not available') || text.includes('requested format not available')) {
    return new MediaError(
      'Format video ini tidak tersedia di server. Coba lagi atau pilih opsi unduhan lain.',
      422,
    );
  }

  if (text.includes('ffmpeg') && (text.includes('not found') || text.includes('not installed'))) {
    return new MediaError('ffmpeg belum terpasang di server. Hubungi administrator.', 503);
  }

  if (text.includes('timed out') || text.includes('timeout')) {
    return new MediaError('Proses melebihi batas waktu. Coba lagi beberapa saat lagi.', 500);
  }

  return new MediaError(
    fallback,
    502,
    trimmed || undefined,
  );
}

function friendlyProcessError(error: unknown, fallback: string): MediaError {
  if (error instanceof MediaError) return error;
  if (error instanceof TimeoutError) {
    return new MediaError('Proses melebihi batas waktu. Coba lagi beberapa saat lagi.', 500);
  }
  if (error instanceof AbortError) {
    return new MediaError('Unduhan dibatalkan.', 499);
  }
  return new MediaError(fallback, 502);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * yt-dlp dapat menulis baris informasi/peringatan ke stdout pada beberapa
 * konfigurasi. Ambil objek JSON pertama yang valid, bukan seluruh stdout.
 */
function parseInspectJson(stdout: string): RawInfo {
  const trimmed = stdout.trim();
  if (!trimmed) throw new Error('stdout kosong');

  const candidates = new Set<string>([trimmed]);
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');

  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.add(trimmed.slice(firstBrace, lastBrace + 1));
  }

  const lines = trimmed.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (line.startsWith('{') && line.endsWith('}')) candidates.add(line);
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isPlainObject(parsed)) return parsed as RawInfo;
    } catch {
      // Coba kandidat berikutnya.
    }
  }

  throw new Error('Objek JSON metadata tidak ditemukan pada stdout yt-dlp.');
}

function estimateBytes(format: RawFormat, durationSeconds: number): number {
  const direct = format.filesize || format.filesize_approx;
  if (direct && direct > 0) return Math.round(direct);
  if (format.tbr && format.tbr > 0 && durationSeconds > 0) {
    return Math.round((format.tbr * 1000 * durationSeconds) / 8);
  }
  return 0;
}

function getQualityHeight(format: RawFormat): number {
  const height = format.height ?? 0;
  if (!height) return 0;
  const width = format.width;
  return width && width > 0 ? Math.min(height, width) : height;
}

function uniqueByHeight(formats: RawFormat[]): RawFormat[] {
  const byHeight = new Map<number, RawFormat>();
  const score = (format: RawFormat) =>
    (format.vcodec?.startsWith('avc1') ? 2 : 0) +
    (format.acodec && format.acodec !== 'none' ? 1 : 0) +
    (format.tbr ?? 0) / 10_000;

  for (const format of formats) {
    const qualityHeight = getQualityHeight(format);
    if (!qualityHeight) continue;
    const existing = byHeight.get(qualityHeight);
    if (!existing) {
      byHeight.set(qualityHeight, format);
      continue;
    }
    if (score(format) > score(existing)) {
      byHeight.set(qualityHeight, format);
    }
  }
  return [...byHeight.values()].sort((a, b) => getQualityHeight(a) - getQualityHeight(b));
}

function isWatermarkedFormat(format: RawFormat): boolean {
  const id = (format.format_id ?? '').toLowerCase();
  const note = (format.format_note ?? '').toLowerCase();
  return id.includes('watermark') || note.includes('watermark');
}

function pickBestSingleFormat(formats: RawFormat[]): RawFormat | undefined {
  if (formats.length === 0) return undefined;
  const nonWatermarked = formats.filter((format) => !isWatermarkedFormat(format));
  const pool = nonWatermarked.length > 0 ? nonWatermarked : formats;
  return [...pool].sort((a, b) => {
    const score = (format: RawFormat) =>
      getQualityHeight(format) * 10 +
      (format.vcodec?.startsWith('avc1') ? 4 : 0) +
      (format.acodec && format.acodec !== 'none' ? 2 : 0) +
      (format.tbr ?? 0) / 10_000;
    return score(b) - score(a);
  })[0];
}

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic']);

function isHttpUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https:\/\//i.test(value.trim());
}

function isImageFormat(format: RawFormat): boolean {
  const ext = (format.ext ?? '').toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return true;
  return (
    !format.vcodec &&
    !format.acodec &&
    Boolean(format.url) &&
    !['mp4', 'm4v', 'webm', 'mp3', 'm4a', 'opus'].includes(ext)
  );
}

function collectImageUrls(raw: RawInfo): string[] {
  const images = new Set<string>();
  const add = (value: unknown) => {
    if (isHttpUrl(value)) images.add(value.trim());
  };

  for (const format of raw.formats ?? []) {
    if (format.url && isImageFormat(format)) add(format.url);
  }

  for (const entry of raw.entries ?? []) {
    for (const format of entry.formats ?? []) {
      if (format.url && isImageFormat(format)) add(format.url);
    }
    if (entry.url && IMAGE_EXTENSIONS.has((entry.ext ?? '').toLowerCase())) {
      add(entry.url);
    }
  }

  return [...images];
}

function collectAudioUrl(raw: RawInfo): string | undefined {
  const formats = [
    ...(raw.formats ?? []),
    ...(raw.entries ?? []).flatMap((entry) => entry.formats ?? []),
  ];
  const candidates = formats.filter(
    (format) =>
      typeof format.url === 'string' &&
      format.url.startsWith('https://') &&
      Boolean(format.acodec && format.acodec !== 'none') &&
      !['mp4', 'm4v', 'webm', 'jpg', 'jpeg', 'png', 'webp', 'heic'].includes(
        (format.ext ?? '').toLowerCase(),
      ),
  );
  const preferred = candidates.sort((a, b) => {
    const score = (format: RawFormat) =>
      (format.ext === 'mp3' ? 3 : format.ext === 'm4a' ? 2 : 0) +
      (format.acodec?.startsWith('mp4a') ? 1 : 0);
    return score(b) - score(a);
  })[0];
  return preferred?.url;
}

function normalizeImageInspect(
  raw: RawInfo,
  sourceUrl: URL,
  durationSeconds: number,
  images: string[],
): InspectResultData {
  const platform = platformFromUrl(sourceUrl);
  const slideshowFormat: VideoFormat = {
    type: 'video',
    formatId: 'slideshow',
    label: `${images.length} Foto`,
    resolution: 'Slideshow',
    ext: 'mp4',
    approxSizeBytes: 0,
  };
  const audioUrl = collectAudioUrl(raw);
  const includeAudio = Boolean(audioUrl) || platform === 'tiktok';
  const audioFormat: AudioFormat = {
    type: 'audio',
    formatId: 'mp3-320',
    label: 'MP3 320kbps',
    resolution: 'Audio',
    ext: 'mp3',
    approxSizeBytes: durationSeconds > 0 ? Math.round((320_000 * durationSeconds) / 8) : 0,
  };

  return {
    platform,
    title: (raw.title || 'Postingan foto tanpa judul').trim(),
    author: (raw.uploader || raw.channel || raw.creator || 'Tidak diketahui').trim(),
    durationSeconds: Math.max(0, Math.round(Number(raw.duration) || durationSeconds || 0)),
    thumbnailUrl: images[0] ?? raw.thumbnail ?? '',
    mediaType: 'images',
    images,
    ...(audioUrl ? { audioUrl } : {}),
    recommendedFormat: slideshowFormat,
    availableFormats: [slideshowFormat, ...(includeAudio ? [audioFormat] : [])],
  };
}

function normalizeInspect(raw: RawInfo, sourceUrl: URL, durationSeconds: number): InspectResultData {
  const platform = platformFromUrl(sourceUrl);
  const images = collectImageUrls(raw);
  if (images.length > 0 && platform !== 'youtube' && platform !== 'youtube-music') {
    return normalizeImageInspect(raw, sourceUrl, durationSeconds, images);
  }

  const extractorKey = (raw.extractor_key ?? '').toLowerCase();
  const isSingleBestPlatform =
    extractorKey === 'tiktok' ||
    extractorKey === 'instagram' ||
    (!extractorKey && (platform === 'tiktok' || platform === 'instagram'));

  const videoCandidates = (raw.formats ?? []).filter(
    (format) =>
      Boolean(format.format_id) &&
      (format.ext === 'mp4' || format.ext === 'm4v') &&
      Boolean(format.vcodec && format.vcodec !== 'none') &&
      Boolean(format.height && format.height > 0),
  );

  const toVideoFormat = (format: RawFormat): VideoFormat => {
    const height = format.height ?? 0;
    const width = format.width || Math.round((height * 16) / 9);
    const qualityHeight = getQualityHeight(format);
    return {
      type: 'video',
      formatId: format.format_id as string,
      label: `${qualityHeight ? `${qualityHeight}p` : 'Video'} MP4`,
      resolution: width && height ? `${width}×${height}` : 'Tidak diketahui',
      ext: 'mp4',
      approxSizeBytes: estimateBytes(format, durationSeconds),
    };
  };

  let videoFormats: VideoFormat[];
  if (isSingleBestPlatform) {
    const bestRaw = pickBestSingleFormat(videoCandidates);
    videoFormats = bestRaw ? [toVideoFormat(bestRaw)] : [];
  } else {
    const uniqueVideos = uniqueByHeight(videoCandidates);
    const cappedVideos = uniqueVideos.filter((format) => getQualityHeight(format) <= 1080);
    const selectedVideos = cappedVideos.length > 0 ? cappedVideos : uniqueVideos;
    videoFormats = selectedVideos.map(toVideoFormat);
  }

  if (videoFormats.length === 0 && raw.format_id) {
    videoFormats = [
      {
        type: 'video',
        formatId: raw.format_id,
        label: 'Video MP4',
        resolution: 'Tidak diketahui',
        ext: 'mp4',
        approxSizeBytes: 0,
      },
    ];
  }

  const audioFormat: AudioFormat = {
    type: 'audio',
    formatId: 'mp3-320',
    label: 'MP3 320kbps',
    resolution: 'Audio',
    ext: 'mp3',
    approxSizeBytes: durationSeconds > 0 ? Math.round((320_000 * durationSeconds) / 8) : 0,
  };

  const hasAudioStream = (raw.formats ?? []).some(
    (format) => Boolean(format.acodec && format.acodec !== 'none'),
  );

  if (platform === 'youtube-music') {
    if (!hasAudioStream && videoFormats.length === 0) {
      throw new MediaError('Format audio tidak tersedia untuk tautan ini.', 422);
    }
    return {
      platform,
      title: (raw.title || raw.track || 'Lagu tanpa judul').trim(),
      author: cleanTopicAuthor(
        (raw.artist || raw.uploader || raw.channel || raw.creator || 'Tidak diketahui').trim(),
      ),
      durationSeconds: Math.max(0, Math.round(Number(raw.duration) || 0)),
      thumbnailUrl: raw.thumbnail || '',
      mediaType: 'audio',
      album: (raw.album || '').trim(),
      recommendedFormat: audioFormat,
      availableFormats: [...videoFormats, audioFormat],
    };
  }

  if (videoFormats.length === 0) {
    if (hasAudioStream) {
      return {
        platform,
        title: (raw.title || raw.track || 'Audio tanpa judul').trim(),
        author: (raw.artist || raw.uploader || raw.channel || raw.creator || 'Tidak diketahui').trim(),
        durationSeconds: Math.max(0, Math.round(Number(raw.duration) || 0)),
        thumbnailUrl: raw.thumbnail || '',
        mediaType: 'audio',
        recommendedFormat: audioFormat,
        availableFormats: [audioFormat],
      };
    }
    throw new MediaError('Format video tidak tersedia untuk tautan ini.', 422);
  }

  const preferred1080 = videoFormats.find((format) => format.label.startsWith('1080p'));
  const preferred720 = videoFormats.find((format) => format.label.startsWith('720p'));
  const highestVideo = videoFormats[videoFormats.length - 1];
  const recommendedFormat = isSingleBestPlatform
    ? videoFormats[0]
    : (preferred1080 ?? preferred720 ?? highestVideo);

  // URL CDN langsung hanya dipakai untuk pratinjau TikTok/Instagram.
  // Tautan YouTube memakai signature khusus pemutar sehingga tidak cocok di <video>.
  // Utamakan stream MP4 (H.264/avc1 + AAC/mp4a) agar kompatibel di Safari iOS & Android.
  const previewUrl =
    platform === 'youtube'
      ? undefined
      : videoCandidates
          .filter((format) => typeof format.url === 'string' && format.url.startsWith('https://'))
          .sort((a, b) => {
            const score = (format: RawFormat) =>
              (format.acodec && format.acodec !== 'none' ? 10 : 0) +
              (format.vcodec?.startsWith('avc1') ? 4 : 0) +
              (format.acodec?.startsWith('mp4a') ? 2 : 0);
            return score(b) - score(a);
          })[0]?.url;

  return {
    platform,
    title: (raw.title || 'Video tanpa judul').trim(),
    author: (raw.uploader || raw.channel || raw.creator || 'Tidak diketahui').trim(),
    durationSeconds: Math.max(0, Math.round(Number(raw.duration) || 0)),
    thumbnailUrl: raw.thumbnail || '',
    ...(previewUrl ? { previewUrl } : {}),
    recommendedFormat,
    availableFormats: isSingleBestPlatform ? [recommendedFormat] : [...videoFormats, audioFormat],
  };
}

function isYouTubeBotOrForbiddenError(error: MediaError): boolean {
  if (error.status === 403) return true;
  const combined = `${error.message} ${error.detail ?? ''}`.toLowerCase();
  return (
    combined.includes('bot') ||
    combined.includes('sign in to confirm') ||
    combined.includes('403') ||
    combined.includes('forbidden') ||
    combined.includes('cookies') ||
    combined.includes('drm') ||
    combined.includes('format yang dipilih tidak tersedia') ||
    combined.includes('requested format') ||
    combined.includes('no video formats') ||
    combined.includes('format audio tidak tersedia')
  );
}

function cleanTopicAuthor(author: string): string {
  return author.replace(/\s*-\s*topic$/i, '').trim() || 'Tidak diketahui';
}

async function runYoutubeWithClientFallback<T>(
  fn: (playerClient: string) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  let lastError: MediaError | undefined;
  for (let index = 0; index < YOUTUBE_PLAYER_CLIENTS.length; index += 1) {
    const client = YOUTUBE_PLAYER_CLIENTS[index];
    try {
      return await fn(client);
    } catch (error) {
      if (signal?.aborted) throw error;
      const mediaError =
        error instanceof MediaError
          ? error
          : new MediaError('Gagal memproses media YouTube.', 502);
      lastError = mediaError;
      if (!isYouTubeBotOrForbiddenError(mediaError) || index === YOUTUBE_PLAYER_CLIENTS.length - 1) {
        throw mediaError;
      }
      console.warn(
        `[yt-dlp] Client YouTube "${client}" terkena blokir/403, mencoba client berikutnya...`,
      );
    }
  }
  throw lastError ?? new MediaError('Gagal memproses media YouTube.', 502);
}

async function inspectYouTubeOembedFallback(
  url: URL,
  platform: 'youtube' | 'youtube-music',
  signal?: AbortSignal,
): Promise<InspectResultData> {
  const normalized = normalizeYoutubeUrl(url);
  const videoId = extractYoutubeVideoId(normalized);
  const canonicalUrl = videoId
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`
    : normalized.toString();
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;

  if (videoId) {
    const innertubeMeta = await inspectWithInnertube(videoId, signal);
    if (innertubeMeta) {
      const durationSeconds =
        innertubeMeta.durationSeconds > 0
          ? innertubeMeta.durationSeconds
          : await fetchYoutubeLengthSeconds(videoId, signal);
      const audioFormat: AudioFormat = {
        type: 'audio',
        formatId: 'mp3-320',
        label: 'MP3 320kbps',
        resolution: 'Audio',
        ext: 'mp3',
        approxSizeBytes: durationSeconds > 0 ? Math.round((320_000 * durationSeconds) / 8) : 0,
      };
      const warning =
        'Metadata diambil lewat jalur cadangan YouTube. Unduhan akan memprioritaskan stream asli.';
      if (platform === 'youtube-music') {
        return {
          platform,
          title: innertubeMeta.title,
          author: innertubeMeta.author,
          durationSeconds,
          thumbnailUrl: innertubeMeta.thumbnailUrl,
          mediaType: 'audio',
          warning,
          recommendedFormat: audioFormat,
          availableFormats: [audioFormat],
        };
      }
      const fallbackVideo: VideoFormat = {
        type: 'video',
        formatId: 'best',
        label: 'Video HD (Otomatis)',
        resolution: 'HD',
        ext: 'mp4',
        approxSizeBytes: 0,
      };
      return {
        platform,
        title: innertubeMeta.title,
        author: innertubeMeta.author,
        durationSeconds,
        thumbnailUrl: innertubeMeta.thumbnailUrl,
        warning,
        recommendedFormat: fallbackVideo,
        availableFormats: [fallbackVideo, audioFormat],
      };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const [response, lengthSeconds] = await Promise.all([
      fetch(oembedUrl, {
        signal: controller.signal,
        headers: { Accept: 'application/json', 'User-Agent': BROWSER_USER_AGENT },
      }),
      videoId ? fetchYoutubeLengthSeconds(videoId, signal) : Promise.resolve(0),
    ]);
    if (!response.ok) {
      throw new MediaError(`YouTube oEmbed membalas HTTP ${response.status}`, 502);
    }
    const payload = (await response.json()) as {
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
    };
    const title = (payload.title || '').trim();
    if (!title) {
      throw new MediaError('Metadata oEmbed YouTube kosong.', 422);
    }

    const audioFormat: AudioFormat = {
      type: 'audio',
      formatId: 'mp3-320',
      label: 'MP3 320kbps',
      resolution: 'Audio',
      ext: 'mp3',
      approxSizeBytes: lengthSeconds > 0 ? Math.round((320_000 * lengthSeconds) / 8) : 0,
    };
    const warning =
      'Stream YouTube dibatasi verifikasi bot di IP server. Coba lagi beberapa saat lagi.';

    if (platform === 'youtube-music') {
      return {
        platform,
        title,
        author: cleanTopicAuthor(payload.author_name || 'Tidak diketahui'),
        durationSeconds: lengthSeconds,
        thumbnailUrl: payload.thumbnail_url || '',
        mediaType: 'audio',
        warning:
          'Track asli dilindungi DRM / dibatasi di server; unduhan akan memprioritaskan stream asli atau pencocokan non-DRM yang ketat.',
        recommendedFormat: audioFormat,
        availableFormats: [audioFormat],
      };
    }

    const fallbackVideo: VideoFormat = {
      type: 'video',
      formatId: 'best',
      label: 'Video HD (Otomatis)',
      resolution: 'HD',
      ext: 'mp4',
      approxSizeBytes: 0,
    };
    return {
      platform,
      title,
      author: (payload.author_name || 'Tidak diketahui').trim(),
      durationSeconds: lengthSeconds,
      thumbnailUrl: payload.thumbnail_url || '',
      warning,
      recommendedFormat: fallbackVideo,
      availableFormats: [fallbackVideo, audioFormat],
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function inspectWithYtdlp(url: URL, signal?: AbortSignal): Promise<InspectResultData> {
  const normalizedUrl = normalizeYoutubeUrl(url);
  const platform = platformFromUrl(normalizedUrl);
  const runForTarget = async (targetUrl: URL, playerClient?: string) => {
    const args = [
      '--dump-single-json',
      '--skip-download',
      '--ignore-no-formats-error',
      ...(await commonYtdlpArgs(targetUrl, { playerClient })),
      targetUrl.toString(),
    ];
    return runYtdlpWithRetry(args, {
      timeoutMs: INSPECT_TIMEOUT_MS,
      fallbackMessage: 'Metadata video tidak dapat diambil. Coba lagi.',
      signal,
    });
  };

  let result: ProcessResult;
  if (platform === 'youtube' || platform === 'youtube-music') {
    try {
      result = await runYoutubeWithClientFallback(
        (client) => runForTarget(normalizedUrl, client),
        signal,
      );
    } catch (error) {
      const standardUrl = toStandardYoutubeWatchUrl(normalizedUrl);
      if (
        standardUrl &&
        error instanceof MediaError &&
        isYouTubeBotOrForbiddenError(error)
      ) {
        console.warn(
          '[inspect] music.youtube.com terkena DRM/blokir, mencoba URL standar youtube.com...',
        );
        result = await runYoutubeWithClientFallback(
          (client) => runForTarget(standardUrl, client),
          signal,
        );
      } else {
        throw error;
      }
    }
  } else {
    result = await runForTarget(normalizedUrl);
  }

  let raw: RawInfo;
  try {
    raw = parseInspectJson(result.stdout);
  } catch {
    const stderr = result.stderr.trim();
    console.error('[yt-dlp] Exit 0 tetapi stdout tidak berisi JSON yang valid.');
    if (stderr) console.error(stderr.slice(-MAX_LOGGED_STDERR_CHARS));
    console.error('[yt-dlp] Preview stdout:', result.stdout.trim().slice(0, 1_000));
    throw mediaErrorFromOutput(stderr, 'Metadata video tidak dapat dibaca. Coba tautan lain.');
  }

  const durationSeconds = Math.max(0, Math.round(Number(raw.duration) || 0));
  return normalizeInspect(raw, url, durationSeconds);
}

export async function inspectMedia(url: URL, signal?: AbortSignal): Promise<InspectResultData> {
  if (platformFromUrl(url) === 'spotify') {
    const track = await inspectSpotifyTrack(url, signal);
    const audioFormat: AudioFormat = {
      type: 'audio',
      formatId: 'mp3-320',
      label: 'MP3 320kbps',
      resolution: 'Audio',
      ext: 'mp3',
      approxSizeBytes:
        track.durationSeconds > 0 ? Math.round((320_000 * track.durationSeconds) / 8) : 0,
    };
    return {
      platform: 'spotify',
      title: track.title,
      author: track.artist,
      durationSeconds: track.durationSeconds,
      thumbnailUrl: track.thumbnailUrl,
      mediaType: 'audio',
      album: track.album,
      recommendedFormat: audioFormat,
      availableFormats: [audioFormat],
    };
  }

  try {
    return await inspectWithYtdlp(url, signal);
  } catch (error) {
    const mediaError =
      error instanceof MediaError
        ? error
        : new MediaError('Metadata video tidak dapat diambil. Coba lagi.', 502);

    const platform = platformFromUrl(url);
    if (
      !signal?.aborted &&
      (platform === 'youtube' || platform === 'youtube-music') &&
      isYouTubeBotOrForbiddenError(mediaError)
    ) {
      console.warn(
        `[inspect] yt-dlp terkena bot-check untuk ${platform}, mencoba fallback YouTube oEmbed...`,
      );
      try {
        return await inspectYouTubeOembedFallback(url, platform, signal);
      } catch (oembedError) {
        console.warn(
          `[inspect] Fallback YouTube oEmbed gagal: ${
            oembedError instanceof Error ? oembedError.message : String(oembedError)
          }`,
        );
      }
    }

    if (signal?.aborted || platform !== 'tiktok') {
      throw mediaError;
    }

    if (mediaError.detail) {
      console.error(
        `[inspect] yt-dlp gagal untuk TikTok: ${mediaError.message}\n${mediaError.detail}`,
      );
    } else {
      console.error(`[inspect] yt-dlp gagal untuk TikTok: ${mediaError.message}`);
    }
    console.log('[inspect] Mencoba fallback TikTok (tikwm)...');

    try {
      const fallback = await inspectTikTokFallback(url, signal);
      console.log('[inspect] Fallback TikTok berhasil mengambil metadata.');
      return fallback;
    } catch (fallbackError) {
      if (signal?.aborted) throw mediaError;

      if (fallbackError instanceof MediaError) {
        console.error(
          `[inspect] Fallback TikTok gagal: ${fallbackError.message}${
            fallbackError.detail ? `\n${fallbackError.detail}` : ''
          }`,
        );
        // Error fallback yang spesifik (mis. slideshow/privat) lebih informatif
        // daripada error jaringan yt-dlp yang generik.
        if (fallbackError.status !== 502 && fallbackError.status !== 504) {
          throw fallbackError;
        }
      } else {
        console.error('[inspect] Fallback TikTok gagal:', fallbackError);
      }

      throw mediaError;
    }
  }
}

export async function inspectPlaylist(
  url: URL,
  signal?: AbortSignal,
): Promise<PlaylistResultData> {
  const platform = platformFromUrl(url);

  if (platform === 'spotify') {
    const collection = await inspectSpotifyCollection(url, signal);
    return { platform: 'spotify', ...collection };
  }

  if ((platform !== 'youtube' && platform !== 'youtube-music') || !url.searchParams.get('list')) {
    throw new MediaError('Tautan playlist tidak valid.', 400);
  }

  const args = [
    '--flat-playlist',
    '--dump-single-json',
    '--skip-download',
    '--playlist-end',
    '30',
    ...(await commonYtdlpArgs(url, { allowPlaylist: true })),
    url.toString(),
  ];

  const result = await runYtdlpWithRetry(args, {
    timeoutMs: INSPECT_TIMEOUT_MS,
    fallbackMessage: 'Metadata playlist tidak dapat diambil. Coba lagi.',
    signal,
  });

  let raw: RawInfo;
  try {
    raw = parseInspectJson(result.stdout);
  } catch {
    const stderr = result.stderr.trim();
    console.error('[yt-dlp] Playlist tidak menghasilkan JSON valid.');
    if (stderr) console.error(stderr.slice(-MAX_LOGGED_STDERR_CHARS));
    throw mediaErrorFromOutput(stderr, 'Daftar playlist tidak dapat dibaca.');
  }

  const items: PlaylistItemData[] = [];
  for (const entry of raw.entries ?? []) {
    const id = entry.id?.trim();
    const title = (entry.title || '').trim();
    const watchUrl =
      entry.webpage_url && isHttpUrl(entry.webpage_url)
        ? entry.webpage_url
        : entry.url && isHttpUrl(entry.url)
          ? entry.url
          : id
            ? `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`
            : '';
    if (!watchUrl) continue;

    const thumbnails = entry.thumbnails ?? [];
    const thumbnail =
      entry.thumbnail ||
      [...thumbnails].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ||
      (id ? `https://i.ytimg.com/vi/${encodeURIComponent(id)}/hqdefault.jpg` : '');

    items.push({
      id: id || watchUrl,
      url: watchUrl,
      title: title || 'Video YouTube',
      author: (entry.uploader || entry.channel || entry.creator || 'Tidak diketahui').trim(),
      durationSeconds: Math.max(0, Math.round(Number(entry.duration) || 0)),
      thumbnailUrl: thumbnail,
    });
  }

  if (items.length === 0) {
    throw new MediaError('Playlist kosong atau tidak berisi video publik.', 422);
  }

  return {
    platform,
    title: (raw.title || 'Playlist YouTube').trim(),
    sourceUrl: url.toString(),
    items,
  };
}


export function sanitizeFilename(title: string, extension: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120)
    .trim();

  return `${cleaned || 'mediavault'}${extension.startsWith('.') ? extension : `.${extension}`}`;
}

export async function createDownloadDirectory(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), 'mediavault-'));
}

export async function removeDownloadDirectory(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true }).catch(() => undefined);
}

export interface DownloadOptions {
  url: URL;
  mode: 'hd' | 'mp3';
  formatId?: string;
  forPreview?: boolean;
  directory: string;
  signal?: AbortSignal;
}

async function downloadWithYtdlp(options: DownloadOptions): Promise<string> {
  const platform = platformFromUrl(options.url);
  const template = path.join(options.directory, 'media.%(ext)s');
  const buildArgs = async (playerClient?: string) => {
    const args = [
      ...(await commonYtdlpArgs(options.url, { playerClient })),
      '--no-mtime',
      '--no-part',
    ];

  if (options.mode === 'mp3') {
    // Selector audio generik: `ba/b` menangani kasus format audio eksplisit
    // tidak tersedia pada client YouTube tertentu.
    args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '320K');
  } else if (options.forPreview) {
    // Pratinjau iOS Safari & Android Chrome wajib mengutamakan H.264 (avc1) + AAC (mp4a) dalam MP4.
    const previewSelector =
      'bestvideo[height<=720][ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a][acodec^=mp4a]/' +
      'best[height<=720][ext=mp4][vcodec^=avc1][acodec^=mp4a]/' +
      'bestvideo[height<=720][ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a]/' +
      'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/' +
      'best[height<=720][ext=mp4]/best[height<=720]/bv*+ba/b';
    args.push(
      '-f',
      previewSelector,
      '--merge-output-format',
      'mp4',
      '--remux-video',
      'mp4',
      '--postprocessor-args',
      'ffmpeg:-movflags +faststart',
    );
  } else {
    // Fallback generik `bv*+ba/b` penting untuk YouTube: format eksplisit
    // hasil inspeksi bisa hilang/berbeda saat download berjalan.
    let selector = 'bv*+ba/b';
    if (options.formatId) {
      const resMatch = /^res-(\d+)$/.exec(options.formatId);
      if (resMatch) {
        const maxHeight = resMatch[1];
        selector = `bestvideo[height<=${maxHeight}][ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo[height<=${maxHeight}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${maxHeight}][ext=mp4]/bv*[height<=${maxHeight}]+ba/b[height<=${maxHeight}]/bv*+ba/b`;
      } else {
        selector = `${options.formatId}+bestaudio[ext=m4a]/${options.formatId}+bestaudio/${options.formatId}/bv*+ba/b`;
      }
    }
    args.push(
      '-f',
      selector,
      '--merge-output-format',
      'mp4',
      '--remux-video',
      'mp4',
    );
  }
  return args;
};

  const cleanup = async () => {
    // Hapus sisa file dari percobaan sebelumnya agar tidak terbaca sebagai hasil unduhan.
    const leftover = await readdir(options.directory).catch(() => [] as string[]);
    await Promise.all(
      leftover
        .filter((file) => file.startsWith('media.'))
        .map((file) => rm(path.join(options.directory, file), { force: true }).catch(() => undefined)),
    );
  };

  const runOnce = async (playerClient?: string) => {
    const args = await buildArgs(playerClient);
    args.push('-o', template, options.url.toString());
    await runYtdlpWithRetry(args, {
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      fallbackMessage: 'Unduhan gagal diproses. Coba lagi.',
      signal: options.signal,
      cleanup,
    });
  };

  const runWithClientFallback = async () => {
    if (platform === 'youtube' || platform === 'youtube-music') {
      await runYoutubeWithClientFallback(async (client) => {
        await cleanup();
        await runOnce(client);
      }, options.signal);
    } else {
      await runOnce();
    }
  };

  try {
    await runWithClientFallback();
  } catch (error) {
    // Format eksplisit dari hasil inspeksi bisa kedaluwarsa/berbeda per client.
    // Ulangi sekali dengan selector generik sebelum menyerah ke pengguna.
    const isFormatError =
      error instanceof MediaError &&
      /format yang dipilih tidak tersedia|requested format|no video formats/i.test(
        `${error.message} ${error.detail ?? ''}`,
      );

    if (!isFormatError || !options.formatId || options.signal?.aborted) throw error;

    console.warn('[download] Format eksplisit tidak tersedia, mengulang dengan selector generik.');
    await cleanup();
    await downloadWithYtdlp({ ...options, formatId: undefined });
  }

  const expectedExt = options.mode === 'mp3' ? '.mp3' : '.mp4';
  const files = (await readdir(options.directory)).filter(
    (file) => file.endsWith(expectedExt) && !file.endsWith('.part'),
  );

  if (files.length === 0) {
    throw new MediaError('File hasil unduhan tidak ditemukan. Coba lagi.', 502);
  }

  const filePath = path.join(options.directory, files[0]);
  const fileInfo = await stat(filePath);
  if (!fileInfo.isFile() || fileInfo.size === 0) {
    throw new MediaError('File hasil unduhan kosong. Coba lagi.', 502);
  }

  return filePath;
}

export interface MusicAudioOptions {
  url: URL;
  title: string;
  artist: string;
  targetDurationSeconds?: number;
  directory: string;
  signal?: AbortSignal;
}

function cleanSearchPart(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

async function probeAudioDurationSeconds(filePath: string, signal?: AbortSignal): Promise<number> {
  try {
    const result = await runProcess(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { timeoutMs: 10_000, signal },
    );
    const parsed = Number.parseFloat(result.stdout.trim());
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
  } catch {
    return 0;
  }
}

interface RankedCandidate {
  url: string;
  durationSeconds: number;
  score: number;
}

const MATCH_NOISE_WORDS = new Set([
  'official',
  'audio',
  'video',
  'music',
  'lyrics',
  'lyric',
  'hd',
  'hq',
  'feat',
  'ft',
  'topic',
  'vevo',
  'mv',
]);

const VERSION_TAGS = [
  'slowed',
  'sped up',
  'speed up',
  'nightcore',
  'acoustic',
  'live',
  'remix',
  'instrumental',
  'karaoke',
  'cover',
  'reverb',
  '8d',
  'lo-fi',
  'lofi',
];

function normalizeMatchTokens(text: string): string[] {
  const cleaned = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ');
  return cleaned
    .split(/\s+/)
    .filter((token) => token.length >= 2 && !MATCH_NOISE_WORDS.has(token));
}

function rankSearchCandidates(
  entries: RawInfo[],
  options: {
    targetTitle: string;
    targetArtist: string;
    targetDurationSeconds: number;
    isYouTube: boolean;
  },
): RankedCandidate[] {
  const targetLower = options.targetTitle.toLowerCase();
  const titleTokens = normalizeMatchTokens(options.targetTitle);
  const artistTokens =
    options.targetArtist && options.targetArtist !== 'Tidak diketahui'
      ? normalizeMatchTokens(options.targetArtist)
      : [];
  const minDuration = options.targetDurationSeconds > 60 ? 45 : 0;
  const ranked: RankedCandidate[] = [];

  for (const entry of entries) {
    if (entry.has_drm || entry.is_live) continue;
    if (entry.availability === 'needs_auth' || entry.availability === 'subscriber_only') continue;

    const candidateUrl =
      (entry.webpage_url && isHttpUrl(entry.webpage_url) ? entry.webpage_url : '') ||
      (entry.url && isHttpUrl(entry.url) ? entry.url : '') ||
      (options.isYouTube && entry.id
        ? `https://www.youtube.com/watch?v=${encodeURIComponent(entry.id)}`
        : '');
    if (!candidateUrl) continue;

    const lowerUrl = candidateUrl.toLowerCase();
    if (lowerUrl.includes('/preview') || lowerUrl.includes('scdn.co/mp3-preview')) continue;

    const dur = Math.max(0, Math.round(Number(entry.duration) || 0));
    if (minDuration > 0 && dur < minDuration) continue;
    if (dur === 29 || dur === 30) continue;
    if (
      options.targetDurationSeconds > 0 &&
      dur > 0 &&
      Math.abs(dur - options.targetDurationSeconds) > 25
    ) {
      continue;
    }

    const titleLower = (entry.title || '').toLowerCase();
    if (titleLower.includes('preview') || titleLower.includes('snippet')) continue;

    // Tag versi penting (slowed, sped up, live, acoustic, remix, instrumental, dll.) harus cocok.
    const versionMismatch = VERSION_TAGS.some(
      (tag) => targetLower.includes(tag) !== titleLower.includes(tag),
    );
    if (versionMismatch) continue;

    const candidateCombined = `${entry.title || ''} ${entry.uploader || ''} ${entry.channel || ''} ${entry.artist || ''}`
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

    if (titleTokens.length > 0) {
      const matchedTitleCount = titleTokens.filter((token) =>
        candidateCombined.includes(token),
      ).length;
      const requiredTitleCount = Math.max(1, Math.ceil(titleTokens.length * 0.6));
      if (matchedTitleCount < requiredTitleCount) continue;
    }

    if (artistTokens.length > 0) {
      const hasArtist = artistTokens.some((token) => candidateCombined.includes(token));
      if (!hasArtist) continue;
    }

    const diff =
      options.targetDurationSeconds > 0 && dur > 0
        ? Math.abs(dur - options.targetDurationSeconds)
        : 20;

    let penalty = diff;
    if (titleLower.includes('official audio') || titleLower.includes('lyrics')) penalty -= 4;

    ranked.push({ url: candidateUrl, durationSeconds: dur, score: penalty });
  }

  return ranked.sort((a, b) => a.score - b.score);
}

async function searchAndDownloadMusic(options: {
  queries: Array<{ query: string; isYouTube: boolean }>;
  targetTitle: string;
  targetArtist: string;
  targetDurationSeconds: number;
  directory: string;
  outputArgs: string[];
  baseArgs: string[];
  jsRuntimeArgs: string[];
  cleanup: () => Promise<void>;
  signal?: AbortSignal;
}): Promise<string> {
  const minDuration = options.targetDurationSeconds > 60 ? 45 : 0;

  for (const { query, isYouTube } of options.queries) {
    let inspectOutput: ProcessResult | null = null;
    try {
      if (isYouTube) {
        inspectOutput = await runYoutubeWithClientFallback(
          (client) =>
            runYtdlpWithRetry(
              [
                ...options.baseArgs,
                ...options.jsRuntimeArgs,
                '--extractor-args',
                `youtube:player_client=${client}`,
                '--dump-single-json',
                '--flat-playlist',
                '--skip-download',
                query,
              ],
              {
                timeoutMs: INSPECT_TIMEOUT_MS,
                fallbackMessage: 'Pencarian audio gagal.',
                signal: options.signal,
              },
            ),
          options.signal,
        );
      } else {
        inspectOutput = await runYtdlpWithRetry(
          [
            ...options.baseArgs,
            '--dump-single-json',
            '--flat-playlist',
            '--skip-download',
            query,
          ],
          {
            timeoutMs: INSPECT_TIMEOUT_MS,
            fallbackMessage: 'Pencarian audio gagal.',
            signal: options.signal,
          },
        );
      }
    } catch (error) {
      if (options.signal?.aborted) throw error;
      console.warn(
        `[music] Pencarian "${query}" gagal: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      continue;
    }

    let raw: RawInfo;
    try {
      raw = parseInspectJson(inspectOutput.stdout);
    } catch {
      continue;
    }

    const candidates = rankSearchCandidates(raw.entries ?? [], {
      targetTitle: options.targetTitle,
      targetArtist: options.targetArtist,
      targetDurationSeconds: options.targetDurationSeconds,
      isYouTube,
    });

    if (candidates.length === 0) {
      console.warn(`[music] Tidak ada kandidat penuh (>= ${minDuration}s) untuk "${query}".`);
      continue;
    }

    for (const candidate of candidates.slice(0, 3)) {
      try {
        await options.cleanup();
        if (isYouTube) {
          await runYoutubeWithClientFallback(async (client) => {
            await options.cleanup();
            await runYtdlpWithRetry(
              [
                ...options.baseArgs,
                ...options.jsRuntimeArgs,
                '--extractor-args',
                `youtube:player_client=${client}`,
                ...options.outputArgs,
                candidate.url,
              ],
              {
                timeoutMs: DOWNLOAD_TIMEOUT_MS,
                fallbackMessage: 'Unduhan kandidat audio gagal.',
                signal: options.signal,
                cleanup: options.cleanup,
              },
            );
          }, options.signal);
        } else {
          await runYtdlpWithRetry(
            [...options.baseArgs, ...options.outputArgs, candidate.url],
            {
              timeoutMs: DOWNLOAD_TIMEOUT_MS,
              fallbackMessage: 'Unduhan kandidat audio gagal.',
              signal: options.signal,
              cleanup: options.cleanup,
            },
          );
        }

        const files = (await readdir(options.directory)).filter(
          (file) => file.endsWith('.mp3') && !file.endsWith('.part'),
        );
        if (files.length === 0) continue;

        const filePath = path.join(options.directory, files[0]);
        const actualDur = await probeAudioDurationSeconds(filePath, options.signal);
        if (
          (minDuration > 0 && actualDur > 0 && actualDur < minDuration) ||
          (options.targetDurationSeconds > 0 &&
            actualDur > 0 &&
            Math.abs(actualDur - options.targetDurationSeconds) > 25)
        ) {
          console.warn(
            `[music] Kandidat "${candidate.url}" berdurasi ${actualDur}s tidak cocok dengan target ${options.targetDurationSeconds}s, dilewati.`,
          );
          await options.cleanup();
          continue;
        }

        return filePath;
      } catch (error) {
        if (options.signal?.aborted) throw error;
        console.warn(
          `[music] Kandidat "${candidate.url}" gagal diunduh: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        await options.cleanup();
      }
    }
  }

  throw new MediaError(
    'Audio asli lagu ini dibatasi/DRM di server cloud. Coba lagi atau gunakan tautan YouTube reguler.',
    422,
  );
}

/**
 * Unduh audio MP3 320kbps untuk YouTube Music (langsung + fallback non-DRM)
 * atau Spotify (pencarian kandidat ytsearch5/scsearch5 dengan filter durasi).
 */
export async function downloadMusicAudio(options: MusicAudioOptions): Promise<string> {
  const normalizedUrl = normalizeYoutubeUrl(options.url);
  const platform = platformFromUrl(normalizedUrl);
  const template = path.join(options.directory, 'audio.%(ext)s');
  const outputArgs = [
    '--no-mtime',
    '--no-part',
    '-f',
    'ba/b',
    '-x',
    '--audio-format',
    'mp3',
    '--audio-quality',
    '320K',
    '-o',
    template,
  ];

  const cleanup = async () => {
    const leftover = await readdir(options.directory).catch(() => [] as string[]);
    await Promise.all(
      leftover
        .filter((file) => file.startsWith('audio.'))
        .map((file) => rm(path.join(options.directory, file), { force: true }).catch(() => undefined)),
    );
  };

  const baseArgs = ['--no-warnings', '--quiet', '--no-progress'];
  const cookiesFile = await getCookiesFile();
  if (cookiesFile) baseArgs.push('--cookies', cookiesFile);
  const jsRuntimeArgs = await getJsRuntimeArgs();
  const artist = cleanSearchPart(cleanTopicAuthor(options.artist));
  const title = cleanSearchPart(options.title);
  const targetDurationSeconds = options.targetDurationSeconds ?? 0;

  if (platform === 'spotify') {
    return searchAndDownloadMusic({
      queries: [
        { query: `ytsearch5:${artist} - ${title} official audio`, isYouTube: true },
        { query: `ytsearch5:${artist} - ${title}`, isYouTube: true },
        { query: `scsearch5:${artist} - ${title}`, isYouTube: false },
      ],
      targetTitle: title,
      targetArtist: artist,
      targetDurationSeconds,
      directory: options.directory,
      outputArgs,
      baseArgs,
      jsRuntimeArgs,
      cleanup,
      signal: options.signal,
    });
  }

  const downloadDirect = async (targetUrl: URL) => {
    await runYoutubeWithClientFallback(async (client) => {
      await cleanup();
      const args = [
        ...(await commonYtdlpArgs(targetUrl, { playerClient: client })),
        ...outputArgs,
        targetUrl.toString(),
      ];
      await runYtdlpWithRetry(args, {
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
        fallbackMessage: 'Unduhan audio MP3 gagal diproses. Coba lagi.',
        signal: options.signal,
        cleanup,
      });
    }, options.signal);
  };

  try {
    await downloadDirect(normalizedUrl);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const mediaError =
      error instanceof MediaError
        ? error
        : new MediaError('Unduhan audio MP3 gagal diproses. Coba lagi.', 502);

    if (!isYouTubeBotOrForbiddenError(mediaError)) {
      throw mediaError;
    }

    const standardUrl = toStandardYoutubeWatchUrl(normalizedUrl);
    let directRecovered = false;
    if (standardUrl) {
      console.warn('[music] music.youtube.com terkena DRM/blokir, mencoba URL standar youtube.com...');
      try {
        await downloadDirect(standardUrl);
        directRecovered = true;
      } catch (stdError) {
        if (options.signal?.aborted) throw stdError;
      }
    }

    if (!directRecovered) {
      const videoId = extractYoutubeVideoId(normalizedUrl);
      if (videoId) {
        console.warn(`[music] Mencoba stream langsung dari Video ID asli ${videoId} via youtubei.js...`);
        await cleanup();
        const innertubePath = await downloadAudioWithInnertube({
          videoId,
          directory: options.directory,
          signal: options.signal,
        });
        if (innertubePath) {
          return innertubePath;
        }
      }

      console.warn(
        `[music] Track YouTube Music terkena DRM/blokir, mencari versi non-DRM "${artist} - ${title}"...`,
      );
      return searchAndDownloadMusic({
        queries: [
          { query: `ytsearch5:${artist} - ${title}`, isYouTube: true },
          { query: `scsearch5:${artist} - ${title}`, isYouTube: false },
        ],
        targetTitle: title,
        targetArtist: artist,
        targetDurationSeconds,
        directory: options.directory,
        outputArgs,
        baseArgs,
        jsRuntimeArgs,
        cleanup,
        signal: options.signal,
      });
    }
  }

  const files = (await readdir(options.directory)).filter(
    (file) => file.endsWith('.mp3') && !file.endsWith('.part'),
  );

  if (files.length === 0) {
    throw new MediaError('File audio MP3 tidak ditemukan. Coba lagi.', 502);
  }

  const filePath = path.join(options.directory, files[0]);
  const fileInfo = await stat(filePath).catch(() => null);
  if (!fileInfo || !fileInfo.isFile() || fileInfo.size === 0) {
    throw new MediaError('File audio MP3 kosong. Coba lagi.', 502);
  }

  return filePath;
}

export async function downloadToDirectory(options: DownloadOptions): Promise<string> {
  try {
    return await downloadWithYtdlp(options);
  } catch (error) {
    const mediaError =
      error instanceof MediaError
        ? error
        : new MediaError('Unduhan gagal diproses. Coba lagi.', 502);

    if (options.signal?.aborted || platformFromUrl(options.url) !== 'tiktok') {
      throw mediaError;
    }

    if (mediaError.detail) {
      console.error(
        `[download] yt-dlp gagal untuk TikTok: ${mediaError.message}\n${mediaError.detail}`,
      );
    } else {
      console.error(`[download] yt-dlp gagal untuk TikTok: ${mediaError.message}`);
    }
    console.log('[download] Mencoba fallback TikTok (tikwm)...');

    try {
      const filePath = await downloadTikTokFallback({
        url: options.url,
        mode: options.mode,
        forPreview: options.forPreview,
        directory: options.directory,
        signal: options.signal,
      });
      console.log('[download] Fallback TikTok berhasil mengunduh media.');
      return filePath;
    } catch (fallbackError) {
      if (options.signal?.aborted) throw mediaError;

      if (fallbackError instanceof MediaError) {
        console.error(
          `[download] Fallback TikTok gagal: ${fallbackError.message}${
            fallbackError.detail ? `\n${fallbackError.detail}` : ''
          }`,
        );
        if (fallbackError.status !== 502 && fallbackError.status !== 504) {
          throw fallbackError;
        }
      } else {
        console.error('[download] Fallback TikTok gagal:', fallbackError);
      }

      throw mediaError;
    }
  }
}
