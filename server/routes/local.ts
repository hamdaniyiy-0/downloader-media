import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { validateEditRequestBody, type VideoEditOptions } from '../lib/editValidation.js';
import { processEditedVideo } from '../lib/ffmpegEdit.js';
import { MediaError, sanitizeFilename } from '../lib/ytdlp.js';

const execFileAsync = promisify(execFile);

const router = Router();
const TEMP_DIR = path.join(os.tmpdir(), 'mediavault-local');
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const SESSION_TTL_MS = 15 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

const ALLOWED_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi']);
const ALLOWED_VIDEO_MIME = /^video\//i;

interface LocalSession {
  id: string;
  filePath: string;
  originalName: string;
  durationSeconds: number;
  width: number;
  height: number;
  createdAt: number;
}

const sessions = new Map<string, LocalSession>();

void mkdir(TEMP_DIR, { recursive: true }).catch(() => undefined);

function safeExtension(originalName: string): string {
  const ext = path.extname(originalName).toLowerCase();
  return ALLOWED_VIDEO_EXTENSIONS.has(ext) ? ext : '.mp4';
}

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => {
    mkdir(TEMP_DIR, { recursive: true })
      .then(() => callback(null, TEMP_DIR))
      .catch((error: Error) => callback(error, TEMP_DIR));
  },
  filename: (_req, file, callback) => {
    callback(null, `${Date.now()}-${crypto.randomUUID()}${safeExtension(file.originalname)}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, callback) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const mimeOk =
      !file.mimetype ||
      file.mimetype === 'application/octet-stream' ||
      ALLOWED_VIDEO_MIME.test(file.mimetype);
    if (!ALLOWED_VIDEO_EXTENSIONS.has(ext) || !mimeOk) {
      callback(new MediaError('Format video tidak didukung. Gunakan MP4, MOV, WEBM, atau MKV.', 415));
      return;
    }
    callback(null, true);
  },
});

function handleUpload(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (error: unknown) => {
    if (!error) {
      next();
      return;
    }

    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: `Ukuran file melebihi batas ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
        });
        return;
      }
      res.status(400).json({ error: 'Upload file gagal. Gunakan satu file video.' });
      return;
    }

    if (error instanceof MediaError) {
      res.status(error.status).json({ error: error.message });
      return;
    }

    res.status(400).json({ error: 'Upload file gagal diproses.' });
  });
}

async function probeVideo(filePath: string): Promise<{ durationSeconds: number; width: number; height: number }> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height:format=duration',
        '-of',
        'json',
        filePath,
      ],
      { timeout: 15_000, maxBuffer: 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ width?: number; height?: number }>;
      format?: { duration?: string };
    };
    const stream = parsed.streams?.[0];
    const duration = Number.parseFloat(parsed.format?.duration ?? '0');
    return {
      durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : 0,
      width: Number(stream?.width) || 0,
      height: Number(stream?.height) || 0,
    };
  } catch {
    return { durationSeconds: 0, width: 0, height: 0 };
  }
}

function contentDisposition(filename: string): string {
  const asciiFallback = filename
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_');
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function parseEdits(raw: unknown, durationSeconds: number): VideoEditOptions {
  let payload: unknown = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new MediaError('Pengaturan edit tidak valid.', 400);
    }
  }

  const validation = validateEditRequestBody({
    url: 'https://local.mediavault.invalid/video',
    edits: payload,
  });
  if (!validation.ok) {
    throw new MediaError(validation.error, 400);
  }

  const edits = validation.data.edits;
  const effectiveEnd =
    durationSeconds > 0 ? Math.min(edits.endSeconds, durationSeconds) : edits.endSeconds;
  return {
    ...edits,
    startSeconds: durationSeconds > 0 ? Math.min(edits.startSeconds, durationSeconds - 0.1) : edits.startSeconds,
    endSeconds: effectiveEnd,
  };
}

interface OutputMeta {
  actualBitrateKbps: number;
  outputResolution: string;
  outputSizeBytes: number;
  sourceResolution: string;
}

