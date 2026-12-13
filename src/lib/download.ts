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

export function triggerDirectDownload(url: string, filename?: string): void {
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
  anchor.click();
  anchor.remove();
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

  const isMp3 = request.edits.outputFormat === 'mp3';
  const ext = isMp3 ? '.mp3' : '.mp4';
  const fallbackTitle = request.sourceUrl.split('/').filter(Boolean).pop() || 'mediavault-edited';
  const filename = serverFilename || sanitizeFilename(`${fallbackTitle} (edited)`, ext);

  return {
    jobId,
    downloadUrl: buildEditedJobFileUrl(jobId),
    filename,
  };
}
