import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { downloadMusicMp3 } from '../lib/musicMp3.js';
import {
  createDownloadDirectory,
  downloadToDirectory,
  inspectMedia,
  MediaError,
  removeDownloadDirectory,
  sanitizeFilename,
} from '../lib/ytdlp.js';
import { UrlValidationError, validateUrl } from '../lib/validateUrl.js';

const router = Router();
const FORMAT_ID_PATTERN = /^[A-Za-z0-9_.+-]{1,80}$/;

function contentDisposition(filename: string): string {
  const asciiFallback = filename
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_');
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

router.get('/', async (req, res) => {
  const rawUrl = req.query.url;
  const mode = req.query.mode;
  const formatId = typeof req.query.formatId === 'string' ? req.query.formatId : undefined;

  if (mode !== 'hd' && mode !== 'mp3') {
    res.status(400).json({ error: 'Mode unduhan tidak valid. Pilih video HD atau audio MP3.' });
    return;
  }

  if (formatId && !FORMAT_ID_PATTERN.test(formatId)) {
    res.status(400).json({ error: 'Format yang dipilih tidak valid.' });
    return;
  }

  let sourceUrl: URL;
  try {
    sourceUrl = validateUrl(rawUrl);
  } catch (error) {
    const message =
      error instanceof UrlValidationError
        ? error.message
        : 'Tautan tidak valid. Gunakan tautan video dari platform yang didukung.';
    res.status(400).json({ error: message });
    return;
  }

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  let directory: string | undefined;

  try {
    const info = await inspectMedia(sourceUrl, controller.signal);
    directory = await createDownloadDirectory();

    const isMusic = info.mediaType === 'audio' || info.platform === 'spotify' || info.platform === 'youtube-music';
    if (info.platform === 'spotify' && mode !== 'mp3') {
      throw new MediaError('Audio Spotify hanya tersedia sebagai MP3 320kbps.', 400);
    }

    const musicResult =
      mode === 'mp3' && isMusic
        ? await downloadMusicMp3({
            url: sourceUrl,
            directory,
            signal: controller.signal,
          })
        : null;
    const filePath = musicResult
      ? musicResult.filePath
      : await downloadToDirectory({
          url: sourceUrl,
          mode,
          formatId,
          directory,
          signal: controller.signal,
        });
    const fileInfo = await stat(filePath);
    const extension = mode === 'mp3' ? '.mp3' : '.mp4';
    const filename = sanitizeFilename(musicResult?.title || info.title, extension);

    res.status(200);
    res.setHeader('Content-Type', mode === 'mp3' ? 'audio/mpeg' : 'video/mp4');
    res.setHeader('Content-Disposition', contentDisposition(filename));
    res.setHeader('Content-Length', fileInfo.size);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    await pipeline(createReadStream(filePath), res);
  } catch (error) {
    if (controller.signal.aborted) return;

    if (error instanceof MediaError) {
      if (!res.headersSent) {
        console.error(`[download] ${error.message}${error.detail ? `\n${error.detail}` : ''}`);
        res.status(error.status).json({ error: error.message });
      } else if (!res.destroyed) {
        res.destroy();
      }
      return;
    }

    console.error('Download error:', error);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Unduhan gagal diproses. Coba lagi beberapa saat lagi.' });
    } else if (!res.destroyed) {
      res.destroy();
    }
  } finally {
    if (directory) await removeDownloadDirectory(directory);
  }
});

export default router;
