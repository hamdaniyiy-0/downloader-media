import { useEffect, useRef, useState } from 'react';
import { BatchQueue } from './components/BatchQueue';
import { HistoryTable } from './components/HistoryTable';
import { LocalUploadPanel } from './components/LocalUploadPanel';
import { MusicResultCard } from './components/MusicResultCard';
import { PlaylistPicker } from './components/PlaylistPicker';
import { ResultCard } from './components/ResultCard';
import { TopBar, type ThemeMode } from './components/TopBar';
import { UrlInput } from './components/UrlInput';
import { BACKEND_UNREACHABLE_MESSAGE, getApiUrl, isBackendUnreachableMessage } from './lib/api';
import {
  buildDirectDownloadUrl,
  DownloadError,
  fetchEditedFileBlob,
  requestEditedDownload,
  requestMusicMp3Download,
  triggerDirectDownload,
} from './lib/download';
import { compressionSummary } from './lib/compress';
import { formatBytes, sanitizeFilename } from './lib/format';
import { extractUrlsFromText, isCollectionUrl } from './lib/url';
import { fetchPlaylist } from './lib/playlist';
import {
  addHistory,
  clearHistory,
  createHistoryItem,
  getHistory,
  getPrefs,
  HISTORY_EVENT,
  setPrefs,
} from './lib/history';
import type {
  DownloadUiState,
  MediaInspectResult,
  Platform,
  PlaylistResult,
  QueueItem,
  VideoEditOptions,
  VideoFormat,
  WorkspacePreferences,
} from './lib/types';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function createQueueId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

interface DownloadSource {
  sourceUrl: string;
  platform: Platform;
  title: string;
  author: string;
  thumbnailUrl: string;
}

interface LastAttempt {
  source: DownloadSource;
  mode: 'hd' | 'mp3' | 'edited';
  formatId?: string;
  formatLabel: string;
  edits?: VideoEditOptions;
  originalSizeBytes?: number;
}

interface InspectError {
  message: string;
  detail?: string;
}

function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem('mv_theme');
    if (saved === 'dark' || saved === 'light') return saved;
    if (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
    ) {
      return 'dark';
    }
  } catch {
    // Abaikan kegagalan akses localStorage.
  }
  return 'light';
}

