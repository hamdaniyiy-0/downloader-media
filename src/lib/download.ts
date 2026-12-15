import { BACKEND_UNREACHABLE_MESSAGE, getApiUrl } from './api';
import { sanitizeFilename } from './format';
import type { EditProgressStage, VideoEditOptions } from './types';

export interface DownloadRequest {
  sourceUrl: string;
  mode: 'hd' | 'mp3';
  formatId?: string;
}

export interface EditedDownloadRequest {
  sourceUrl: string;
  formatId?: string;
  edits: VideoEditOptions;
  signal?: AbortSignal;
  onProgress?: (stage: EditProgressStage, progress: number) => void;
}

export interface EditedDownloadReady {
  jobId: string;
  downloadUrl: string;
  filename: string;
}

export function buildDirectDownloadUrl(request: DownloadRequest): string {
  const params = new URLSearchParams({
    url: request.sourceUrl,
    mode: request.mode,
  });
  if (request.mode === 'hd' && request.formatId) {
    params.set('formatId', request.formatId);
  }
  return getApiUrl(`/api/download?${params.toString()}`);
}

export function buildEditedJobFileUrl(jobId: string): string {
  return getApiUrl(`/api/download-edited/jobs/${encodeURIComponent(jobId)}/file`);
}

export function buildImagePreviewUrl(imageUrl: string): string {
  const params = new URLSearchParams({ url: imageUrl, inline: '1' });
  return getApiUrl(`/api/download-image?${params.toString()}`);
}

export function buildImageDownloadUrl(imageUrl: string, name: string): string {
  const params = new URLSearchParams({ url: imageUrl, name });
  return getApiUrl(`/api/download-image?${params.toString()}`);
}

export function buildZipDownloadUrl(sourceUrl: string): string {
  return getApiUrl(`/api/download-zip?url=${encodeURIComponent(sourceUrl)}`);
}

export interface FrameDownloadRequest {
  sourceUrl: string;
  formatId?: string;
  edits: VideoEditOptions;
  seconds: number;
  signal?: AbortSignal;
}

function filenameFromDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1].trim());
    } catch {
      return utf8[1].trim();
    }
  }
  const ascii = /filename="([^"]+)"/i.exec(header);
  return ascii?.[1];
}

export async function requestFrameDownload(
  request: FrameDownloadRequest,
): Promise<{ blob: Blob; filename: string }> {
  let response: Response;
  try {
    response = await fetch(getApiUrl('/api/frame'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: request.signal,
      body: JSON.stringify({
        url: request.sourceUrl,
        formatId: request.formatId,
        edits: request.edits,
        seconds: request.seconds,
      }),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new DownloadError('Pengambilan frame dibatalkan.', 499);
    }
    throw new DownloadError(BACKEND_UNREACHABLE_MESSAGE);
  }

  if (!response.ok) {
    let message = 'Gagal mengambil frame video.';
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) message = payload.error;
    } catch {
      // Gunakan pesan default.
    }
    throw new DownloadError(message, response.status);
  }

  const blob = await response.blob();
  const filename =
    filenameFromDisposition(response.headers.get('content-disposition')) || 'mediavault-frame.png';
  return { blob, filename };
}

export function triggerDirectDownload(url: string, filename?: string): boolean {
  const anchor = document.createElement('a');
  anchor.href = url;
  if (filename) {
    anchor.download = filename;
  } else {
    anchor.setAttribute('download', '');
  }
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
    return true;
  } catch {
    return false;
  } finally {
    anchor.remove();
  }
}

export class DownloadError extends Error {
  status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.name = 'DownloadError';
    this.status = status;
  }
}

export async function requestEditedDownload(
  request: EditedDownloadRequest,
): Promise<EditedDownloadReady> {
  if (request.signal?.aborted) {
    throw new DownloadError('Proses edit video dibatalkan.', 499);
  }

  request.onProgress?.('preparing', 0);

  let createResponse: Response;
  try {
    createResponse = await fetch(getApiUrl('/api/download-edited/jobs'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      signal: request.signal,
      body: JSON.stringify({
        url: request.sourceUrl,
        formatId: request.formatId,
        edits: request.edits,
      }),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new DownloadError('Proses edit video dibatalkan.', 499);
    }
    throw new DownloadError(BACKEND_UNREACHABLE_MESSAGE);
  }

  if (!createResponse.ok) {
    let message = 'Proses edit video gagal. Coba lagi.';
    try {
      const payload = (await createResponse.json()) as { error?: string };
      if (payload.error) message = payload.error;
    } catch {
      // Gunakan pesan default.
    }
    throw new DownloadError(message, createResponse.status);
  }

  const { jobId } = (await createResponse.json()) as { jobId: string };
  if (!jobId) {
    throw new DownloadError('ID pemrosesan tidak valid dari server.');
  }

  const cancelJobOnServer = () => {
    void fetch(getApiUrl(`/api/download-edited/jobs/${encodeURIComponent(jobId)}`), {
      method: 'DELETE',
      keepalive: true,
    }).catch(() => undefined);
  };

  let serverFilename: string | undefined;

  await new Promise<void>((resolve, reject) => {
    const source = new EventSource(
      getApiUrl(`/api/download-edited/jobs/${encodeURIComponent(jobId)}/events`),
    );
    let settled = false;

    const cleanup = () => {
      source.close();
      request.signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      cancelJobOnServer();
      reject(new DownloadError('Proses edit video dibatalkan.', 499));
    };

    if (request.signal?.aborted) {
      onAbort();
      return;
    }
    request.signal?.addEventListener('abort', onAbort, { once: true });

    source.addEventListener('progress', (event) => {
      if (settled) return;
      try {
        const data = JSON.parse((event as MessageEvent).data) as {
          stage: 'preparing' | 'processing' | 'ready' | 'failed' | 'cancelled';
          progress: number;
          filename?: string;
          error?: string;
        };

        if (data.stage === 'preparing') {
          request.onProgress?.('preparing', 0);
        } else if (data.stage === 'processing') {
          request.onProgress?.('processing', data.progress ?? 0);
        } else if (data.stage === 'ready') {
          serverFilename = data.filename;
          settled = true;
          cleanup();
          resolve();
        } else if (data.stage === 'cancelled') {
          settled = true;
          cleanup();
          reject(new DownloadError(data.error || 'Proses edit video dibatalkan.', 499));
        } else if (data.stage === 'failed') {
          settled = true;
          cleanup();
          reject(new DownloadError(data.error || 'Proses edit video gagal. Coba lagi.'));
        }
      } catch {
        // Abaikan event yang tidak valid.
      }
    });

    source.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DownloadError('Koneksi pemantauan progres terputus. Coba lagi.'));
    };
  });

  if (request.signal?.aborted) {
    cancelJobOnServer();
    throw new DownloadError('Proses edit video dibatalkan.', 499);
  }

  request.onProgress?.('downloading', 100);

  const extension =
    request.edits.outputFormat === 'mp3'
      ? '.mp3'
      : request.edits.outputFormat === 'gif'
        ? '.gif'
        : request.edits.outputFormat === 'webp'
          ? '.webp'
          : '.mp4';
  const fallbackTitle = request.sourceUrl.split('/').filter(Boolean).pop() || 'mediavault-edited';
  const filename = serverFilename || sanitizeFilename(`${fallbackTitle} (edited)`, extension);

  return {
    jobId,
    downloadUrl: buildEditedJobFileUrl(jobId),
    filename,
  };
}