async function streamResult(
  res: Response,
  outputPath: string,
  filename: string,
  contentType: string,
  meta: OutputMeta,
): Promise<void> {
  const info = await stat(outputPath);
  if (!info.isFile() || info.size === 0) {
    throw new MediaError('File hasil kompresi kosong. Coba lagi.', 502);
  }
  res.status(200);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', contentDisposition(filename));
  res.setHeader('Content-Length', info.size);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Output-Bitrate-Kbps', String(meta.actualBitrateKbps));
  res.setHeader('X-Output-Resolution', meta.outputResolution);
  res.setHeader('X-Output-Size-Bytes', String(meta.outputSizeBytes));
  res.setHeader('X-Source-Resolution', meta.sourceResolution);
  await pipeline(createReadStream(outputPath), res);
}

function resultContentType(edits: VideoEditOptions): { ext: string; type: string } {
  if (edits.outputFormat === 'mp3') return { ext: '.mp3', type: 'audio/mpeg' };
  return { ext: '.mp4', type: 'video/mp4' };
}

async function runLocalProcess(options: {
  inputPath: string;
  directory: string;
  originalName: string;
  edits: VideoEditOptions;
  signal: AbortSignal;
}): Promise<{
  outputPath: string;
  filename: string;
  contentType: string;
  outputMeta: OutputMeta;
}> {
  const { ext, type } = resultContentType(options.edits);
  const outputPath = path.join(options.directory, `local-result-${crypto.randomUUID()}${ext}`);
  const processed = await processEditedVideo({
    inputPath: options.inputPath,
    outputPath,
    edits: options.edits,
    signal: options.signal,
  });
  const base = path.basename(options.originalName, path.extname(options.originalName));
  const filename = sanitizeFilename(`${base} (mediavault)`, ext);
  return {
    outputPath,
    filename,
    contentType: type,
    outputMeta: {
      actualBitrateKbps: processed.actualBitrateKbps,
      outputResolution: processed.outputResolution,
      outputSizeBytes: processed.outputSizeBytes,
      sourceResolution: processed.sourceResolution,
    },
  };
}

// Satu kali upload + proses (kompres cepat dari panel upload lokal).
router.post('/process-video', handleUpload, async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'File video tidak ditemukan pada permintaan.' });
    return;
  }

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  let outputPath: string | undefined;
  try {
    const probe = await probeVideo(file.path);
    const edits = parseEdits(req.body?.edits, probe.durationSeconds);
    const result = await runLocalProcess({
      inputPath: file.path,
      directory: TEMP_DIR,
      originalName: file.originalname,
      edits,
      signal: controller.signal,
    });
    outputPath = result.outputPath;
    await streamResult(res, result.outputPath, result.filename, result.contentType, result.outputMeta);
  } catch (error) {
    if (controller.signal.aborted) return;
    const mediaError =
      error instanceof MediaError
        ? error
        : new MediaError('Gagal memproses video lokal. Coba lagi.', 500);
    console.error(`[local] ${mediaError.message}${mediaError.detail ? `\n${mediaError.detail}` : ''}`);
    if (!res.headersSent) {
      res.status(mediaError.status).json({ error: mediaError.message });
    } else if (!res.destroyed) {
      res.destroy();
    }
  } finally {
    await rm(file.path, { force: true }).catch(() => undefined);
    if (outputPath) await rm(outputPath, { force: true }).catch(() => undefined);
  }
});

// Upload sesi untuk editor lokal (file disimpan sementara agar bisa di-preview).
router.post('/upload', handleUpload, async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'File video tidak ditemukan pada permintaan.' });
    return;
  }

  try {
    const probe = await probeVideo(file.path);
    if (probe.durationSeconds <= 0) {
      await rm(file.path, { force: true }).catch(() => undefined);
      res.status(422).json({ error: 'Durasi video tidak terbaca. Pastikan file video valid.' });
      return;
    }

    const id = crypto.randomUUID();
    sessions.set(id, {
      id,
      filePath: file.path,
      originalName: file.originalname,
      durationSeconds: probe.durationSeconds,
      width: probe.width,
      height: probe.height,
      createdAt: Date.now(),
    });

    res.status(201).json({
      id,
      originalName: file.originalname,
      durationSeconds: Math.round(probe.durationSeconds * 10) / 10,
      width: probe.width,
      height: probe.height,
      previewUrl: `/api/local/${id}/preview`,
    });
  } catch (error) {
    await rm(file.path, { force: true }).catch(() => undefined);
    console.error('[local] Gagal membaca metadata video:', error);
    res.status(500).json({ error: 'Gagal membaca video. Coba file lain.' });
  }
});

