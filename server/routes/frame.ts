import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { validateEditRequestBody } from '../lib/editValidation.js';
import { extractVideoFrame } from '../lib/ffmpegEdit.js';
import { MediaError } from '../lib/mediaError.js';
import {
  createDownloadDirectory,
  downloadToDirectory,
  inspectMedia,
  removeDownloadDirectory,
  sanitizeFilename,
} from '../lib/ytdlp.js';
import { UrlValidationError, validateUrl } from '../lib/validateUrl.js';

const router = Router();

function contentDisposition(filename: string): string {
  const asciiFallback = filename
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_');
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

router.post('/', async (req, res) => {
  const validation = validateEditRequestBody(req.body);
  if (!validation.ok) {
    res.status(400).json({ error: validation.error });
    return;
  }

  let sourceUrl: URL;
  try {
    sourceUrl = validateUrl(validation.data.url);
  } catch (error) {
    const message =
      error instanceof UrlValidationError
        ? error.message
        : 'Tautan tidak valid. Gunakan tautan video dari platform yang didukung.';
    res.status(400).json({ error: message });
    return;
  }

  const requestedSeconds = Number(req.body?.seconds);
  if (!Number.isFinite(requestedSeconds) || requestedSeconds < 0) {
    res.status(400).json({ error: 'Detik frame tidak valid.' });
    return;
  }

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  let directory: string | undefined;

  try {
    const info = await inspectMedia(sourceUrl, controller.signal);
    if (info.mediaType === 'images') {
      throw new MediaError('Postingan foto tidak memiliki frame video untuk diambil.', 400);
    }

    const seconds =
      info.durationSeconds > 0
        ? Math.min(requestedSeconds, Math.max(0, info.durationSeconds - 0.05))
        : requestedSeconds;

    directory = await createDownloadDirectory();
    const inputPath = await downloadToDirectory({
      url: sourceUrl,
      mode: 'hd',
      formatId: validation.data.formatId,
      directory,
      signal: controller.signal,
    });

    const outputPath = `${directory}/frame.png`;
    await extractVideoFrame({
      inputPath,
      outputPath,
      edits: validation.data.edits,
      seconds,
      signal: controller.signal,
    });

    const fileInfo = await stat(outputPath);
    const filename = sanitizeFilename(`${info.title} frame ${Math.round(seconds)}s`, '.png');

    res.status(200);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', contentDisposition(filename));
    res.setHeader('Content-Length', fileInfo.size);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    await pipeline(createReadStream(outputPath), res);
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error instanceof MediaError) {
      if (!res.headersSent) {
        res.status(error.status >= 400 && error.status < 600 ? error.status : 500).json({
          error: error.message,
          ...(error.detail ? { detail: error.detail } : {}),
        });
      } else if (!res.destroyed) {
        res.destroy();
      }
      return;
    }
    console.error('[frame] Error:', error);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Gagal mengambil frame video.' });
    } else if (!res.destroyed) {
      res.destroy();
    }
  } finally {
    if (directory) await removeDownloadDirectory(directory);
  }
});

export default router;
