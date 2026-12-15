import { getApiUrl } from './api';
import type { VideoEditOptions } from './types';

export const MAX_LOCAL_VIDEO_BYTES = 500 * 1024 * 1024;

export const LOCAL_VIDEO_ACCEPT = '.mp4,.mov,.webm,.mkv,.m4v,.avi,video/*';

export interface LocalSessionInfo {
  id: string;
  originalName: string;
  durationSeconds: number;
  width: number;
  height: number;
  previewUrl: string;
}

export interface LocalOutputMeta {
  actualBitrateKbps?: number;
  outputResolution?: string;
  outputSizeBytes?: number;
  sourceResolution?: string;
}

export interface LocalProcessResult {
  blob: Blob;
  filename: string;
  meta: LocalOutputMeta;
}

function parseMetaHeaders(getHeader: (name: string) => string | null): LocalOutputMeta {
  const bitrate = Number(getHeader('x-output-bitrate-kbps') || 0);
  const size = Number(getHeader('x-output-size-bytes') || 0);
  const resolution = getHeader('x-output-resolution') || undefined;
  const sourceResolution = getHeader('x-source-resolution') || undefined;
  const meta: LocalOutputMeta = {};
  if (Number.isFinite(bitrate) && bitrate > 0) meta.actualBitrateKbps = bitrate;
  if (resolution && resolution !== '-') meta.outputResolution = resolution;
  if (Number.isFinite(size) && size > 0) meta.outputSizeBytes = size;
  if (sourceResolution && sourceResolution !== '-') meta.sourceResolution = sourceResolution;
  return meta;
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

interface XhrOptions {
  url: string;
  method: 'GET' | 'POST' | 'DELETE';
  body?: Document | XMLHttpRequestBodyInit | null;
  signal?: AbortSignal;
  onUploadProgress?: (percent: number) => void;
}

interface XhrResult {
  status: number;
  contentType: string;
  disposition: string | null;
  buffer: ArrayBuffer;
  meta: LocalOutputMeta;
}

function xhrRequest(options: XhrOptions): Promise<XhrResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(options.method, options.url, true);
    xhr.responseType = 'arraybuffer';

    if (options.onUploadProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          options.onUploadProgress?.(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        }
      };
    }

    const onAbort = () => xhr.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      options.signal?.removeEventListener('abort', onAbort);
    };

    xhr.onload = () => {
      cleanup();
      const contentType = xhr.getResponseHeader('content-type') ?? '';
      resolve({
        status: xhr.status,
        contentType,
        disposition: xhr.getResponseHeader('content-disposition'),
        buffer: xhr.response instanceof ArrayBuffer ? xhr.response : new ArrayBuffer(0),
        meta: parseMetaHeaders((name) => xhr.getResponseHeader(name)),
      });
    };
    xhr.onerror = () => {
      cleanup();
      reject(new Error('Tidak dapat menghubungi server. Periksa koneksi lalu coba lagi.'));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('aborted', 'AbortError'));
    };

    xhr.send(options.body ?? null);
  });
}

function parseErrorBuffer(buffer: ArrayBuffer): string | null {
  if (buffer.byteLength === 0) return null;
  try {
    const text = new TextDecoder().decode(buffer);
    const payload = JSON.parse(text) as { error?: string };
    return payload.error || null;
  } catch {
    return null;
  }
}

function toBlob(result: XhrResult, fallbackType: string): Blob {
  const type = result.contentType.split(';')[0]?.trim() || fallbackType;
  return new Blob([result.buffer], { type });
}

export function validateLocalVideoFile(file: File): string | null {
  if (!file.type.startsWith('video/') && !/\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(file.name)) {
    return 'File bukan video yang didukung. Gunakan MP4, MOV, WEBM, atau MKV.';
  }
  if (file.size > MAX_LOCAL_VIDEO_BYTES) {
    return `Ukuran video melebihi batas ${Math.round(MAX_LOCAL_VIDEO_BYTES / (1024 * 1024))} MB.`;
  }
  return null;
}

export async function uploadLocalVideo(
  file: File,
  options: { signal?: AbortSignal; onUploadProgress?: (percent: number) => void } = {},
): Promise<LocalSessionInfo> {
  const form = new FormData();
  form.append('file', file);

  const result = await xhrRequest({
    url: getApiUrl('/api/local/upload'),
    method: 'POST',
    body: form,
    signal: options.signal,
    onUploadProgress: options.onUploadProgress,
  });

  if (result.status < 200 || result.status >= 300) {
    throw new Error(parseErrorBuffer(result.buffer) || `Upload gagal (HTTP ${result.status}).`);
  }

  const text = new TextDecoder().decode(result.buffer);
  return JSON.parse(text) as LocalSessionInfo;
}

export async function processLocalUpload(
  file: File,
  edits: VideoEditOptions,
  options: { signal?: AbortSignal; onUploadProgress?: (percent: number) => void } = {},
): Promise<LocalProcessResult> {
  const form = new FormData();
  form.append('file', file);
  form.append('edits', JSON.stringify(edits));

  const result = await xhrRequest({
    url: getApiUrl('/api/local/process-video'),
    method: 'POST',
    body: form,
    signal: options.signal,
    onUploadProgress: options.onUploadProgress,
  });

  if (result.status < 200 || result.status >= 300) {
    throw new Error(parseErrorBuffer(result.buffer) || `Proses video gagal (HTTP ${result.status}).`);
  }

  return {
    blob: toBlob(result, 'video/mp4'),
    filename: filenameFromDisposition(result.disposition) || 'mediavault-video.mp4',
    meta: result.meta,
  };
}

export async function processLocalSession(
  sessionId: string,
  edits: VideoEditOptions,
  signal?: AbortSignal,
): Promise<LocalProcessResult> {
  const response = await fetch(
    getApiUrl(`/api/local/${encodeURIComponent(sessionId)}/process`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ edits }),
      signal,
    },
  );

  if (!response.ok) {
    let message = `Proses video gagal (HTTP ${response.status}).`;
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) message = payload.error;
    } catch {
      // Gunakan pesan default.
    }
    throw new Error(message);
  }

  const blob = await response.blob();
  return {
    blob,
    filename:
      filenameFromDisposition(response.headers.get('content-disposition')) || 'mediavault-video.mp4',
    meta: parseMetaHeaders((name) => response.headers.get(name)),
  };
}

export function localPreviewUrl(session: LocalSessionInfo): string {
  return getApiUrl(session.previewUrl);
}

export function deleteLocalSession(sessionId: string): void {
  void fetch(getApiUrl(`/api/local/${encodeURIComponent(sessionId)}`), {
    method: 'DELETE',
    keepalive: true,
  }).catch(() => undefined);
}
