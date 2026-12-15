import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  API_BASE_URL,
  checkApiHealth,
  isBackendUnreachableMessage,
  type ApiHealthStatus,
} from '../lib/api';
import { extractUrlsFromText } from '../lib/url';

interface UrlInputProps {
  url: string;
  loading: boolean;
  autoDownloadHd: boolean;
  errorMessage?: string | null;
  errorDetail?: string | null;
  onUrlChange: (value: string) => void;
  onInspect: () => void;
  onAutoDownloadChange: (value: boolean) => void;
}

function countNonEmptyLines(value: string): number {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean).length;
}

export function UrlInput({
  url,
  loading,
  autoDownloadHd,
  errorMessage,
  errorDetail,
  onUrlChange,
  onInspect,
  onAutoDownloadChange,
}: UrlInputProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [pasteNote, setPasteNote] = useState<string | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [healthStatus, setHealthStatus] = useState<ApiHealthStatus | null>(null);
  const urlCount = countNonEmptyLines(url);
  const isNetworkError = isBackendUnreachableMessage(errorMessage);

  useEffect(() => {
    setHealthStatus(null);
  }, [errorMessage]);

  const handleCheckConnection = async () => {
    setCheckingHealth(true);
    const status = await checkApiHealth();
    setHealthStatus(status);
    setCheckingHealth(false);
  };

  const readClipboard = async () => {
    setPasteNote(null);
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      setPasteNote('Browser membatasi akses clipboard—tekan tahan di kolom lalu pilih Tempel');
      inputRef.current?.focus();
      return;
    }

    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setPasteNote('Clipboard kosong. Salin tautan video terlebih dahulu.');
        inputRef.current?.focus();
        return;
      }
      const extracted = extractUrlsFromText(text);
      onUrlChange(extracted.length > 0 ? extracted.join('\n') : text.trim());
      inputRef.current?.focus();
    } catch {
      setPasteNote('Browser membatasi akses clipboard—tekan tahan di kolom lalu pilih Tempel');
      inputRef.current?.focus();
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onInspect();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      if (!loading && url.trim()) {
        onInspect();
      }
    }
  };

  return (
    <div>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3 md:flex-row md:items-start">
        <div className="input-shell flex min-w-0 flex-1 items-start">
          <label htmlFor="video-url" className="sr-only">
            Tautan video (satu per baris)
          </label>
          <textarea
            ref={inputRef}
            id="video-url"
            rows={2}
            autoComplete="off"
            spellCheck={false}
            value={url}
            disabled={loading}
            onChange={(event) => {
              onUrlChange(event.target.value);
              if (pasteNote) setPasteNote(null);
            }}
            onKeyDown={handleKeyDown}
            placeholder={'https://youtube.com/watch?v=…\nTempel satu atau banyak tautan (satu per baris)'}
            className="min-h-[54px] max-h-40 min-w-0 flex-1 resize-y bg-transparent px-4 py-3 text-[15px] leading-6 text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)]/65"
          />
          <button
            type="button"
            onClick={readClipboard}
            disabled={loading}
            className="paste-button mr-1.5 mt-1.5 min-h-[44px] shrink-0 px-3 py-2 text-sm font-semibold md:mt-2 md:min-h-0"
          >
            Tempel
          </button>
        </div>

        <button type="submit" disabled={loading || !url.trim()} className="btn-primary min-h-[44px] w-full shrink-0 md:h-12 md:w-auto md:px-6">
          {loading ? 'Memproses antrean…' : 'Tempel & Unduh HD'}
        </button>
      </form>

      <div className="mt-3 flex min-h-6 flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-[var(--text-secondary)]">
          YouTube, YouTube Music, Spotify, TikTok, dan Instagram · satu tautan per baris
          {urlCount > 1 ? (
            <span className="mono ml-2 text-xs font-medium text-[var(--text-primary)]">
              ({urlCount} tautan)
            </span>
          ) : null}
        </p>

        <button
          type="button"
          role="switch"
          aria-checked={autoDownloadHd}
          onClick={() => onAutoDownloadChange(!autoDownloadHd)}
          className="toggle-control"
        >
          <span className={`toggle-track ${autoDownloadHd ? 'is-on' : ''}`} aria-hidden="true">
            <span className="toggle-thumb" />
          </span>
          <span className="text-sm font-medium text-[var(--text-primary)]">Unduh HD otomatis</span>
        </button>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          aria-live="assertive"
          className="surface-card mt-6 flex flex-col items-start justify-between gap-4 p-5 sm:flex-row sm:items-center md:p-6"
        >
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-[var(--danger)]">
              {isNetworkError ? 'Koneksi ke server terputus' : 'Gagal memeriksa tautan'}
            </p>
            <p className="mt-1 break-words text-sm leading-6 text-[var(--text-secondary)]">{errorMessage}</p>
            {isNetworkError ? (
              <div className="mt-3 rounded-md border border-[var(--border)] bg-[var(--background)] p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--text-primary)]">Diagnostik Jaringan</span>
                  <span
                    className={`mono inline-flex items-center gap-1.5 font-medium ${
                      healthStatus?.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full ${
                        healthStatus?.ok ? 'bg-[var(--success)]' : 'bg-[var(--danger)]'
                      }`}
                    />
                    {healthStatus ? healthStatus.statusText : 'Tidak dapat dijangkau'}
                  </span>
                </div>
                <dl className="mono mt-2 space-y-1 text-[11px] text-[var(--text-secondary)]">
                  <div className="flex flex-wrap gap-x-2">
                    <dt className="font-semibold text-[var(--text-primary)]">Target API:</dt>
                    <dd className="break-all">{API_BASE_URL || (typeof window !== 'undefined' ? window.location.origin : '-')}</dd>
                  </div>
                  {typeof window !== 'undefined' ? (
                    <div className="flex flex-wrap gap-x-2">
                      <dt className="font-semibold text-[var(--text-primary)]">Origin:</dt>
                      <dd className="break-all">{window.location.origin}</dd>
                    </div>
                  ) : null}
                </dl>
                {typeof window !== 'undefined' &&
                API_BASE_URL.includes('localhost') &&
                !window.location.hostname.includes('localhost') &&
                window.location.hostname !== '127.0.0.1' ? (
                  <p className="mt-2 text-[11px] leading-5 text-[var(--warning)]">
                    Target API masih mengarah ke localhost. Saat mengakses dari HP, atur{' '}
                    <code className="mono">VITE_API_BASE_URL</code> ke alamat tunnel atau IP server yang aktif.
                  </p>
                ) : null}
              </div>
            ) : null}
            {errorDetail ? (
              <details className="mt-2">
                <summary className="cursor-pointer text-xs font-medium text-[var(--text-secondary)]">
                  Detail dari yt-dlp
                </summary>
                <pre className="mono mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--background)] p-3 text-[11px] leading-5 text-[var(--text-secondary)]">
                  {errorDetail}
                </pre>
              </details>
            ) : null}
          </div>
          <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap">
            {isNetworkError ? (
              <button
                type="button"
                onClick={() => void handleCheckConnection()}
                disabled={checkingHealth}
                className="btn-outline min-h-[44px] w-full text-sm sm:h-10 sm:min-h-0 sm:w-auto"
              >
                {checkingHealth ? 'Mengecek…' : 'Cek Koneksi'}
              </button>
            ) : null}
            <button
              type="button"
              onClick={onInspect}
              disabled={loading}
              className="btn-outline min-h-[44px] w-full text-sm sm:h-10 sm:min-h-0 sm:w-auto"
            >
              Coba Lagi
            </button>
          </div>
        </div>
      ) : null}

      {pasteNote ? (
        <p role="alert" className="mt-2 text-sm text-[var(--warning)]">
          {pasteNote}
        </p>
      ) : null}
    </div>
  );
}
