import { useState } from 'react';
import { formatKbps, formatResolutionDisplay } from '../lib/compress';
import { formatBytes } from '../lib/format';

interface ShareResultCardProps {
  file: File;
  downloadUrl: string;
  title: string;
  filename?: string;
  /** Ukuran file sumber sebelum dikompres, bila diketahui. */
  originalSizeBytes?: number;
  /** Label resolusi hasil dari server, mis. "1080p". */
  outputResolution?: string;
  /** Bitrate aktual hasil encode (kbps) dari server. */
  outputBitrateKbps?: number;
  /** Label resolusi sumber sebelum diproses, mis. "480p". */
  sourceResolution?: string;
}

export function ShareResultCard({
  file,
  downloadUrl,
  title,
  filename,
  originalSizeBytes,
  outputResolution,
  outputBitrateKbps,
  sourceResolution,
}: ShareResultCardProps) {
  const outputResolutionLabel = formatResolutionDisplay(outputResolution) ?? outputResolution;
  const [notice, setNotice] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);

  const saveFile = () => {
    if (downloadUrl) {
      const anchor = document.createElement('a');
      anchor.href = downloadUrl;
      anchor.download = filename || file.name || 'mediavault.mp4';
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    }
  };

  const shareToWhatsApp = async () => {
    setNotice(null);
    const shareData: ShareData = {
      files: [file],
      title,
      text: title,
    };

    let canShareFiles = false;
    try {
      canShareFiles =
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        typeof navigator.canShare === 'function' &&
        navigator.canShare({ files: [file] });
    } catch {
      canShareFiles = false;
    }

    if (!canShareFiles) {
      saveFile();
      setNotice(
        'Browser/perangkat ini belum mendukung berbagi file langsung. File sudah diunduh — buka WhatsApp lalu lampirkan dari Galeri/File.',
      );
      return;
    }

    setSharing(true);
    try {
      await navigator.share(shareData);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      saveFile();
      setNotice(
        'Berbagi dibatalkan atau gagal. File sudah diunduh — buka WhatsApp lalu lampirkan manual.',
      );
    } finally {
      setSharing(false);
    }
  };

  return (
    <div className="w-full rounded-md border border-[var(--border)] bg-[var(--background)] p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs font-semibold text-[var(--text-primary)]">
          File siap dibagikan
        </p>
        <p className="mono text-[11px] text-[var(--text-secondary)]">
          {formatBytes(file.size)}
        </p>
      </div>

      {originalSizeBytes && originalSizeBytes > 0 ? (
        <p className="mono mt-1.5 text-[11px] leading-4 text-[var(--text-secondary)]">
          Ukuran Asli {formatBytes(originalSizeBytes)} → Ukuran Hasil {formatBytes(file.size)}
          {originalSizeBytes > file.size
            ? ` · hemat ${Math.round((1 - file.size / originalSizeBytes) * 100)}%`
            : ''}
        </p>
      ) : null}
      {(outputResolutionLabel && outputResolutionLabel !== '-') || outputBitrateKbps ? (
        <p className="mono mt-0.5 text-[11px] leading-4 text-[var(--text-secondary)]">
          Resolusi &amp; Bitrate akhir:{' '}
          <span className="font-semibold text-[var(--text-primary)]">
            {[
              outputResolutionLabel && outputResolutionLabel !== '-'
                ? sourceResolution
                  ? `${sourceResolution} → ${outputResolutionLabel}`
                  : `Sesudah: ${outputResolutionLabel}`
                : null,
              outputBitrateKbps ? formatKbps(outputBitrateKbps) : null,
            ]
              .filter(Boolean)
              .join(' • ')}
          </span>
        </p>
      ) : null}

      <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
        <button
          type="button"
          onClick={() => void shareToWhatsApp()}
          disabled={sharing}
          className="btn-primary min-h-[44px] w-full whitespace-nowrap text-sm sm:h-10 sm:min-h-0 sm:flex-1"
        >
          {sharing ? 'Membuka layar berbagi…' : 'Bagikan ke WhatsApp / Status WA'}
        </button>
        <button
          type="button"
          onClick={saveFile}
          className="btn-outline min-h-[44px] w-full whitespace-nowrap text-sm sm:h-10 sm:min-h-0 sm:w-auto"
        >
          Simpan ke Perangkat
        </button>
      </div>

      <p className="mt-2 text-[11px] leading-4 text-[var(--text-secondary)]">
        Tips: Saat layar kirim WhatsApp terbuka, aktifkan ikon HD di bagian atas agar WhatsApp
        tidak menurunkan resolusi video.
      </p>

      {notice ? (
        <p className="mt-1.5 text-[11px] leading-4 text-[var(--warning)]">{notice}</p>
      ) : null}
    </div>
  );
}
