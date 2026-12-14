import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Innertube, type Types } from 'youtubei.js';

const INNERTUBE_CLIENTS: Types.InnerTubeClient[] = ['TV', 'ANDROID', 'IOS'];
const INNERTUBE_TIMEOUT_MS = 20_000;
const FFMPEG_CONVERT_TIMEOUT_MS = 120_000;
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let innertubePromise: Promise<Innertube> | null = null;

function getInnertube(): Promise<Innertube> {
  if (!innertubePromise) {
    innertubePromise = Innertube.create().catch((error) => {
      innertubePromise = null;
      throw error;
    });
  }
  return innertubePromise;
}

export function extractYoutubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
  }
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    const v = url.searchParams.get('v');
    if (v && /^[A-Za-z0-9_-]{6,20}$/.test(v)) return v;
    const segments = url.pathname.split('/').filter(Boolean);
    if ((segments[0] === 'shorts' || segments[0] === 'embed') && segments[1]) {
      return /^[A-Za-z0-9_-]{6,20}$/.test(segments[1]) ? segments[1] : null;
    }
  }
  return null;
}

export interface InnertubeMetadata {
  title: string;
  author: string;
  durationSeconds: number;
  thumbnailUrl: string;
}

export async function inspectWithInnertube(
  videoId: string,
  signal?: AbortSignal,
): Promise<InnertubeMetadata | null> {
  if (signal?.aborted) return null;
  let yt: Innertube;
  try {
    yt = await getInnertube();
  } catch {
    return null;
  }

  for (const client of INNERTUBE_CLIENTS) {
    if (signal?.aborted) return null;
    try {
      const info = await yt.getBasicInfo(videoId, { client });
      const basic = info.basic_info;
      const title = (basic.title || '').trim();
      if (!title) continue;

      const rawAuthor = (basic.author || basic.channel?.name || 'Tidak diketahui').trim();
      const author = rawAuthor.replace(/\s*-\s*topic$/i, '').trim() || 'Tidak diketahui';
      const durationSeconds = Math.max(0, Math.round(Number(basic.duration) || 0));
      const thumbs = [...(basic.thumbnail ?? [])].sort(
        (a, b) => (b.width ?? 0) - (a.width ?? 0),
      );
      const thumbnailUrl = thumbs[0]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

      return { title, author, durationSeconds, thumbnailUrl };
    } catch (error) {
      console.warn(
        `[youtubei] getBasicInfo(${client}) gagal untuk ${videoId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  return null;
}

export async function fetchYoutubeLengthSeconds(
  videoId: string,
  signal?: AbortSignal,
): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const response = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      signal: controller.signal,
      headers: { 'User-Agent': BROWSER_USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9' },
    });
    if (!response.ok) return 0;
    const html = await response.text();
    const match = /"lengthSeconds"\s*:\s*"(\d+)"/.exec(html);
    if (!match?.[1]) return 0;
    const parsed = Number.parseInt(match[1], 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

function convertToMp3(inputPath: string, outputPath: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }

    const child = spawn(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        inputPath,
        '-vn',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '320k',
        outputPath,
      ],
      { windowsHide: true, shell: false, stdio: ['ignore', 'ignore', 'pipe'] },
    );

    let settled = false;
    let stderr = '';
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error('Konversi audio ffmpeg melebihi batas waktu.'));
    }, FFMPEG_CONVERT_TIMEOUT_MS);

    const onAbort = () => {
      child.kill('SIGKILL');
      const err = new Error('aborted');
      err.name = 'AbortError';
      finish(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
      if (stderr.length > 4_000) stderr = stderr.slice(-4_000);
    });
    child.on('error', (err) => finish(err));
    child.on('close', (code) => {
      if (code === 0) finish();
      else finish(new Error(stderr.trim() || `ffmpeg exit ${code ?? 'unknown'}`));
    });
  });
}

/**
 * Unduh stream audio langsung dari Video ID asli menggunakan Innertube (youtubei.js)
 * sebelum melakukan pencarian alternatif.
 */
export async function downloadAudioWithInnertube(options: {
  videoId: string;
  directory: string;
  signal?: AbortSignal;
}): Promise<string | null> {
  if (options.signal?.aborted) return null;

  let yt: Innertube;
  try {
    yt = await getInnertube();
  } catch {
    return null;
  }

  const rawPath = path.join(options.directory, 'innertube-audio.bin');
  const mp3Path = path.join(options.directory, 'audio.mp3');

  for (const client of INNERTUBE_CLIENTS) {
    if (options.signal?.aborted) return null;
    try {
      const streamPromise = yt.download(options.videoId, {
        type: 'audio',
        quality: 'best',
        client,
      });
      const stream = await Promise.race([
        streamPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Innertube stream timeout')), INNERTUBE_TIMEOUT_MS),
        ),
      ]);

      const nodeStream = Readable.fromWeb(stream as unknown as import('node:stream/web').ReadableStream);
      await pipeline(nodeStream, createWriteStream(rawPath), { signal: options.signal });

      const rawStat = await stat(rawPath).catch(() => null);
      if (!rawStat || rawStat.size === 0) {
        await rm(rawPath, { force: true }).catch(() => undefined);
        continue;
      }

      await convertToMp3(rawPath, mp3Path, options.signal);
      await rm(rawPath, { force: true }).catch(() => undefined);

      const mp3Stat = await stat(mp3Path).catch(() => null);
      if (mp3Stat && mp3Stat.isFile() && mp3Stat.size > 0) {
        return mp3Path;
      }
    } catch (error) {
      await rm(rawPath, { force: true }).catch(() => undefined);
      await rm(mp3Path, { force: true }).catch(() => undefined);
      if (options.signal?.aborted) return null;
      console.warn(
        `[youtubei] download(${client}) gagal untuk ${options.videoId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  return null;
}
