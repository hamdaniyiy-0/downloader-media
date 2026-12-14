import { spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import { createWriteStream } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { MediaError } from './mediaError.js';
import { isPrivateIPv4, isPrivateIPv6 } from './validateUrl.js';
import type { AudioFormat, InspectResultData, VideoFormat } from './ytdlp.js';

const TIKWM_API_URL = 'https://www.tikwm.com/api/';
const FALLBACK_TIMEOUT_MS = 15_000;
const FALLBACK_DOWNLOAD_TIMEOUT_MS = Number(
  process.env.MEDIAVAULT_FALLBACK_TIMEOUT_MS || 180_000,
);
const MAX_REDIRECTS = 5;
const MAX_FALLBACK_BYTES = 512 * 1024 * 1024;
const MAX_LOGGED_STDERR_CHARS = 8_000;
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PRIVATE_HOST_SUFFIXES = ['.local', '.localhost', '.internal', '.home'];

interface TikwmAuthor {
  unique_id?: string;
  uniqueId?: string;
  nickname?: string;
}

interface TikwmMusicInfo {
  title?: string;
  author?: string;
  play?: string;
  duration?: number;
}

interface TikwmData {
  id?: string;
  title?: string;
  author?: TikwmAuthor | string;
  duration?: number;
  cover?: string;
  origin_cover?: string;
  play?: string;
  hdplay?: string;
  wmplay?: string;
  music?: string;
  music_info?: TikwmMusicInfo;
  size?: number;
  hd_size?: number;
  width?: number;
  height?: number;
  images?: string[];
}

interface TikwmResponse {
  code?: number;
  msg?: string;
  data?: TikwmData | null;
}

interface SafeFetchOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Validasi URL sebelum di-fetch: wajib HTTPS, tanpa kredensial, dan tidak
 * mengarah ke localhost/IP privat (mencegah SSRF lewat respons API fallback).
 */
async function assertSafeRemoteUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new MediaError('URL fallback TikTok tidak valid.', 502);
  }

  if (parsed.protocol !== 'https:') {
    throw new MediaError('URL fallback TikTok harus memakai HTTPS.', 502);
  }

  if (parsed.username || parsed.password) {
    throw new MediaError('URL fallback TikTok tidak boleh memuat kredensial.', 502);
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (
    !host ||
    host === 'localhost' ||
    PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new MediaError('URL fallback TikTok mengarah ke alamat lokal/privat.', 502);
  }

  const bareHost = host.replace(/^\[|\]$/g, '');
  if (net.isIP(bareHost) === 4 && isPrivateIPv4(bareHost)) {
    throw new MediaError('URL fallback TikTok mengarah ke IP privat.', 502);
  }
  if (net.isIP(bareHost) === 6 && isPrivateIPv6(bareHost)) {
    throw new MediaError('URL fallback TikTok mengarah ke IP privat.', 502);
  }

  if (!net.isIP(bareHost)) {
    let addresses: Array<{ address: string; family: number }>;
    try {
      addresses = await dns.lookup(bareHost, { all: true, verbatim: true });
    } catch (error) {
      throw new MediaError(
        'Host fallback TikTok tidak dapat diverifikasi.',
        502,
        errorMessage(error),
      );
    }

    for (const address of addresses) {
      if (net.isIP(address.address) === 4 && isPrivateIPv4(address.address)) {
        throw new MediaError('URL fallback TikTok mengarah ke IP privat.', 502);
      }
      if (net.isIP(address.address) === 6 && isPrivateIPv6(address.address)) {
        throw new MediaError('URL fallback TikTok mengarah ke IP privat.', 502);
      }
    }
  }

  return parsed;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Fetch dengan validasi SSRF di setiap hop redirect, timeout total (termasuk
 * pembacaan body), serta penghubung AbortSignal dari request pengguna.
 */
async function withSafeFetch<T>(
  rawUrl: string,
  options: SafeFetchOptions,
  handler: (response: Response, finalUrl: URL) => Promise<T>,
): Promise<T> {
  if (options.signal?.aborted) throw abortError();

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let currentUrl = await assertSafeRemoteUrl(rawUrl);

    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      let response: Response;
      try {
        response = await fetch(currentUrl, {
          redirect: 'manual',
          signal: controller.signal,
          headers: options.headers,
        });
      } catch (error) {
        if (options.signal?.aborted) throw abortError();
        if (timedOut) {
          throw new MediaError('Permintaan ke fallback TikTok melebihi batas waktu.', 504);
        }
        throw new MediaError(
          'Gagal menghubungi layanan fallback TikTok.',
          502,
          errorMessage(error),
        );
      }

      if (isRedirectStatus(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => undefined);
        if (!location) {
          throw new MediaError('Pengalihan fallback TikTok tanpa tujuan.', 502);
        }
        currentUrl = await assertSafeRemoteUrl(new URL(location, currentUrl).toString());
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new MediaError(`Layanan fallback TikTok membalas HTTP ${response.status}.`, 502);
      }

      return await handler(response, currentUrl);
    }

    throw new MediaError('Terlalu banyak pengalihan dari layanan fallback TikTok.', 502);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

function resolveRemoteUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'undefined' || trimmed === 'null') return undefined;
  try {
    return new URL(trimmed, 'https://www.tikwm.com').toString();
  } catch {
    return undefined;
  }
}