function findSession(id: string): LocalSession {
  const session = sessions.get(id);
  if (!session) {
    throw new MediaError('Sesi video lokal tidak ditemukan atau sudah kedaluwarsa.', 404);
  }
  return session;
}

// Streaming preview dengan dukungan HTTP Range agar video bisa di-seek.
router.get('/:id/preview', async (req, res) => {
  let session: LocalSession;
  try {
    session = findSession(req.params.id);
    const info = await stat(session.filePath);
    const range = req.headers.range;

    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      if (match) {
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1;
        if (start >= info.size || start > end) {
          res.status(416).setHeader('Content-Range', `bytes */${info.size}`);
          res.end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${info.size}`);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Length', end - start + 1);
        res.setHeader('Content-Type', 'video/mp4');
        await pipeline(createReadStream(session.filePath, { start, end }), res);
        return;
      }
    }

    res.status(200);
    res.setHeader('Content-Length', info.size);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    await pipeline(createReadStream(session.filePath), res);
  } catch (error) {
    if (res.headersSent) {
      if (!res.destroyed) res.destroy();
      return;
    }
    const mediaError =
      error instanceof MediaError ? error : new MediaError('Gagal memuat pratinjau video.', 404);
    res.status(mediaError.status).json({ error: mediaError.message });
  }
});

// Proses video dari sesi editor, lalu hapus file input & output.
router.post('/:id/process', async (req, res) => {
  let session: LocalSession;
  try {
    session = findSession(req.params.id);
  } catch (error) {
    const mediaError = error instanceof MediaError ? error : new MediaError('Sesi tidak ditemukan.', 404);
    res.status(mediaError.status).json({ error: mediaError.message });
    return;
  }

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  let outputPath: string | undefined;
  try {
    const edits = parseEdits(req.body?.edits, session.durationSeconds);
    const result = await runLocalProcess({
      inputPath: session.filePath,
      directory: TEMP_DIR,
      originalName: session.originalName,
      edits,
      signal: controller.signal,
    });
    outputPath = result.outputPath;
    await streamResult(res, result.outputPath, result.filename, result.contentType, result.outputMeta);
  } catch (error) {
    if (controller.signal.aborted) return;
    const mediaError =
      error instanceof MediaError ? error : new MediaError('Gagal memproses video lokal. Coba lagi.', 500);
    console.error(`[local] ${mediaError.message}${mediaError.detail ? `\n${mediaError.detail}` : ''}`);
    if (!res.headersSent) {
      res.status(mediaError.status).json({ error: mediaError.message });
    } else if (!res.destroyed) {
      res.destroy();
    }
  } finally {
    sessions.delete(session.id);
    await rm(session.filePath, { force: true }).catch(() => undefined);
    if (outputPath) await rm(outputPath, { force: true }).catch(() => undefined);
  }
});

router.delete('/:id', async (req, res) => {
  const session = sessions.get(req.params.id);
  if (session) {
    sessions.delete(session.id);
    await rm(session.filePath, { force: true }).catch(() => undefined);
  }
  res.status(204).end();
});

// Bersihkan sesi & file yatim lebih dari 15 menit.
async function cleanupStaleFiles(): Promise<void> {
  const now = Date.now();
  for (const session of sessions.values()) {
    if (now - session.createdAt > SESSION_TTL_MS) {
      sessions.delete(session.id);
      await rm(session.filePath, { force: true }).catch(() => undefined);
    }
  }

  const entries = await readdir(TEMP_DIR, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isFile()) return;
      const filePath = path.join(TEMP_DIR, entry.name);
      const info = await stat(filePath).catch(() => null);
      if (info && now - info.mtimeMs > SESSION_TTL_MS) {
        await rm(filePath, { force: true }).catch(() => undefined);
      }
    }),
  );
}

const cleanupTimer = setInterval(() => {
  void cleanupStaleFiles();
}, CLEANUP_INTERVAL_MS);
cleanupTimer.unref();

export default router;
