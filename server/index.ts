import 'dotenv/config';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import express, { type NextFunction, type Request, type Response } from 'express';
import downloadRouter from './routes/download.js';
import downloadEditedRouter from './routes/downloadEdited.js';
import downloadImageRouter from './routes/downloadImage.js';
import downloadZipRouter from './routes/downloadZip.js';
import frameRouter from './routes/frame.js';
import inspectRouter from './routes/inspect.js';
import localRouter from './routes/local.js';
import playlistRouter from './routes/playlist.js';
import previewRouter from './routes/preview.js';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3001;
const HOST = process.env.HOST || '0.0.0.0';
const DEFAULT_CORS_ORIGINS = [
  'https://down.hammp3.web.id',
  'https://hamdaniyiy-0.github.io',
  'http://localhost:5173',
];
const ALLOWED_CORS_ORIGINS = (process.env.CORS_ORIGIN || DEFAULT_CORS_ORIGINS.join(','))
  .split(',')
  .map((origin) => origin.trim().replace(/\/+$/, ''))
  .filter(Boolean);

async function checkBinary(
  command: string,
  args: string[],
  hint: string,
): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout: 10_000,
      windowsHide: true,
      encoding: 'utf8',
    });
    const firstLine = stdout.trim().split(/\r?\n/)[0] || 'tersedia';
    console.log(`[cek] ${command} OK: ${firstLine}`);
    return true;
  } catch (error) {
    const detail = error instanceof Error ? error.message.split(/\r?\n/)[0] : String(error);
    console.warn(`[cek] PERINGATAN: ${command} tidak dapat dijalankan di server.`);
    console.warn(`[cek] Penyebab: ${detail}`);
    console.warn(`[cek] ${hint}`);
    return false;
  }
}

async function checkMediaBinaries(): Promise<void> {
  const [hasYtdlp, hasFfmpeg] = await Promise.all([
    checkBinary('yt-dlp', ['--version'], 'Pasang yt-dlp dan pastikan ada di PATH.'),
    checkBinary('ffmpeg', ['-version'], 'Pasang ffmpeg dan pastikan ada di PATH (dibutuhkan untuk MP3/merge video).'),
  ]);

  if (!hasYtdlp) {
    console.error('[cek] Pemeriksaan metadata dan unduhan TIDAK akan berfungsi tanpa yt-dlp.');
  }
  if (hasYtdlp && !hasFfmpeg) {
    console.warn('[cek] Metadata masih bisa diambil, tetapi unduhan MP3/merge video akan gagal.');
  }
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

const corsMiddleware = (req: Request, res: Response, next: NextFunction) => {
  const requestOrigin = typeof req.headers.origin === 'string'
    ? req.headers.origin.trim().replace(/\/+$/, '')
    : '';

  if (ALLOWED_CORS_ORIGINS.includes('*')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (requestOrigin && ALLOWED_CORS_ORIGINS.includes(requestOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', requestOrigin);
    res.setHeader('Vary', 'Origin');
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range, Accept, Authorization');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Disposition, Content-Length, Content-Range, Accept-Ranges, X-Output-Bitrate-Kbps, X-Output-Resolution, X-Output-Size-Bytes, X-Source-Resolution',
  );
  res.setHeader('Access-Control-Max-Age', '86400');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
};

app.use(corsMiddleware);
app.options('*', corsMiddleware);
app.use(express.json({ limit: '16kb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/inspect', inspectRouter);
app.use('/api/playlist', playlistRouter);
app.use('/api/preview', previewRouter);
app.use('/api/download', downloadRouter);
app.use('/api/download-edited', downloadEditedRouter);
app.use('/api/download-image', downloadImageRouter);
app.use('/api/download-zip', downloadZipRouter);
app.use('/api/frame', frameRouter);
app.use('/api/local', localRouter);

const distDirectory = path.resolve(__dirname, '../dist');
if (fs.existsSync(distDirectory)) {
  app.use(express.static(distDirectory));
  app.get('*', (req, res, next) => {
    if (
      req.path === '/api' ||
      req.path.startsWith('/api/') ||
      req.path.startsWith('/assets/') ||
      /\.[a-zA-Z0-9]{1,8}$/.test(req.path)
    ) {
      next();
      return;
    }
    res.sendFile(path.join(distDirectory, 'index.html'));
  });
}

app.use((_req, res) => {
  res.status(404).json({ error: 'Endpoint tidak ditemukan.' });
});

app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof SyntaxError && 'body' in error) {
    res.status(400).json({ error: 'Format permintaan tidak valid.' });
    return;
  }

  const detail = error instanceof Error ? error.message : String(error);
  console.error(`Server error pada ${req.method} ${req.path}:`, error);
  res.status(500).json({
    error: 'Terjadi kendala di server. Coba lagi beberapa saat lagi.',
    detail,
  });
});

process.on('unhandledRejection', (reason) => {
  console.error('[server] Unhandled promise rejection:', reason);
});

process.on('uncaughtException', (error) => {
  console.error('[server] Uncaught exception:', error);
});

app.listen(PORT, HOST, () => {
  console.log(`MediaVault Studio API berjalan di http://${HOST}:${PORT}`);
  void checkMediaBinaries();
});