async function fetchTikTokData(sourceUrl: URL, signal?: AbortSignal): Promise<TikwmData> {
  const apiUrl = new URL(TIKWM_API_URL);
  apiUrl.searchParams.set('url', sourceUrl.toString());
  apiUrl.searchParams.set('hd', '1');

  const body = await withSafeFetch(
    apiUrl.toString(),
    {
      timeoutMs: FALLBACK_TIMEOUT_MS,
      signal,
      headers: {
        Accept: 'application/json, text/plain, */*',
        'User-Agent': BROWSER_USER_AGENT,
      },
    },
    async (response) => {
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        throw new MediaError('Fallback TikTok mengembalikan halaman HTML, bukan metadata.', 502);
      }
      return response.text();
    },
  );

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new MediaError('Respons fallback TikTok bukan JSON yang valid.', 502, body.slice(0, 500));
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new MediaError('Respons fallback TikTok tidak dikenali.', 502);
  }

  const payload = parsed as TikwmResponse;
  if (typeof payload.code === 'number' && payload.code !== 0) {
    throw new MediaError(
      payload.msg ? `Fallback TikTok: ${payload.msg}` : 'Fallback TikTok gagal mengambil data.',
      502,
    );
  }

  if (!payload.data || typeof payload.data !== 'object') {
    throw new MediaError('Fallback TikTok tidak mengembalikan data video.', 422);
  }

  return payload.data;
}

function authorName(data: TikwmData): string {
  if (typeof data.author === 'string' && data.author.trim()) return data.author.trim();
  if (data.author && typeof data.author === 'object') {
    const author = data.author;
    return (author.nickname || author.unique_id || author.uniqueId || '').trim();
  }
  return '';
}

function pickVideoUrl(data: TikwmData): string | undefined {
  return (
    resolveRemoteUrl(data.hdplay) ||
    resolveRemoteUrl(data.play) ||
    resolveRemoteUrl(data.wmplay)
  );
}

function hasSlideshow(data: TikwmData): boolean {
  return Array.isArray(data.images) && data.images.some((image) => resolveRemoteUrl(image));
}

async function downloadRemoteToFile(
  rawUrl: string,
  targetPath: string,
  options: SafeFetchOptions,
): Promise<void> {
  await withSafeFetch(rawUrl, options, async (response) => {
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html') || contentType.includes('application/json')) {
      throw new MediaError('Fallback TikTok mengembalikan konten yang bukan media.', 502);
    }

    const contentLength = Number(response.headers.get('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_FALLBACK_BYTES) {
      throw new MediaError('Ukuran media fallback TikTok terlalu besar untuk diunduh.', 413);
    }

    if (!response.body) {
      throw new MediaError('Fallback TikTok tidak mengirim stream media.', 502);
    }

    const fileStream = createWriteStream(targetPath);
    try {
      await pipeline(Readable.fromWeb(response.body as never), fileStream);
    } catch (error) {
      await rm(targetPath, { force: true }).catch(() => undefined);
      if (options.signal?.aborted) throw abortError();
      if ((error as Error | undefined)?.name === 'AbortError') {
        throw new MediaError('Unduhan fallback TikTok melebihi batas waktu.', 504);
      }
      throw new MediaError('Gagal menyimpan stream fallback TikTok.', 502, errorMessage(error));
    }

    const fileInfo = await stat(targetPath).catch(() => null);
    if (!fileInfo || !fileInfo.isFile() || fileInfo.size === 0) {
      await rm(targetPath, { force: true }).catch(() => undefined);
      throw new MediaError('File fallback TikTok kosong.', 502);
    }
  });
}

