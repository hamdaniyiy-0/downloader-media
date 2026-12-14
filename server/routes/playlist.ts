import { Router } from 'express';
import { inspectPlaylist, MediaError } from '../lib/ytdlp.js';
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
        : 'Tautan playlist tidak valid.';
    res.status(400).json({ error: message });
    return;
  }

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const data = await inspectPlaylist(sourceUrl, controller.signal);
    if (controller.signal.aborted) return;
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(data);
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error instanceof MediaError) {
      console.error(`[playlist] ${error.message}${error.detail ? `\n${error.detail}` : ''}`);
      res.status(error.status >= 400 && error.status < 600 ? error.status : 502).json({
        error: error.message,
        ...(error.detail ? { detail: error.detail } : {}),
      });
      return;
    }
    console.error('[playlist] Kesalahan tak terduga:', error);
    res.status(500).json({ error: 'Gagal mengambil daftar playlist.' });
  }
});

export default router;
