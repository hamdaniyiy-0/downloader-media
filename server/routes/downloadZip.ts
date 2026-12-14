import { Readable } from 'node:stream';
import { Router } from 'express';
import { ZipArchive } from 'archiver';
import { MediaError } from '../lib/mediaError.js';
import {
  detectImageExtension,
  openAllowedMedia,
  sanitizeMediaName,
} from '../lib/remoteMedia.js';
import { inspectMedia } from '../lib/ytdlp.js';
import { UrlValidationError, validateUrl } from '../lib/validateUrl.js';

const router = Router();
const MAX_ZIP_IMAGES = 30;

function contentDisposition(filename: string): string {
  const asciiFallback = filename
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_');
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

router.get('/', async (req, res) => {
  let sourceUrl: URL;
  try {
    sourceUrl = validateUrl(req.query.url);
  } catch (error) {
    const message =
      error instanceof UrlValidationError
        ? error.message
        : 'Tautan tidak valid. Gunakan tautan postingan yang didukung.';
    res.status(400).json({ error: message });
    return;
  }

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  const disposers: Array<() => void> = [];

  try {
    const info = await inspectMedia(sourceUrl, controller.signal);
    const images = (info.images ?? []).slice(0, MAX_ZIP_IMAGES);
    if (images.length === 0) {
      throw new MediaError('Postingan ini tidak memiliki foto untuk diunduh.', 400);
    }

    const opened = await Promise.allSettled(
      images.map((imageUrl) =>
        openAllowedMedia(imageUrl, { timeoutMs: 90_000, signal: controller.signal }),
      ),
    );

    const usable: Array<{ response: Response; finalUrl: URL; index: number }> = [];
    opened.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        const { response, finalUrl, dispose } = result.value;
        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        if (response.body && contentType.startsWith('image/')) {
          disposers.push(dispose);
          usable.push({ response, finalUrl, index });
        } else {
          void response.body?.cancel().catch(() => undefined);
          dispose();
        }
      } else {
        console.error(`[download-zip] Gagal mengambil foto #${index + 1}:`, result.reason);
      }
    });

    if (usable.length === 0 || controller.signal.aborted) {
      throw new MediaError('Semua foto gagal diambil dari CDN. Coba lagi beberapa saat lagi.', 502);
    }

    const baseName = sanitizeMediaName(info.title, 'mediavault-foto');
    const zipName = `${baseName}.zip`;

    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition(zipName));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const archive = new ZipArchive({ store: true });
    archive.on('warning', (error: Error) => {
      console.warn('[download-zip] Peringatan archiver:', error);
    });
    archive.on('error', (error: Error) => {
      console.error('[download-zip] Error archiver:', error);
      if (!res.destroyed) res.destroy();
    });
    archive.pipe(res);

    const pad = String(usable.length).length;
    for (const item of usable) {
      const extension = detectImageExtension(
        item.response.headers.get('content-type'),
        item.finalUrl,
      );
      const number = String(item.index + 1).padStart(Math.max(2, pad), '0');
      const entryName = `foto-${number}.${extension}`;
      archive.append(Readable.fromWeb(item.response.body as never), { name: entryName });
    }

    await archive.finalize();
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error instanceof MediaError) {
      if (!res.headersSent) {
        res.status(error.status >= 400 && error.status < 600 ? error.status : 502).json({
          error: error.message,
        });
      } else if (!res.destroyed) {
        res.destroy();
      }
    } else {
      console.error('[download-zip] Error:', error);
      if (!res.headersSent) {
        res.status(502).json({ error: 'Gagal membuat arsip ZIP foto.' });
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  } finally {
    for (const dispose of disposers) dispose();
  }
});

export default router;