async function removeLeftoverMedia(directory: string): Promise<void> {
  const files = await readdir(directory).catch(() => [] as string[]);
  await Promise.all(
    files
      .filter((file) => file.startsWith('media.') || file.startsWith('fallback-'))
      .map((file) => rm(path.join(directory, file), { force: true }).catch(() => undefined)),
  );
}

function convertToMp3(inputPath: string, outputPath: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stderr = '';
    let child: ReturnType<typeof spawn>;

    try {
      // shell:false + argumen array: tidak ada celah shell injection.
      child = spawn(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          inputPath,
          '-vn',
          '-codec:a',
          'libmp3lame',
          '-b:a',
          '320k',
          outputPath,
        ],
        { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
      );
    } catch (error) {
      reject(new MediaError('Gagal menjalankan ffmpeg untuk MP3 fallback.', 500, errorMessage(error)));
      return;
    }

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new MediaError('Konversi MP3 fallback melebihi batas waktu.', 504));
    }, 120_000);

    const onAbort = () => {
      child.kill('SIGKILL');
      finish(abortError());
    };

    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr = (stderr + chunk.toString()).slice(-MAX_LOGGED_STDERR_CHARS);
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        finish(
          new MediaError(
            'ffmpeg belum terpasang di server sehingga MP3 fallback tidak bisa dibuat.',
            503,
            error.message,
          ),
        );
        return;
      }
      finish(new MediaError('Gagal menjalankan ffmpeg untuk MP3 fallback.', 500, error.message));
    });

    child.on('close', (code) => {
      if (code === 0) {
        finish();
        return;
      }
      finish(
        new MediaError(
          'Gagal mengonversi audio fallback TikTok ke MP3.',
          502,
          stderr.trim() || `ffmpeg exit code ${code ?? 'unknown'}`,
        ),
      );
    });

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function inspectTikTokFallback(
  sourceUrl: URL,
  signal?: AbortSignal,
): Promise<InspectResultData> {
  const data = await fetchTikTokData(sourceUrl, signal);
  const images = (data.images ?? [])
    .map((image) => resolveRemoteUrl(image))
    .filter((image): image is string => Boolean(image));
  const musicUrl = resolveRemoteUrl(data.music) || resolveRemoteUrl(data.music_info?.play);
  const durationSeconds = Math.max(
    0,
    Math.round(Number(data.duration) || Number(data.music_info?.duration) || 0),
  );
  const title = (data.title || 'Postingan TikTok tanpa judul').trim();
  const author = authorName(data) || 'Tidak diketahui';

  if (images.length > 0) {
    const slideshowFormat: VideoFormat = {
      type: 'video',
      formatId: 'slideshow',
      label: `${images.length} Foto`,
      resolution: 'Slideshow',
      ext: 'mp4',
      approxSizeBytes: 0,
    };
    const audioFormat: AudioFormat = {
      type: 'audio',
      formatId: 'mp3-320',
      label: 'MP3 320kbps',
      resolution: 'Audio',
      ext: 'mp3',
      approxSizeBytes: durationSeconds > 0 ? Math.round((320_000 * durationSeconds) / 8) : 0,
    };

    return {
      platform: 'tiktok',
      title,
      author,
      durationSeconds,
      thumbnailUrl: images[0],
      mediaType: 'images',
      images,
      ...(musicUrl ? { audioUrl: musicUrl } : {}),
      recommendedFormat: slideshowFormat,
      availableFormats: [slideshowFormat, ...(musicUrl ? [audioFormat] : [])],
    };
  }

  const videoUrl = pickVideoUrl(data);
  if (!videoUrl) {
    throw new MediaError('TikTok tidak mengembalikan stream video yang bisa diunduh.', 422);
  }

  const width = Number(data.width) > 0 ? Number(data.width) : 0;
  const height = Number(data.height) > 0 ? Number(data.height) : 0;
  const sizeBytes = Math.round(Number(data.hd_size) || Number(data.size) || 0);

  const recommendedFormat: VideoFormat = {
    type: 'video',
    formatId: 'tiktok-fallback-hd',
    label: height > 0 ? `${height}p MP4` : 'HD MP4',
    resolution: width > 0 && height > 0 ? `${width}×${height}` : 'Tidak diketahui',
    ext: 'mp4',
    approxSizeBytes: Math.max(0, sizeBytes),
  };

  const audioFormat: AudioFormat = {
    type: 'audio',
    formatId: 'mp3-320',
    label: 'MP3 320kbps',
    resolution: 'Audio',
    ext: 'mp3',
    approxSizeBytes: durationSeconds > 0 ? Math.round((320_000 * durationSeconds) / 8) : 0,
  };

  const previewUrl = resolveRemoteUrl(data.play) || resolveRemoteUrl(data.hdplay);

  return {
    platform: 'tiktok',
    title,
    author,
    durationSeconds,
    thumbnailUrl: resolveRemoteUrl(data.cover) || resolveRemoteUrl(data.origin_cover) || '',
    mediaType: 'video',
    ...(previewUrl ? { previewUrl } : {}),
    recommendedFormat,
    // TikTok hanya punya satu kualitas video (HD otomatis). Audio tetap
    // disertakan agar tombol MP3 mendapat estimasi ukuran, sama seperti UI.
    availableFormats: [recommendedFormat, audioFormat],
  };
}