export default function App() {
  const [url, setUrl] = useState('');
  const [prefs, setPrefsState] = useState<WorkspacePreferences>(() => getPrefs());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<InspectError | null>(null);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [result, setResult] = useState<MediaInspectResult | null>(null);
  const [selectedFormatId, setSelectedFormatId] = useState<string | null>(null);
  const [downloadState, setDownloadState] = useState<DownloadUiState>({ status: 'idle' });
  const [editorOpen, setEditorOpen] = useState(false);
  const [historyCount, setHistoryCount] = useState(0);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [playlist, setPlaylist] = useState<PlaylistResult | null>(null);
  const [inputMode, setInputMode] = useState<'link' | 'upload'>('link');
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const downloadInFlight = useRef(false);
  const editorOpenRef = useRef(false);
  const editAbortControllerRef = useRef<AbortController | null>(null);
  const musicObjectUrlRef = useRef<string | null>(null);
  const editedObjectUrlRef = useRef<string | null>(null);
  const lastAttempt = useRef<LastAttempt | null>(null);
  const shareHandled = useRef(false);

  useEffect(() => {
    return () => {
      if (musicObjectUrlRef.current) {
        URL.revokeObjectURL(musicObjectUrlRef.current);
      }
      if (editedObjectUrlRef.current) {
        URL.revokeObjectURL(editedObjectUrlRef.current);
      }
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem('mv_theme', theme);
    } catch {
      // Abaikan kegagalan penyimpanan.
    }
  }, [theme]);

  const handleToggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  useEffect(() => {
    editorOpenRef.current = editorOpen;
  }, [editorOpen]);

  useEffect(() => {
    const syncHistoryCount = () => setHistoryCount(getHistory().length);
    syncHistoryCount();
    window.addEventListener(HISTORY_EVENT, syncHistoryCount);
    window.addEventListener('storage', syncHistoryCount);
    return () => {
      window.removeEventListener(HISTORY_EVENT, syncHistoryCount);
      window.removeEventListener('storage', syncHistoryCount);
    };
  }, []);

  useEffect(() => {
    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setInstallPrompt(null);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  useEffect(() => {
    if (shareHandled.current) return;
    const params = new URLSearchParams(window.location.search);
    const shared = params.get('url') || params.get('text') || params.get('title');
    if (!shared) return;

    const sharedUrls = extractUrlsFromText(shared);
    if (sharedUrls.length === 0) return;

    shareHandled.current = true;
    window.history.replaceState({}, '', `${window.location.pathname}${window.location.hash}`);
    setUrl(sharedUrls.join('\n'));
    void runInspection(sharedUrls);
  }, []);

  const handleInstallApp = async () => {
    if (!installPrompt) return;
    try {
      await installPrompt.prompt();
      await installPrompt.userChoice;
    } catch {
      // Abaikan kegagalan prompt; tombol akan muncul lagi bila browser mendukung.
    } finally {
      setInstallPrompt(null);
    }
  };

  const selectedFormat: VideoFormat | null = result
    ? (result.availableFormats.find(
        (format): format is VideoFormat =>
          format.type === 'video' && format.formatId === selectedFormatId,
      ) ??
        (result.recommendedFormat.type === 'video'
          ? result.recommendedFormat
          : result.availableFormats.find(
              (format): format is VideoFormat => format.type === 'video',
            )) ??
        null)
    : null;

  const isMusicResult =
    Boolean(result) &&
    (result?.mediaType === 'audio' ||
      result?.platform === 'spotify' ||
      result?.platform === 'youtube-music');

  function startDownload(
    source: DownloadSource,
    mode: 'hd' | 'mp3',
    formatId: string | undefined,
    formatLabel: string,
    approxSizeBytes = 0,
  ) {
    if (downloadInFlight.current) return;

    lastAttempt.current = { source, mode, formatId, formatLabel };
    const downloadUrl = buildDirectDownloadUrl({ sourceUrl: source.sourceUrl, mode, formatId });
    const filename = sanitizeFilename(source.title, mode === 'mp3' ? '.mp3' : '.mp4');

    const triggered = triggerDirectDownload(downloadUrl, filename);
    addHistory(
      createHistoryItem({
        sourceUrl: source.sourceUrl,
        platform: source.platform,
        title: source.title,
        author: source.author,
        thumbnailUrl: source.thumbnailUrl,
        formatLabel,
        fileSizeLabel: formatBytes(approxSizeBytes),
      }),
    );
    setDownloadState({
      status: 'done',
      mode,
      downloadUrl,
      filename,
      manualSaveRequired: !triggered,
    });
  }

  async function startMusicMp3Download(
    source: DownloadSource,
    formatLabel: string,
    approxSizeBytes = 0,
    throwOnError = false,
  ) {
    if (downloadInFlight.current) return;

    downloadInFlight.current = true;
    lastAttempt.current = { source, mode: 'mp3', formatLabel };
    setDownloadState({ status: 'downloading', mode: 'mp3', stage: 'preparing' });

    try {
      const ready = await requestMusicMp3Download({
        sourceUrl: source.sourceUrl,
        title: source.title,
      });

      if (musicObjectUrlRef.current) {
        URL.revokeObjectURL(musicObjectUrlRef.current);
      }
      musicObjectUrlRef.current = ready.downloadUrl;

      const triggered = triggerDirectDownload(ready.downloadUrl, ready.filename);
      addHistory(
        createHistoryItem({
          sourceUrl: source.sourceUrl,
          platform: source.platform,
          title: source.title,
          author: source.author,
          thumbnailUrl: source.thumbnailUrl,
          formatLabel,
          fileSizeLabel: formatBytes(ready.fileSizeBytes || approxSizeBytes),
        }),
      );
      setDownloadState({
        status: 'done',
        mode: 'mp3',
        downloadUrl: ready.downloadUrl,
        filename: ready.filename,
        manualSaveRequired: !triggered,
      });
    } catch (downloadError) {
      const message =
        downloadError instanceof DownloadError
          ? downloadError.message
          : 'Unduhan MP3 gagal diproses. Coba lagi beberapa saat lagi.';
      setDownloadState({
        status: 'failed',
        mode: 'mp3',
        error: message,
      });
      if (throwOnError) {
        throw downloadError;
      }
    } finally {
      downloadInFlight.current = false;
    }
  }

  async function startEditedDownload(
    source: DownloadSource,
    formatId: string | undefined,
    formatLabel: string,
    edits: VideoEditOptions,
    originalSizeBytes?: number,
  ) {
    if (downloadInFlight.current) return;

    const controller = new AbortController();
    editAbortControllerRef.current = controller;
    downloadInFlight.current = true;
    lastAttempt.current = {
      source,
      mode: 'edited',
      formatId,
      formatLabel,
      edits,
      originalSizeBytes,
    };
    setDownloadState({ status: 'downloading', mode: 'edited', stage: 'preparing', progress: 0 });

    try {
      const ready = await requestEditedDownload({
        sourceUrl: source.sourceUrl,
        formatId,
        edits,
        signal: controller.signal,
        onProgress: (stage, progress) => {
          setDownloadState((prev) =>
            prev.status === 'downloading' && prev.mode === 'edited'
              ? { ...prev, stage, progress }
              : prev,
          );
        },
      });
      const fetched = await fetchEditedFileBlob({
        url: ready.downloadUrl,
        filename: ready.filename,
        signal: controller.signal,
        onProgress: (percent) => {
          setDownloadState((prev) =>
            prev.status === 'downloading' && prev.mode === 'edited'
              ? { ...prev, stage: 'downloading', progress: percent }
              : prev,
          );
        },
      });

      const mimeType = fetched.blob.type || 'video/mp4';
      const resultFile = new File([fetched.blob], ready.filename, { type: mimeType });

      if (editedObjectUrlRef.current) {
        URL.revokeObjectURL(editedObjectUrlRef.current);
      }
      const objectUrl = URL.createObjectURL(fetched.blob);
      editedObjectUrlRef.current = objectUrl;

      const editedLabel =
        edits.outputFormat === 'mp3'
          ? '320kbps MP3 (Edited)'
          : edits.outputFormat === 'gif'
            ? 'GIF Animasi (Edited)'
            : edits.outputFormat === 'webp'
              ? 'Sticker WebP (Edited)'
              : edits.outputFormat === 'original'
                ? `${formatLabel} (Edited)`
                : `${edits.outputFormat} MP4 (Edited)`;
      const compressTag = compressionSummary(edits.targetSizeMb, edits.waHdOptimize);
      addHistory(
        createHistoryItem({
          sourceUrl: source.sourceUrl,
          platform: source.platform,
          title: source.title,
          author: source.author,
          thumbnailUrl: source.thumbnailUrl,
          formatLabel: compressTag ? `${editedLabel} · ${compressTag}` : editedLabel,
          fileSizeLabel: formatBytes(fetched.blob.size),
        }),
      );
      setDownloadState({
        status: 'done',
        mode: 'edited',
        downloadUrl: objectUrl,
        filename: ready.filename,
        manualSaveRequired: true,
        shareFile: resultFile,
        fileSizeBytes: fetched.blob.size,
        outputBitrateKbps: fetched.meta.actualBitrateKbps,
        outputResolution: fetched.meta.outputResolution,
        sourceResolution: fetched.meta.sourceResolution,
        originalSizeBytes,
      });
    } catch (downloadError) {
      if (downloadError instanceof DownloadError && downloadError.status === 499) {
        setDownloadState({ status: 'idle' });
      } else {
        setDownloadState({
          status: 'failed',
          mode: 'edited',
          error:
            downloadError instanceof DownloadError
              ? downloadError.message
              : 'Proses edit video gagal. Coba lagi beberapa saat lagi.',
        });
      }
    } finally {
      if (editAbortControllerRef.current === controller) {
        editAbortControllerRef.current = null;
      }
      downloadInFlight.current = false;
    }
  }

  const updateQueueItem = (id: string, patch: Partial<QueueItem>) => {
    setQueue((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  async function inspectSingleUrl(targetUrl: string): Promise<MediaInspectResult> {
    let response: Response;
    try {
      response = await fetch(getApiUrl('/api/inspect'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: targetUrl }),
      });
    } catch {
      throw new Error(BACKEND_UNREACHABLE_MESSAGE);
    }

    let payload:
      | (MediaInspectResult & { error?: string; detail?: string })
      | { error?: string; detail?: string }
      | null = null;
    try {
      payload = (await response.json()) as MediaInspectResult & { error?: string; detail?: string };
    } catch {
      payload = null;
    }

    if (!response.ok) {
      if (!payload && response.status >= 502 && response.status <= 504) {
        throw new Error(BACKEND_UNREACHABLE_MESSAGE);
      }

      const backendError = payload && 'error' in payload ? payload.error : undefined;
      const backendDetail = payload && 'detail' in payload ? payload.detail : undefined;
      const failure = new Error(
        backendError ?? `Server mengembalikan HTTP ${response.status} tanpa detail error.`,
      ) as Error & { detail?: string };
      failure.detail = backendDetail;
      throw failure;
    }

    return payload as MediaInspectResult;
  }

  async function processQueueItems(itemsToProcess: QueueItem[]) {
    if (itemsToProcess.length === 0) return;
    setLoading(true);
    setError(null);

    try {
      for (const item of itemsToProcess) {
        updateQueueItem(item.id, { status: 'inspecting', error: undefined });

        try {
          const data = await inspectSingleUrl(item.url);
          updateQueueItem(item.id, {
            title: data.title,
            author: data.author,
            platform: data.platform,
            formatLabel: data.recommendedFormat.label,
            result: data,
          });

          setResult(data);
          setSelectedFormatId(data.recommendedFormat.formatId);

          if (prefs.autoDownloadHd && !editorOpenRef.current && data.mediaType !== 'images') {
            const wantsMp3 =
              data.mediaType === 'audio' ||
              data.platform === 'spotify' ||
              data.platform === 'youtube-music';
            if (wantsMp3) {
              await startMusicMp3Download(
                data,
                'MP3 320kbps + Cover',
                data.recommendedFormat.approxSizeBytes,
                true,
              );
            } else {
              const formatId =
                data.platform === 'youtube' && data.recommendedFormat.type === 'video'
                  ? data.recommendedFormat.formatId
                  : undefined;
              const downloadUrl = buildDirectDownloadUrl({
                sourceUrl: data.sourceUrl,
                mode: 'hd',
                formatId,
              });
              const formatLabel = data.recommendedFormat.label;
              const filename = sanitizeFilename(data.title, '.mp4');
              const triggered = triggerDirectDownload(downloadUrl, filename);
              addHistory(
                createHistoryItem({
                  sourceUrl: data.sourceUrl,
                  platform: data.platform,
                  title: data.title,
                  author: data.author,
                  thumbnailUrl: data.thumbnailUrl,
                  formatLabel,
                  fileSizeLabel: formatBytes(data.recommendedFormat.approxSizeBytes),
                }),
              );
              setDownloadState({
                status: 'done',
                mode: 'hd',
                downloadUrl,
                filename,
                manualSaveRequired: !triggered,
              });
            }
          }

          updateQueueItem(item.id, { status: 'done' });
        } catch (itemError) {
          const message =
            itemError instanceof DownloadError || itemError instanceof Error
              ? itemError.message
              : 'Terjadi kesalahan tak terduga saat memproses tautan.';
          if (isBackendUnreachableMessage(message)) {
            setError({ message });
          }
          updateQueueItem(item.id, { status: 'failed', error: message });
        }
      }
    } finally {
      setLoading(false);
    }
  }

  async function loadPlaylist(sourceUrl: string) {
    setLoading(true);
    setError(null);
    setPlaylist(null);
    setQueue([]);
    setResult(null);
    setSelectedFormatId(null);
    setEditorOpen(false);
    setDownloadState({ status: 'idle' });

    try {
      const data = await fetchPlaylist(sourceUrl);
      setPlaylist(data);
    } catch (playlistError) {
      const message =
        playlistError instanceof Error
          ? playlistError.message
          : 'Gagal mengambil daftar playlist.';
      setError({ message });
    } finally {
      setLoading(false);
    }
  }

  async function runInspection(urls: string[]) {
    if (urls.length === 0) {
      setError({ message: 'Masukkan minimal satu tautan video terlebih dahulu.' });
      return;
    }

    if (urls.length === 1 && isCollectionUrl(urls[0])) {
      await loadPlaylist(urls[0]);
      return;
    }

    const newItems: QueueItem[] = urls.map((targetUrl) => ({
      id: createQueueId(),
      url: targetUrl,
      status: 'pending',
    }));

    setPlaylist(null);
    setError(null);
    setResult(null);
    setSelectedFormatId(null);
    setEditorOpen(false);
    setDownloadState({ status: 'idle' });
    setQueue(newItems);

    await processQueueItems(newItems);
  }

  const handleInspect = async () => {
    if (loading) return;
    await runInspection(extractUrlsFromText(url));
  };

  const handleAddPlaylistToQueue = (selectedUrls: string[]) => {
    if (loading || selectedUrls.length === 0) return;
    setPlaylist(null);
    setUrl(selectedUrls.join('\n'));
    const newItems: QueueItem[] = selectedUrls.map((targetUrl) => ({
      id: createQueueId(),
      url: targetUrl,
      status: 'pending',
    }));
    setError(null);
    setResult(null);
    setSelectedFormatId(null);
    setEditorOpen(false);
    setDownloadState({ status: 'idle' });
    setQueue(newItems);
    void processQueueItems(newItems);
  };

  const handleSelectQueueItem = (selectedResult: MediaInspectResult) => {
    setResult(selectedResult);
    setSelectedFormatId(selectedResult.recommendedFormat.formatId);
    setEditorOpen(false);
    if (downloadState.status !== 'downloading') {
      setDownloadState({ status: 'idle' });
    }
  };

  const handleRetryQueueItem = (id: string) => {
    if (loading) return;
    const target = queue.find((item) => item.id === id);
    if (!target) return;
    const resetItem: QueueItem = { ...target, status: 'pending', error: undefined };
    setQueue((prev) => prev.map((item) => (item.id === id ? resetItem : item)));
    void processQueueItems([resetItem]);
  };

  const handleRetryFailed = () => {
    if (loading) return;
    const failedItems = queue
      .filter((item) => item.status === 'failed')
      .map((item) => ({ ...item, status: 'pending' as const, error: undefined }));
    if (failedItems.length === 0) return;
    setQueue((prev) =>
      prev.map((item) =>
        item.status === 'failed' ? { ...item, status: 'pending', error: undefined } : item,
      ),
    );
    void processQueueItems(failedItems);
  };

  const handleClearDone = () => {
    if (loading) return;
    setQueue((prev) => prev.filter((item) => item.status !== 'done'));
  };

  const handleClearQueue = () => {
    if (loading) return;
    setQueue([]);
  };

  const handleAutoDownloadChange = (value: boolean) => {
    setPrefsState(setPrefs({ autoDownloadHd: value }));
  };

  const handleSelectFormat = (formatId: string) => {
    setSelectedFormatId(formatId);
    if (downloadState.status !== 'downloading') {
      setDownloadState({ status: 'idle' });
    }
  };

  const handleDownloadVideo = () => {
    if (!result || !selectedFormat) return;
    const formatId = result.platform === 'youtube' ? selectedFormat.formatId : undefined;
    const formatLabel =
      result.platform === 'youtube' ? selectedFormat.label : 'Kualitas HD (Otomatis)';
    startDownload(result, 'hd', formatId, formatLabel, selectedFormat.approxSizeBytes);
  };

  const handleDownloadMp3 = () => {
    if (!result) return;
    const audioFormat = result.availableFormats.find((format) => format.type === 'audio');
    const formatLabel = isMusicResult ? 'MP3 320kbps + Cover' : '320kbps MP3';
    void startMusicMp3Download(result, formatLabel, audioFormat?.approxSizeBytes ?? 0);
  };

  const handleToggleEditor = () => {
    setEditorOpen((prev) => !prev);
  };

  const handleDownloadEdited = (edits: VideoEditOptions) => {
    if (!result || !selectedFormat) return;
    const formatId = result.platform === 'youtube' ? selectedFormat.formatId : undefined;
    const formatLabel =
      result.platform === 'youtube' ? selectedFormat.label : 'Kualitas HD (Otomatis)';
    const originalSizeBytes =
      selectedFormat.approxSizeBytes > 0 ? selectedFormat.approxSizeBytes : undefined;
    void startEditedDownload(result, formatId, formatLabel, edits, originalSizeBytes);
  };

  const handleCancelEdited = () => {
    editAbortControllerRef.current?.abort();
  };

  const handleRetryDownload = () => {
    const attempt = lastAttempt.current;
    if (!attempt) return;
    if (attempt.mode === 'edited' && attempt.edits) {
      void startEditedDownload(
        attempt.source,
        attempt.formatId,
        attempt.formatLabel,
        attempt.edits,
        attempt.originalSizeBytes,
      );
      return;
    }
    if (attempt.mode === 'mp3') {
      void startMusicMp3Download(attempt.source, attempt.formatLabel);
      return;
    }
    if (attempt.mode === 'hd') {
      startDownload(attempt.source, 'hd', attempt.formatId, attempt.formatLabel);
    }
  };

  const handleClearHistory = () => {
    if (historyCount === 0) return;
    if (window.confirm('Hapus seluruh riwayat unduhan dari perangkat ini?')) {
      clearHistory();
    }
  };

  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--text-primary)] transition-colors">
      <TopBar
        historyCount={historyCount}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onClearHistory={handleClearHistory}
        canInstall={Boolean(installPrompt)}
        onInstall={() => void handleInstallApp()}
      />

      <main className="mx-auto max-w-6xl px-4 md:px-6">
          <section id="pengunduh" className="scroll-mt-28">
            <div className="pt-10 pb-8 md:pt-16 md:pb-10">
              <div className="max-w-3xl">
                <p className="mono text-xs font-medium uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                  Pengunduh video · HD & MP3
                </p>
                <h1 className="mt-3 text-balance text-[clamp(2rem,5vw,3.25rem)] font-bold leading-[1.08] tracking-[-0.035em] text-[var(--text-primary)]">
                  Unduh video HD. Simpan audio MP3.
                </h1>
                <p className="mt-4 max-w-2xl text-[15px] leading-7 text-[var(--text-secondary)] md:text-base">
                  Tempel tautan publik dari YouTube, YouTube Music, Spotify, TikTok, atau Instagram.
                  Video HD, audio MP3 320kbps dengan sampul album, slideshow foto, dan carousel
                  didukung — riwayat tersimpan lokal di perangkat ini.
                </p>
              </div>

              <div className="mt-7">
                <div
                  role="tablist"
                  aria-label="Mode input"
                  className="mb-3 inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={inputMode === 'link'}
                    onClick={() => setInputMode('link')}
                    className={`h-8 rounded-md px-3 text-xs font-semibold transition-colors ${
                      inputMode === 'link'
                        ? 'bg-[var(--accent)] text-white'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    Dari Link Sosmed
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={inputMode === 'upload'}
                    onClick={() => setInputMode('upload')}
                    className={`h-8 rounded-md px-3 text-xs font-semibold transition-colors ${
                      inputMode === 'upload'
                        ? 'bg-[var(--accent)] text-white'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    Upload Video / Foto
                  </button>
                </div>

                {inputMode === 'link' ? (
                  <UrlInput
                    url={url}
                    loading={loading}
                    autoDownloadHd={prefs.autoDownloadHd}
                    errorMessage={error?.message ?? null}
                    errorDetail={error?.detail ?? null}
                    onUrlChange={setUrl}
                    onInspect={() => void handleInspect()}
                    onAutoDownloadChange={handleAutoDownloadChange}
                  />
                ) : (
                  <LocalUploadPanel />
                )}
              </div>
            </div>

            {inputMode === 'link' ? (
              <>
                <BatchQueue
              items={queue}
              processing={loading}
              activeResultId={result?.id ?? null}
              onSelectItem={handleSelectQueueItem}
              onRetryItem={handleRetryQueueItem}
              onRetryFailed={handleRetryFailed}
              onClearDone={handleClearDone}
              onClearAll={handleClearQueue}
            />

            {playlist ? (
              <PlaylistPicker
                playlist={playlist}
                onAddSelected={handleAddPlaylistToQueue}
                onClose={() => setPlaylist(null)}
              />
            ) : null}

            {loading && !result ? (
              <div className="surface-card mt-6 p-5 md:p-6" aria-busy="true">
                <span className="sr-only">Membaca metadata video…</span>
                <div className="grid gap-5 md:grid-cols-[280px_1fr]">
                  <div className="skeleton aspect-video w-full md:aspect-auto md:h-full md:min-h-[180px]" />
                  <div className="space-y-3">
                    <div className="skeleton h-3 w-32" />
                    <div className="skeleton h-6 w-4/5" />
                    <div className="skeleton h-4 w-1/3" />
                    <div className="skeleton h-3 w-2/3" />
                    <div className="flex gap-3 pt-5">
                      <div className="skeleton h-10 w-36" />
                      <div className="skeleton h-10 w-36" />
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {result && isMusicResult ? (
              <MusicResultCard
                result={result}
                downloadState={downloadState}
                autoDownloadHd={prefs.autoDownloadHd}
                onDownloadMp3={handleDownloadMp3}
                onRetry={handleRetryDownload}
              />
            ) : result && selectedFormat ? (
              <ResultCard
                result={result}
                selectedFormat={selectedFormat}
                downloadState={downloadState}
                autoDownloadHd={prefs.autoDownloadHd}
                editorOpen={editorOpen}
                onToggleEditor={handleToggleEditor}
                onSelectFormat={handleSelectFormat}
                onDownloadVideo={handleDownloadVideo}
                onDownloadMp3={handleDownloadMp3}
                onDownloadEdited={handleDownloadEdited}
                onCancelEdited={handleCancelEdited}
                onRetry={handleRetryDownload}
              />
            ) : null}
              </>
            ) : null}
          </section>

          <section
            id="platform"
            className="mt-16 scroll-mt-28 border-t border-[var(--border)] pt-8 md:mt-20"
          >
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="text-xl font-semibold tracking-[-0.02em] text-[var(--text-primary)]">Platform</h2>
            <p className="mono text-xs text-[var(--text-secondary)]">05 sumber didukung</p>
          </div>
          <div className="mt-5 grid gap-6 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">YouTube</h3>
              <p className="mt-1.5 text-sm leading-6 text-[var(--text-secondary)]">
                Video publik, Shorts, dan playlist, termasuk tautan youtu.be.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">YouTube Music</h3>
              <p className="mt-1.5 text-sm leading-6 text-[var(--text-secondary)]">
                Lagu tunggal dan playlist sebagai MP3 320kbps lengkap dengan sampul dan tag ID3.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Spotify</h3>
              <p className="mt-1.5 text-sm leading-6 text-[var(--text-secondary)]">
                Track, album, playlist publik, dan spotify.link. Audio dicocokkan otomatis dengan tag dan sampul album.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">TikTok</h3>
              <p className="mt-1.5 text-sm leading-6 text-[var(--text-secondary)]">
                Video tunggal dan slideshow foto, termasuk domain vm. dan vt.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Instagram</h3>
              <p className="mt-1.5 text-sm leading-6 text-[var(--text-secondary)]">
                Video publik dan carousel foto dengan tautan langsung.
              </p>
            </div>
          </div>
          <p className="mt-5 text-xs leading-5 text-[var(--text-secondary)]">
            Konten privat, login, atau yang dibatasi platform tidak dapat diproses.
          </p>
        </section>

        <section id="riwayat" className="mt-16 scroll-mt-28 md:mt-20">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold tracking-[-0.02em] text-[var(--text-primary)]">Riwayat</h2>
              <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
                Maksimal 100 unduhan terbaru, hanya di perangkat ini.
              </p>
            </div>
            <p className="mono text-xs text-[var(--text-secondary)]">{historyCount} entri tersimpan</p>
          </div>
          <HistoryTable />
        </section>

        <section id="panduan" className="mt-16 scroll-mt-28 border-t border-[var(--border)] pt-8 md:mt-20">
          <h2 className="text-xl font-semibold tracking-[-0.02em] text-[var(--text-primary)]">Panduan</h2>
          <ol className="mt-5 grid gap-6 sm:grid-cols-3">
            <li className="border-t border-[var(--border)] pt-3">
              <p className="mono text-xs text-[var(--text-secondary)]">01</p>
              <h3 className="mt-2 text-sm font-semibold text-[var(--text-primary)]">Tempel tautan</h3>
              <p className="mt-1.5 text-sm leading-6 text-[var(--text-secondary)]">
                Gunakan tombol Tempel atau tempel langsung di kolom input.
              </p>
            </li>
            <li className="border-t border-[var(--border)] pt-3">
              <p className="mono text-xs text-[var(--text-secondary)]">02</p>
              <h3 className="mt-2 text-sm font-semibold text-[var(--text-primary)]">Periksa metadata</h3>
              <p className="mt-1.5 text-sm leading-6 text-[var(--text-secondary)]">
                Judul, durasi, resolusi, dan perkiraan ukuran tampil sebelum unduhan.
              </p>
            </li>
            <li className="border-t border-[var(--border)] pt-3">
              <p className="mono text-xs text-[var(--text-secondary)]">03</p>
              <h3 className="mt-2 text-sm font-semibold text-[var(--text-primary)]">Unduh HD atau MP3</h3>
              <p className="mt-1.5 text-sm leading-6 text-[var(--text-secondary)]">
                Tautan musik otomatis diarahkan ke MP3 320kbps + cover & tag ID3 (audio Spotify dicocokkan otomatis).
              </p>
            </li>
          </ol>
        </section>

        <footer className="mt-16 flex flex-col gap-2 border-t border-[var(--border)] py-6 text-xs text-[var(--text-secondary)] sm:flex-row sm:items-center sm:justify-between">
          <p>MediaVault Studio · Utilitas unduhan lokal</p>
          <p>Unduh hanya konten yang Anda berhak simpan.</p>
        </footer>
      </main>
    </div>
  );
}

