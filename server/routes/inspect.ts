import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { inspectMedia, MediaError } from '../lib/ytdlp.js';
import { UrlValidationError, validateUrl } from '../lib/validateUrl.js';

const router = Router();

router.post('/', async (req, res) => {
  let sourceUrl: URL;

  try {
    sourceUrl = validateUrl(req.body?.url);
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

  try {
    const data = await inspectMedia(sourceUrl, controller.signal);
    if (controller.signal.aborted) return;
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      id: randomUUID(),
      sourceUrl: sourceUrl.toString(),
      ...data,
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    // Detail teknis hanya ke log server (Railway Deploy Logs); pengguna
    // menerima pesan yang ramah dan bisa ditindaklanjuti.
    if (error instanceof MediaError) {
      console.error(`[inspect] ${error.message}${error.detail ? `\n${error.detail}` : ''}`);
      res.status(error.status >= 400 && error.status < 600 ? error.status : 500).json({
        error: `Gagal mengambil metadata: ${error.message}`,
      });
      return;
    }

    console.error('[inspect] Kesalahan tak terduga:', error);
    res.status(500).json({
      error: 'Gagal mengambil metadata: kesalahan tak terduga di server. Coba lagi.',
    });
  }
});

export default router;