export interface TikTokFallbackDownloadOptions {
  url: URL;
  mode: 'hd' | 'mp3';
  forPreview?: boolean;
  directory: string;
  signal?: AbortSignal;
}

export async function downloadTikTokFallback(
  options: TikTokFallbackDownloadOptions,
): Promise<string> {
  const data = await fetchTikTokData(options.url, options.signal);
  await removeLeftoverMedia(options.directory);

  const mediaHeaders = {
    Accept: '*/*',
    Referer: 'https://www.tiktok.com/',
    'User-Agent': BROWSER_USER_AGENT,
  };
  const downloadOptions: SafeFetchOptions = {
    timeoutMs: FALLBACK_DOWNLOAD_TIMEOUT_MS,
    signal: options.signal,
    headers: mediaHeaders,
  };

  if (options.mode === 'mp3') {
    const targetPath = path.join(options.directory, 'media.mp3');
    const musicUrl = resolveRemoteUrl(data.music) || resolveRemoteUrl(data.music_info?.play);

    if (musicUrl) {
      await downloadRemoteToFile(musicUrl, targetPath, downloadOptions);
      return targetPath;
    }

    const videoUrl = pickVideoUrl(data);
    if (!videoUrl) {
      throw new MediaError('Audio fallback TikTok tidak tersedia untuk konten ini.', 422);
    }

    const videoPath = path.join(options.directory, 'fallback-video.mp4');
    await downloadRemoteToFile(videoUrl, videoPath, downloadOptions);
    try {
      await convertToMp3(videoPath, targetPath, options.signal);
    } finally {
      await rm(videoPath, { force: true }).catch(() => undefined);
    }

    const audioInfo = await stat(targetPath).catch(() => null);
    if (!audioInfo || !audioInfo.isFile() || audioInfo.size === 0) {
      throw new MediaError('File MP3 fallback TikTok kosong.', 502);
    }
    return targetPath;
  }

  const targetPath = path.join(options.directory, 'media.mp4');
  // Pratinjau memakai stream non-HD agar lebih cepat; unduhan HD memakai hdplay.
  const videoUrl = options.forPreview
    ? resolveRemoteUrl(data.play) || pickVideoUrl(data)
    : pickVideoUrl(data);

  if (!videoUrl) {
    if (hasSlideshow(data)) {
      throw new MediaError(
        'Konten TikTok ini hanya berisi foto/slideshow, sehingga tidak ada video yang bisa diunduh.',
        422,
      );
    }
    throw new MediaError('Stream video fallback TikTok tidak tersedia.', 422);
  }

  await downloadRemoteToFile(videoUrl, targetPath, downloadOptions);
  return targetPath;
}
