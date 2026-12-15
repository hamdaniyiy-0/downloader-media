import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { validateEditRequestBody, type VideoEditOptions } from '../lib/editValidation.js';
import { processEditedVideo, type ProcessedVideoResult } from '../lib/ffmpegEdit.js';
import { UrlValidationError, validateUrl } from '../lib/validateUrl.js';
import {
  createDownloadDirectory,
  downloadToDirectory,
  inspectMedia,
  MediaError,
  removeDownloadDirectory,
  sanitizeFilename,
} from '../lib/ytdlp.js';

const router = Router();
const JOB_TTL_MS = 10 * 60 * 1000;

type JobStage = 'preparing' | 'processing' | 'ready' | 'failed' | 'cancelled';

interface OutputMeta {
  actualBitrateKbps: number;
  outputResolution: string;
  outputSizeBytes: number;
  sourceResolution: string;
}

interface EditJob {
  id: string;
  stage: JobStage;
  progress: number;
  error?: string;
  detail?: string;
  statusCode?: number;
  directory?: string;
  outputPath?: string;
  filename?: string;
  contentType: string;
  outputMeta?: OutputMeta;
  controller: AbortController;
  emitter: EventEmitter;
  cleanupTimer?: NodeJS.Timeout;
}

const jobs = new Map<string, EditJob>();

function contentDisposition(filename: string): string {
  const asciiFallback = filename
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_');
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

async function cleanupJob(job: EditJob): Promise<void> {
  if (job.cleanupTimer) {
    clearTimeout(job.cleanupTimer);
    job.cleanupTimer = undefined;
  }
  const dir = job.directory;
  job.directory = undefined;
  job.outputPath = undefined;
  if (dir) {
    await removeDownloadDirectory(dir);
  }
  jobs.delete(job.id);
}

function scheduleJobExpiry(job: EditJob, ttlMs = JOB_TTL_MS): void {
  if (job.cleanupTimer) clearTimeout(job.cleanupTimer);
  job.cleanupTimer = setTimeout(() => {
    void cleanupJob(job);
  }, ttlMs);
}

function emitJobState(job: EditJob): void {
  job.emitter.emit('state', {
    stage: job.stage,
    progress: job.progress,
    ...(job.stage === 'ready' && job.filename ? { filename: job.filename } : {}),
    ...(job.stage === 'ready' && job.outputMeta ? job.outputMeta : {}),
    ...(job.error ? { error: job.error } : {}),
  });
}

function setOutputMetaHeaders(res: import('express').Response, meta?: OutputMeta): void {
  if (!meta) return;
  res.setHeader('X-Output-Bitrate-Kbps', String(meta.actualBitrateKbps));
  res.setHeader('X-Output-Resolution', meta.outputResolution);
  res.setHeader('X-Output-Size-Bytes', String(meta.outputSizeBytes));
  res.setHeader('X-Source-Resolution', meta.sourceResolution);
}

function outputFileExtension(outputFormat: VideoEditOptions['outputFormat']): string {
  if (outputFormat === 'mp3') return '.mp3';
  if (outputFormat === 'gif') return '.gif';
  if (outputFormat === 'webp') return '.webp';
  return '.mp4';
}

function outputContentType(outputFormat: VideoEditOptions['outputFormat']): string {
  if (outputFormat === 'mp3') return 'audio/mpeg';
  if (outputFormat === 'gif') return 'image/gif';
  if (outputFormat === 'webp') return 'image/webp';
  return 'video/mp4';
}

async function runEditPipeline(options: {
  sourceUrl: URL;
  formatId?: string;
  edits: VideoEditOptions;
  signal: AbortSignal;
  onStage?: (stage: 'preparing' | 'processing', progress: number) => void;
}): Promise<{
  directory: string;
  outputPath: string;
  filename: string;
  contentType: string;
  outputMeta: OutputMeta;
}> {
  const info = await inspectMedia(options.sourceUrl, options.signal);
  if (info.durationSeconds > 0 && options.edits.startSeconds >= info.durationSeconds) {
    throw new MediaError('Waktu mulai melebihi durasi video.', 400);
  }

  const clampedEdits: VideoEditOptions = {
    ...options.edits,
    endSeconds:
      info.durationSeconds > 0
        ? Math.min(options.edits.endSeconds, info.durationSeconds)
        : options.edits.endSeconds,
  };

  if (clampedEdits.endSeconds <= clampedEdits.startSeconds) {
    throw new MediaError(
      'Rentang waktu tidak valid setelah disesuaikan dengan durasi video.',
      400,
    );
  }

  const directory = await createDownloadDirectory();
  try {
    options.onStage?.('preparing', 0);
    const isMp3 = clampedEdits.outputFormat === 'mp3';
    const inputPath = await downloadToDirectory({
      url: options.sourceUrl,
      mode: isMp3 ? 'mp3' : 'hd',
      formatId: isMp3 ? undefined : options.formatId,
      directory,
      signal: options.signal,
    });

    options.onStage?.('processing', 0);
    const ext = outputFileExtension(clampedEdits.outputFormat);
    const outputPath = path.join(directory, `edited${ext}`);
    const processed: ProcessedVideoResult = await processEditedVideo({
      inputPath,
      outputPath,
      edits: clampedEdits,
      signal: options.signal,
      onProgress: (percent) => {
        options.onStage?.('processing', percent);
      },
    });

    const filename = sanitizeFilename(`${info.title} (edited)`, ext);
    const contentType = outputContentType(clampedEdits.outputFormat);
    const outputMeta: OutputMeta = {
      actualBitrateKbps: processed.actualBitrateKbps,
      outputResolution: processed.outputResolution,
      outputSizeBytes: processed.outputSizeBytes,
      sourceResolution: processed.sourceResolution,
    };
    return { directory, outputPath, filename, contentType, outputMeta };
  } catch (error) {
    await removeDownloadDirectory(directory);
    throw error;
  }
}

router.post('/jobs', (req, res) => {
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

  const jobId = crypto.randomUUID();
  const job: EditJob = {
    id: jobId,
    stage: 'preparing',
    progress: 0,
    contentType: outputContentType(validation.data.edits.outputFormat),
    controller: new AbortController(),
    emitter: new EventEmitter(),
  };
  jobs.set(jobId, job);
  scheduleJobExpiry(job);

  void (async () => {
    try {
      const result = await runEditPipeline({
        sourceUrl,
        formatId: validation.data.formatId,
        edits: validation.data.edits,
        signal: job.controller.signal,
        onStage: (stage, progress) => {
          if (job.controller.signal.aborted) return;
          job.stage = stage;
          job.progress = progress;
          emitJobState(job);
        },
      });

      if (job.controller.signal.aborted) {
        await removeDownloadDirectory(result.directory);
        return;
      }

      job.directory = result.directory;
      job.outputPath = result.outputPath;
      job.filename = result.filename;
      job.contentType = result.contentType;
      job.outputMeta = result.outputMeta;
      job.stage = 'ready';
      job.progress = 100;
      emitJobState(job);
      scheduleJobExpiry(job);
    } catch (error) {
      if (job.controller.signal.aborted) {
        job.stage = 'cancelled';
        job.error = 'Proses edit video dibatalkan.';
        emitJobState(job);
        return;
      }

      if (error instanceof MediaError) {
        job.stage = 'failed';
        job.statusCode = error.status;
        job.error = error.message;
        job.detail = error.detail;
      } else {
        console.error('[download-edited/jobs] Error:', error);
        job.stage = 'failed';
        job.statusCode = 502;
        job.error = 'Gagal memproses video edit. Coba lagi beberapa saat lagi.';
      }
      emitJobState(job);
      scheduleJobExpiry(job);
    }
  })();

  res.status(202).json({ jobId });
});

router.get('/jobs/:jobId/events', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    res.status(404).json({ error: 'Job pemrosesan tidak ditemukan atau sudah kedaluwarsa.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendState = (payload: {
    stage: JobStage;
    progress: number;
    filename?: string;
    error?: string;
    actualBitrateKbps?: number;
    outputResolution?: string;
    outputSizeBytes?: number;
  }) => {
    if (res.writableEnded) return;
    res.write(`event: progress\ndata: ${JSON.stringify(payload)}\n\n`);
    if (payload.stage === 'ready' || payload.stage === 'failed' || payload.stage === 'cancelled') {
      res.end();
    }
  };

  sendState({
    stage: job.stage,
    progress: job.progress,
    ...(job.stage === 'ready' && job.filename ? { filename: job.filename } : {}),
    ...(job.stage === 'ready' && job.outputMeta ? job.outputMeta : {}),
    ...(job.error ? { error: job.error } : {}),
  });

  if (job.stage === 'ready' || job.stage === 'failed' || job.stage === 'cancelled') {
    return;
  }

  const onState = (payload: {
    stage: JobStage;
    progress: number;
    filename?: string;
    error?: string;
    actualBitrateKbps?: number;
    outputResolution?: string;
    outputSizeBytes?: number;
  }) => {
    sendState(payload);
  };

  job.emitter.on('state', onState);
  req.on('close', () => {
    job.emitter.off('state', onState);
  });
});

