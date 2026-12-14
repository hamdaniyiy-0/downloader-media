import { BACKEND_UNREACHABLE_MESSAGE, getApiUrl } from './api';
import type { PlaylistResult } from './types';

export async function fetchPlaylist(sourceUrl: string, signal?: AbortSignal): Promise<PlaylistResult> {
  let response: Response;
  try {
    response = await fetch(getApiUrl('/api/playlist'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: sourceUrl }),
      signal,
    });
  } catch {
    throw new Error(BACKEND_UNREACHABLE_MESSAGE);
  }

  let payload: (PlaylistResult & { error?: string }) | { error?: string } | null = null;
  try {
    payload = (await response.json()) as (PlaylistResult & { error?: string }) | { error?: string };
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const message =
      payload && 'error' in payload && payload.error
        ? payload.error
        : `Server mengembalikan HTTP ${response.status} saat mengambil playlist.`;
    throw new Error(message);
  }

  if (!payload || !('items' in payload) || !Array.isArray(payload.items)) {
    throw new Error('Daftar playlist tidak valid dari server.');
  }

  return payload;
}
