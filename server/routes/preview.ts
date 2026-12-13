import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { UrlValidationError, validateUrl } from '../lib/validateUrl.js';
import {
  createDownloadDirectory,
  downloadToDirectory,
  MediaError,
  removeDownloadDirectory,
} from '../lib/ytdlp.js';

const router = Router();

const PREVIEW_CACHE_TTL_MS = 20 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

interface PreviewCacheEntry {
  key: string;
  directory: string;
  filePath?: string;
  size?: number;
  lastAccessedAt: number;
  readyPromise: Promise<{ filePath: string; size: number }>;
}

const previewCache = new Map<string, PreviewCacheEntry>();

function cacheKeyForUrl(url: URL): string {
  return crypto.createHash('sha256').update(url.toString()).digest('hex');
}

async function evictCacheEntry(entry: PreviewCacheEntry): Promise<void> {
  previewCache.delete(entry.key);
  await removeDownloadDirectory(entry.directory);
}

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const entry of previewCache.values()) {
    if (now - entry.lastAccessedAt > PREVIEW_CACHE_TTL_MS) {
      void evictCacheEntry(entry);
    }
  }
}, CLEANUP_INTERVAL_MS);
cleanupTimer.unref();

async function getOrCreatePreviewFile(
  sourceUrl: URL,
  forceRefresh = false,
): Promise<{ filePath: string; size: number }> {
  const key = cacheKeyForUrl(sourceUrl);
  const existing = previewCache.get(key);

  if (existing && !forceRefresh) {
    existing.lastAccessedAt = Date.now();
    try {
      const result = await existing.readyPromise;
      const fileStat = await stat(result.filePath).catch(() => null);
      if (fileStat && fileStat.isFile() && fileStat.size > 0) {
        return { filePath: result.filePath, size: fileStat.size };
      }
      await evictCacheEntry(existing);
    } catch {
      await evictCacheEntry(existing);
    }
  } else if (existing && forceRefresh) {
    await evictCacheEntry(existing);
  }

  const directory = await createDownloadDirectory();
  const entry: PreviewCacheEntry = {
    key,
    directory,
    lastAccessedAt: Date.now(),
    readyPromise: Promise.resolve({ filePath: '', size: 0 }),
  };

  const readyPromise = (async () => {
    const filePath = await downloadToDirectory({
      url: sourceUrl,
      mode: 'hd',
      formatId: 'res-720',
      forPreview: true,
      directory,
    });
    const fileStat = await stat(filePath);
    if (!fileStat.isFile() || fileStat.size === 0) {
      throw new MediaError('File pratinjau video kosong.', 502);
    }
    entry.filePath = filePath;
    entry.size = fileStat.size;
    return { filePath, size: fileStat.size };
  })();

  entry.readyPromise = readyPromise;
  previewCache.set(key, entry);

  try {
    return await readyPromise;
  } catch (error) {
    await evictCacheEntry(entry);
    throw error;
  }
}

function parseByteRange(
  rangeHeader: string,
  totalSize: number,
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;

  let start: number;
  let end: number;

  if (!rawStart) {
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null;
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : totalSize - 1;
  }

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end >= totalSize ||
    start > end
  ) {
    return null;
  }

  return { start, end };
}

router.get('/', async (req, res) => {
  let sourceUrl: URL;
  try {
    sourceUrl = validateUrl(req.query.url);
  } catch (error) {
    const message =
      error instanceof UrlValidationError
        ? error.message
        : 'Tautan tidak valid. Gunakan tautan video dari platform yang didukung.';
    res.status(400).json({ error: message });
    return;
  }

  const forceRefresh = req.query.refresh === '1';

  try {
    const { filePath, size } = await getOrCreatePreviewFile(sourceUrl, forceRefresh);

    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string') {
      const parsed = parseByteRange(rangeHeader, size);
      if (!parsed) {
        res.status(416);
        res.setHeader('Content-Range', `bytes */${size}`);
        res.end();
        return;
      }

      const { start, end } = parsed;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
      res.setHeader('Content-Length', end - start + 1);

      await pipeline(createReadStream(filePath, { start, end }), res);
      return;
    }

    res.status(200);
    res.setHeader('Content-Length', size);
    await pipeline(createReadStream(filePath), res);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ERR_STREAM_PREMATURE_CLOSE' || req.aborted) {
      return;
    }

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

    console.error('[preview] Error:', error);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Gagal menyiapkan stream pratinjau video.' });
    } else if (!res.destroyed) {
      res.destroy();
    }
  }
});

export default router;
