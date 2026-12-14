import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { MediaError } from '../lib/mediaError.js';
import {
  detectImageExtension,
  openAllowedMedia,
  sanitizeMediaName,
} from '../lib/remoteMedia.js';

const router = Router();

function contentDisposition(filename: string, inline: boolean): string {
  const asciiFallback = filename
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

router.get('/', async (req, res) => {
  const inline = req.query.inline === '1';
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  let media: Awaited<ReturnType<typeof openAllowedMedia>> | undefined;

  try {
    media = await openAllowedMedia(req.query.url, {
      timeoutMs: 90_000,
      signal: controller.signal,
    });

    const contentType = (media.response.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('image/')) {
      throw new MediaError('URL tersebut bukan file gambar yang didukung.', 415);
    }

    const extension = detectImageExtension(contentType, media.finalUrl);
    const baseName = sanitizeMediaName(req.query.name, 'foto');
    const filename = baseName.toLowerCase().endsWith(`.${extension}`)
      ? baseName
      : `${baseName}.${extension}`;
    const contentLength = media.response.headers.get('content-length');

    res.status(200);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', contentDisposition(filename, inline));
    if (contentLength) res.setHeader('Content-Length', contentLength);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (!media.response.body) {
      throw new MediaError('CDN media tidak mengirim body gambar.', 502);
    }
    await pipeline(Readable.fromWeb(media.response.body as never), res);
  } catch (error) {
    if (controller.signal.aborted) return;
    if (!res.headersSent) {
      if (error instanceof MediaError) {
        res.status(error.status >= 400 && error.status < 600 ? error.status : 502).json({
          error: error.message,
        });
      } else {
        console.error('[download-image] Error:', error);
        res.status(502).json({ error: 'Gagal mengunduh gambar dari CDN.' });
      }
    } else if (!res.destroyed) {
      res.destroy();
    }
  } finally {
    media?.dispose();
  }
});

export default router;
