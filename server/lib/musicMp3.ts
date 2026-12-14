import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { downloadCoverArt } from './coverArt.js';
import { MediaError } from './mediaError.js';
import { downloadMusicAudio, inspectMedia } from './ytdlp.js';

/**
 * Unduhan MP3 320kbps dengan cover art + tag ID3 untuk YouTube Music & Spotify.
 * Audio diambil lewat yt-dlp (Spotify tidak menyediakan audio penuh publik),
 * lalu cover resmi dan tag disematkan memakai ffmpeg.
 */

const FFMPEG_TIMEOUT_MS = 120_000;

function runFfmpeg(args: string[], signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const aborted = new Error('aborted');
      aborted.name = 'AbortError';
      reject(aborted);
      return;
    }

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('ffmpeg', args, {
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch (error) {
      reject(
        new MediaError(
          'ffmpeg gagal dijalankan. Hubungi administrator server.',
          500,
          error instanceof Error ? error.message : String(error),
        ),
      );
      return;
    }

    let settled = false;
    let stderr = '';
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
      finish(new MediaError('Penyematan cover/tag MP3 melebihi batas waktu.', 504));
    }, FFMPEG_TIMEOUT_MS);

    const onAbort = () => {
      child.kill('SIGKILL');
      const aborted = new Error('aborted');
      aborted.name = 'AbortError';
      finish(aborted);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
      if (stderr.length > 16_000) stderr = stderr.slice(-16_000);
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      finish(
        error.code === 'ENOENT'
          ? new MediaError('ffmpeg belum terpasang di server. Hubungi administrator.', 503)
          : new MediaError('Gagal menjalankan ffmpeg.', 500, error.message),
      );
    });

    child.on('close', (code) => {
      if (settled) return;
      if (code === 0) {
        finish();
        return;
      }
      console.error(`[music] ffmpeg gagal (exit ${code ?? 'unknown'}):\n${stderr.trim()}`);
      finish(
        new MediaError(
          'Gagal menyematkan cover/tag ID3 ke MP3.',
          502,
          stderr.trim().slice(-4_000) || undefined,
        ),
      );
    });
  });
}

export interface MusicMp3Options {
  url: URL;
  directory: string;
  signal?: AbortSignal;
}

export interface MusicMp3Result {
  filePath: string;
  title: string;
  artist: string;
  album: string;
}

export async function downloadMusicMp3(options: MusicMp3Options): Promise<MusicMp3Result> {
  const info = await inspectMedia(options.url, options.signal);
  const title = info.title || 'Audio';
  const artist = info.author || 'Tidak diketahui';
  const album = info.album || '';

  const audioPath = await downloadMusicAudio({
    url: options.url,
    title,
    artist,
    targetDurationSeconds: info.durationSeconds,
    directory: options.directory,
    signal: options.signal,
  });

  const audioStat = await stat(audioPath).catch(() => null);
  if (!audioStat || !audioStat.isFile() || audioStat.size === 0) {
    throw new MediaError('File audio MP3 kosong. Coba lagi.', 502);
  }

  let coverPath: string | null = null;
  if (info.thumbnailUrl) {
    try {
      coverPath = await downloadCoverArt(
        info.thumbnailUrl,
        path.join(options.directory, 'cover'),
        { signal: options.signal },
      );
    } catch (error) {
      if (options.signal?.aborted) throw error;
      console.warn(
        `[music] Cover art dilewati: ${error instanceof Error ? error.message : String(error)}`,
      );
      coverPath = null;
    }
  }

  if (!coverPath) {
    return { filePath: audioPath, title, artist, album };
  }

  const outputPath = path.join(options.directory, 'music-tagged.mp3');
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    audioPath,
    '-i',
    coverPath,
    '-map',
    '0:a',
    '-map',
    '1:v',
    '-c:a',
    'copy',
    '-c:v',
    'mjpeg',
    '-id3v2_version',
    '3',
    '-metadata',
    `title=${title}`,
    '-metadata',
    `artist=${artist}`,
    ...(album ? ['-metadata', `album=${album}`] : []),
    '-metadata:s:v',
    'title=Album cover',
    '-metadata:s:v',
    'comment=Cover (front)',
    '-disposition:v',
    'attached_pic',
    outputPath,
  ];

  await runFfmpeg(args, options.signal);

  const outputStat = await stat(outputPath).catch(() => null);
  if (!outputStat || !outputStat.isFile() || outputStat.size === 0) {
    throw new MediaError('File MP3 bertag tidak terbentuk. Coba lagi.', 502);
  }

  return { filePath: outputPath, title, artist, album };
}