router.get('/jobs/:jobId/file', async (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || job.stage !== 'ready' || !job.outputPath || !job.filename) {
    res.status(404).json({ error: 'File hasil edit belum siap atau sudah kedaluwarsa.' });
    return;
  }

  try {
    const fileInfo = await stat(job.outputPath);
    res.status(200);
    res.setHeader('Content-Type', job.contentType);
    res.setHeader('Content-Disposition', contentDisposition(job.filename));
    res.setHeader('Content-Length', fileInfo.size);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    setOutputMetaHeaders(res, job.outputMeta);

    await pipeline(createReadStream(job.outputPath), res);
  } catch (error) {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Gagal mengirim file hasil edit.' });
    } else if (!res.destroyed) {
      res.destroy();
    }
    console.error('[download-edited/file] Error:', error);
  } finally {
    // Beri masa tenggang 2 menit setelah /file diakses agar tombol ketuk langsung
    // ("Simpan Video HD Sekarang") atau retry/range browser HP tetap berhasil.
    scheduleJobExpiry(job, 2 * 60 * 1000);
  }
});

router.delete('/jobs/:jobId', async (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    res.status(200).json({ cancelled: true });
    return;
  }

  job.stage = 'cancelled';
  job.error = 'Proses edit video dibatalkan.';
  job.controller.abort();
  emitJobState(job);
  await cleanupJob(job);
  res.status(200).json({ cancelled: true });
});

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

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  let directory: string | undefined;

  try {
    const result = await runEditPipeline({
      sourceUrl,
      formatId: validation.data.formatId,
      edits: validation.data.edits,
      signal: controller.signal,
    });
    directory = result.directory;

    const fileInfo = await stat(result.outputPath);
    res.status(200);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', contentDisposition(result.filename));
    res.setHeader('Content-Length', fileInfo.size);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    setOutputMetaHeaders(res, result.outputMeta);

    await pipeline(createReadStream(result.outputPath), res);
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

    console.error('[download-edited] Error:', error);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Gagal memproses video edit. Coba lagi beberapa saat lagi.' });
    } else if (!res.destroyed) {
      res.destroy();
    }
  } finally {
    if (directory) await removeDownloadDirectory(directory);
  }
});

export default router;