export interface EditedOutputMeta {
  actualBitrateKbps?: number;
  outputResolution?: string;
  outputSizeBytes?: number;
  sourceResolution?: string;
}

function parseOutputMetaHeaders(headers: Headers): EditedOutputMeta {
  const bitrate = Number(headers.get('x-output-bitrate-kbps') || 0);
  const size = Number(headers.get('x-output-size-bytes') || 0);
  const resolution = headers.get('x-output-resolution') || undefined;
  const sourceResolution = headers.get('x-source-resolution') || undefined;
  const meta: EditedOutputMeta = {};
  if (Number.isFinite(bitrate) && bitrate > 0) meta.actualBitrateKbps = bitrate;
  if (resolution && resolution !== '-') meta.outputResolution = resolution;
  if (Number.isFinite(size) && size > 0) meta.outputSizeBytes = size;
  if (sourceResolution && sourceResolution !== '-') meta.sourceResolution = sourceResolution;
  return meta;
}

export async function fetchEditedFileBlob(options: {
  url: string;
  filename?: string;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}): Promise<{ blob: Blob; filename: string; meta: EditedOutputMeta }> {
  let response: Response;
  try {
    response = await fetch(options.url, { signal: options.signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new DownloadError('Pengambilan hasil edit dibatalkan.', 499);
    }
    throw new DownloadError(BACKEND_UNREACHABLE_MESSAGE);
  }

  if (!response.ok) {
    let message = 'Gagal mengambil hasil edit dari server.';
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) message = payload.error;
    } catch {
      // Gunakan pesan default.
    }
    throw new DownloadError(message, response.status);
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    throw new DownloadError('Server mengembalikan respons yang tidak valid.');
  }

  const totalBytes = Number(response.headers.get('content-length') || 0);
  const filename =
    options.filename ||
    filenameFromDisposition(response.headers.get('content-disposition')) ||
    'mediavault.mp4';
  const meta = parseOutputMetaHeaders(response.headers);

  if (!response.body) {
    const blob = await response.blob();
    options.onProgress?.(100);
    return { blob, filename, meta };
  }

  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let received = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      if (totalBytes > 0) {
        options.onProgress?.(Math.min(99, Math.round((received / totalBytes) * 100)));
      }
    }
  }

  options.onProgress?.(100);
  return { blob: new Blob(chunks, { type: contentType || 'video/mp4' }), filename, meta };
}

export async function requestMusicMp3Download(request: {
  sourceUrl: string;
  title: string;
  signal?: AbortSignal;
}): Promise<{ downloadUrl: string; filename: string; fileSizeBytes: number }> {
  if (request.signal?.aborted) {
    throw new DownloadError('Unduhan MP3 dibatalkan.', 499);
  }

  let response: Response;
  try {
    response = await fetch(buildDirectDownloadUrl({ sourceUrl: request.sourceUrl, mode: 'mp3' }), {
      signal: request.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new DownloadError('Unduhan MP3 dibatalkan.', 499);
    }
    throw new DownloadError(BACKEND_UNREACHABLE_MESSAGE);
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok || contentType.includes('application/json')) {
    let message = `Gagal menyiapkan audio MP3 (HTTP ${response.status}).`;
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload?.error) message = payload.error;
    } catch {
      // Gunakan pesan default.
    }
    throw new DownloadError(message, response.status || 502);
  }

  const blob = await response.blob();
  if (blob.size === 0) {
    throw new DownloadError('File audio MP3 kosong. Coba lagi.', 502);
  }

  const filename =
    filenameFromDisposition(response.headers.get('content-disposition')) ||
    sanitizeFilename(request.title, '.mp3');

  return {
    downloadUrl: URL.createObjectURL(blob),
    filename,
    fileSizeBytes: blob.size,
  };
}
