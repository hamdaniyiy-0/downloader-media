export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '')
  .trim()
  .replace(/\/+$/, '');

export const BACKEND_UNREACHABLE_MESSAGE = `Server backend/tunnel tidak dapat dijangkau (target: ${API_BASE_URL || 'origin lokal'}, status: offline/terputus). Pastikan Express dan Cloudflare Tunnel aktif.`;

export function isBackendUnreachableMessage(message: string | null | undefined): boolean {
  if (!message) return false;
  return message.includes('Server backend/tunnel tidak dapat dijangkau');
}

export interface ApiHealthStatus {
  ok: boolean;
  targetUrl: string;
  httpStatus?: number;
  statusText: string;
}

export async function checkApiHealth(): Promise<ApiHealthStatus> {
  const targetUrl = getApiUrl('/api/health');
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 6000);

  try {
    const response = await fetch(targetUrl, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) {
      return {
        ok: false,
        targetUrl: API_BASE_URL || window.location.origin,
        httpStatus: response.status,
        statusText: `HTTP ${response.status} (server merespons error)`,
      };
    }
    return {
      ok: true,
      targetUrl: API_BASE_URL || window.location.origin,
      httpStatus: response.status,
      statusText: 'Terhubung (OK)',
    };
  } catch (error) {
    const isTimeout = error instanceof DOMException && error.name === 'AbortError';
    return {
      ok: false,
      targetUrl: API_BASE_URL || window.location.origin,
      statusText: isTimeout ? 'Timeout (> 6 detik)' : 'Offline / tidak dapat dijangkau',
    };
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Builds a full API URL using `API_BASE_URL` (for API endpoints only, never for static assets).
 */
export function getApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}
