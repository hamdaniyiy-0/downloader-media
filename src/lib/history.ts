import { newId } from './format';
import type { DownloadHistoryItem, WorkspacePreferences } from './types';

const HISTORY_KEY = 'mv_history';
const PREFS_KEY = 'mv_prefs';
const MAX_HISTORY = 100;

const DEFAULT_PREFS: WorkspacePreferences = {
  autoDownloadHd: true,
  autoPasteOnFocus: false,
};

const HISTORY_EVENT = 'mv:history-changed';
const PREFS_EVENT = 'mv:prefs-changed';

function isHistoryItem(value: unknown): value is DownloadHistoryItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  const platform = item.platform;
  return (
    typeof item.id === 'string' &&
    typeof item.sourceUrl === 'string' &&
    (platform === 'youtube' ||
      platform === 'youtube-music' ||
      platform === 'tiktok' ||
      platform === 'instagram' ||
      platform === 'spotify') &&
    typeof item.title === 'string' &&
    typeof item.author === 'string' &&
    typeof item.thumbnailUrl === 'string' &&
    typeof item.formatLabel === 'string' &&
    typeof item.fileSizeLabel === 'string' &&
    typeof item.downloadedAt === 'string'
  );
}

function emit(name: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(name));
  }
}

export function getHistory(): DownloadHistoryItem[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isHistoryItem).slice(0, MAX_HISTORY);
  } catch {
    return [];
  }
}

export function addHistory(item: DownloadHistoryItem): DownloadHistoryItem[] {
  const next = [item, ...getHistory().filter((entry) => entry.id !== item.id)].slice(0, MAX_HISTORY);
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // Penyimpanan penuh atau diblokir browser: riwayat tetap reaktif di sesi ini tidak dijamin.
  }
  emit(HISTORY_EVENT);
  return next;
}

export function removeHistory(id: string): DownloadHistoryItem[] {
  const next = getHistory().filter((entry) => entry.id !== id);
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // Abaikan kegagalan penyimpanan.
  }
  emit(HISTORY_EVENT);
  return next;
}

export function clearHistory(): void {
  try {
    window.localStorage.removeItem(HISTORY_KEY);
  } catch {
    // Abaikan kegagalan penyimpanan.
  }
  emit(HISTORY_EVENT);
}

export function getPrefs(): WorkspacePreferences {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<WorkspacePreferences>;
    return {
      autoDownloadHd:
        typeof parsed.autoDownloadHd === 'boolean' ? parsed.autoDownloadHd : DEFAULT_PREFS.autoDownloadHd,
      autoPasteOnFocus:
        typeof parsed.autoPasteOnFocus === 'boolean'
          ? parsed.autoPasteOnFocus
          : DEFAULT_PREFS.autoPasteOnFocus,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function setPrefs(patch: Partial<WorkspacePreferences>): WorkspacePreferences {
  const next = { ...getPrefs(), ...patch };
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // Preferensi tetap berlaku selama sesi melalui state pemanggil.
  }
  emit(PREFS_EVENT);
  return next;
}

export function createHistoryItem(
  base: Omit<DownloadHistoryItem, 'id' | 'downloadedAt'>,
): DownloadHistoryItem {
  return {
    ...base,
    id: newId(),
    downloadedAt: new Date().toISOString(),
  };
}

export { HISTORY_EVENT, PREFS_EVENT };
