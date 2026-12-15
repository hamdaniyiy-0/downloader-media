import { useEffect, useMemo, useState } from 'react';
import { estimateCompression, formatKbps, QUALITY_LABELS } from '../lib/compress';

interface CompressSettingsProps {
  targetSizeMb: number | null;
  waHdOptimize: boolean;
  keepOriginalResolution: boolean;
  durationSeconds: number;
  muted?: boolean;
  disabled?: boolean;
  idPrefix: string;
  onChange: (patch: {
    targetSizeMb?: number | null;
    waHdOptimize?: boolean;
    keepOriginalResolution?: boolean;
  }) => void;
  onUseStatusRatio?: () => void;
}

const SIZE_PRESETS: Array<{ value: number | null; label: string }> = [
  { value: null, label: 'Asli' },
  { value: 10, label: '10 MB' },
  { value: 15, label: '15 MB' },
  { value: 25, label: '25 MB' },
  { value: 50, label: '50 MB' },
  { value: 100, label: '100 MB' },
];

const LEVEL_CLASS: Record<keyof typeof QUALITY_LABELS, string> = {
  sharp: 'text-[var(--success)]',
  good: 'text-[var(--text-primary)]',
  medium: 'text-[var(--warning)]',
  low: 'text-[var(--danger)]',
};

export function CompressSettings({
  targetSizeMb,
  waHdOptimize,
  keepOriginalResolution,
  durationSeconds,
  muted = false,
  disabled = false,
  idPrefix,
  onChange,
  onUseStatusRatio,
}: CompressSettingsProps) {
  const [customInput, setCustomInput] = useState(
    targetSizeMb !== null ? String(targetSizeMb) : '',
  );

  useEffect(() => {
    setCustomInput(targetSizeMb !== null ? String(targetSizeMb) : '');
  }, [targetSizeMb]);

  const estimate = useMemo(
    () =>
      estimateCompression(durationSeconds, targetSizeMb, {
        muted,
        waHdOptimize,
        keepOriginalResolution,
      }),
    [durationSeconds, targetSizeMb, muted, waHdOptimize, keepOriginalResolution],
  );

  const handleCustomChange = (value: string) => {
    setCustomInput(value);
    if (value.trim() === '') {
      onChange({ targetSizeMb: null });
      return;
    }
    const parsed = Number(value.replace(',', '.'));
    if (Number.isFinite(parsed) && parsed >= 1) {
      onChange({ targetSizeMb: Math.round(parsed * 10) / 10 });
    }
  };

  return (
    <div className="space-y-2.5 rounded-md border border-[var(--border)] bg-[var(--background)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold text-[var(--text-primary)]">
          Kompres &amp; Optimasi WhatsApp
        </p>
        {onUseStatusRatio ? (
          <button
            type="button"
            onClick={onUseStatusRatio}
            disabled={disabled}
            className="btn-outline h-7 px-2 text-[11px]"
          >
            Format Status WA (9:16)
          </button>
        ) : null}
      </div>

      <label className="flex cursor-pointer items-start gap-2 text-xs text-[var(--text-secondary)]">
        <input
          type="checkbox"
          checked={waHdOptimize}
          disabled={disabled}
          onChange={(event) => onChange({ waHdOptimize: event.target.checked })}
          className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)]"
        />
        <span>
          <span className="font-medium text-[var(--text-primary)]">
            WhatsApp HD Optimal (Anti-Burik)
          </span>{' '}
          — MP4 H.264 High, yuv420p, AAC 160k, maksimal 30fps. Tanpa target MB memakai CRF 18
          (setajam mungkin).
        </span>
      </label>

      <div>
        <span className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
          Target Ukuran File (Bebas MB)
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {SIZE_PRESETS.map((preset) => {
            const active = targetSizeMb === preset.value;
            return (
              <button
                key={preset.label}
                type="button"
                disabled={disabled}
                onClick={() => onChange({ targetSizeMb: preset.value })}
                className={`h-7 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                  active
                    ? 'border-[var(--accent)] text-[var(--accent)]'
                    : 'border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
          <label className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
            <span className="sr-only">Ukuran custom MB</span>
            <input
              id={`${idPrefix}-target-mb`}
              type="number"
              min={1}
              step={1}
              inputMode="decimal"
              value={customInput}
              disabled={disabled}
              onChange={(event) => handleCustomChange(event.target.value)}
              placeholder="Custom"
              className="h-7 w-20 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-right text-[11px] text-[var(--text-primary)] tabular-nums"
            />
            <span>MB</span>
          </label>
        </div>

        {targetSizeMb !== null && durationSeconds <= 0 ? (
          <p className="mt-2 text-[11px] leading-4 text-[var(--text-secondary)]">
            Durasi video belum terbaca; estimasi bitrate muncul setelah metadata siap.
          </p>
        ) : estimate ? (
          <div className="mt-2 space-y-0.5 text-[11px] leading-4">
            <p className="mono text-[var(--text-secondary)]">
              Perkiraan bitrate video{' '}
              <span className="font-semibold text-[var(--text-primary)]">
                {formatKbps(estimate.videoKbps)}
              </span>{' '}
              · kualitas{' '}
              <span className={`font-semibold ${LEVEL_CLASS[estimate.level]}`}>
                {QUALITY_LABELS[estimate.level]}
              </span>
            </p>
            {estimate.resolutionCap !== null && targetSizeMb !== null ? (
              <p className="text-[var(--text-secondary)]">
                Resolusi otomatis: maksimal {estimate.resolutionCap}p (scaling lanczos) agar tetap
                tajam.
              </p>
            ) : keepOriginalResolution ? (
              <p className="text-[var(--text-secondary)]">
                Resolusi asli dipertahankan (tanpa downscale) — bisa terlihat pecah bila bitrate
                rendah.
              </p>
            ) : null}
            {estimate.warning ? (
              <p className="font-medium text-[var(--danger)]">{estimate.warning}</p>
            ) : null}
          </div>
        ) : (
          <p className="mt-2 text-[11px] leading-4 text-[var(--text-secondary)]">
            Tanpa target ukuran. Pilih preset atau isi angka bebas (mis. 8, 35, 70, 120).
          </p>
        )}
      </div>

      <label className="flex cursor-pointer items-start gap-2 text-[11px] text-[var(--text-secondary)]">
        <input
          type="checkbox"
          checked={keepOriginalResolution}
          disabled={disabled}
          onChange={(event) => onChange({ keepOriginalResolution: event.target.checked })}
          className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)]"
        />
        <span className="font-medium text-[var(--text-primary)]">
          Pertahankan Resolusi Asli (Jangan Turunkan ke 720p/480p)
        </span>
      </label>
    </div>
  );
}
