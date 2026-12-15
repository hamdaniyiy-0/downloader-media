import { useEffect, useMemo, useState } from 'react';
import {
  computeSuggestedTargetMb,
  estimateCompression,
  formatKbps,
  QUALITY_LABELS,
} from '../lib/compress';
import type { EnhancePreset, UpscaleTarget } from '../lib/types';

interface CompressSettingsProps {
  targetSizeMb: number | null;
  waHdOptimize: boolean;
  keepOriginalResolution: boolean;
  enhancePreset: EnhancePreset;
  upscaleTarget: UpscaleTarget;
  durationSeconds: number;
  muted?: boolean;
  disabled?: boolean;
  idPrefix: string;
  onChange: (patch: {
    targetSizeMb?: number | null;
    waHdOptimize?: boolean;
    keepOriginalResolution?: boolean;
    enhancePreset?: EnhancePreset;
    upscaleTarget?: UpscaleTarget;
  }) => void;
  onUseStatusRatio?: () => void;
  /** Aksi khusus tombol 1-Klik (default: sama dengan onUseStatusRatio). */
  onApplyStatusWaPreset?: () => void;
}

const UPSCALE_OPTIONS: Array<{ value: UpscaleTarget; label: string; hint: string }> = [
  { value: 'original', label: 'Asli', hint: 'Resolusi asli tanpa upscale' },
  { value: '720p', label: 'Upscale 720p HD', hint: 'Sisi pendek 720px (portrait 720×1280)' },
  { value: '1080p', label: 'Upscale 1080p Full HD', hint: 'Sisi pendek 1080px (portrait 1080×1920)' },
];

const ENHANCE_OPTIONS: Array<{ value: EnhancePreset; label: string; hint: string }> = [
  { value: 'none', label: 'Normal (Asli)', hint: 'Tanpa denoise/penajaman' },
  { value: 'natural', label: 'Natural HD', hint: 'Bersihkan noise + tajam natural + warna sedikit hidup' },
  { value: 'vivid_sharp', label: 'Ultra Tajam', hint: 'Tajam maksimal + warna hidup untuk Status WA' },
];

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
  enhancePreset,
  upscaleTarget,
  durationSeconds,
  muted = false,
  disabled = false,
  idPrefix,
  onChange,
  onUseStatusRatio,
  onApplyStatusWaPreset,
}: CompressSettingsProps) {
  const [customInput, setCustomInput] = useState(
    targetSizeMb !== null ? String(targetSizeMb) : '',
  );
  const [showEnhanceMobile, setShowEnhanceMobile] = useState(false);

  useEffect(() => {
    setCustomInput(targetSizeMb !== null ? String(targetSizeMb) : '');
  }, [targetSizeMb]);

  const enhanceActive = enhancePreset !== 'none' || upscaleTarget !== 'original';
  const slowEnhanceNote =
    durationSeconds > 60 && upscaleTarget === '1080p' && enhancePreset !== 'none';

  const estimate = useMemo(
    () =>
      estimateCompression(durationSeconds, targetSizeMb, {
        muted,
        waHdOptimize,
        // Mode Enhance/Upscale tidak di-downscale otomatis oleh server.
        keepOriginalResolution: keepOriginalResolution || enhanceActive,
      }),
    [durationSeconds, targetSizeMb, muted, waHdOptimize, keepOriginalResolution, enhanceActive],
  );

  // Peringatan bila target MB terlalu kecil untuk resolusi upscale yang dipilih.
  const upscaleMinKbps =
    upscaleTarget === '1080p' ? 2500 : upscaleTarget === '720p' ? 1200 : null;
  const upscaleTooSmall =
    enhanceActive &&
    upscaleMinKbps !== null &&
    estimate !== null &&
    targetSizeMb !== null &&
    estimate.videoKbps < upscaleMinKbps;
  const upscaleSuggestedMb = upscaleTooSmall
    ? Math.max(
        computeSuggestedTargetMb(durationSeconds, upscaleMinKbps, estimate!.audioKbps),
        Math.ceil((targetSizeMb! + 0.1) * 10) / 10,
      )
    : null;

  const applyStatusWaPreset = () => {
    onChange({
      upscaleTarget: '1080p',
      enhancePreset: 'natural',
      waHdOptimize: true,
      targetSizeMb: 15,
    });
    if (onApplyStatusWaPreset) onApplyStatusWaPreset();
    else onUseStatusRatio?.();
  };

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

      <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--surface)] p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold text-[var(--text-primary)]">
            Enhance HD &amp; Resolusi (Status WA)
          </p>
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <button
              type="button"
              onClick={applyStatusWaPreset}
              disabled={disabled}
              className="btn-primary min-h-[38px] flex-1 whitespace-nowrap px-2.5 text-[11px] sm:h-7 sm:min-h-0 sm:flex-initial sm:px-2"
              title="Setel otomatis: Upscale 1080p, Natural HD, WhatsApp HD Optimal, target 15 MB"
            >
              1-Klik Siap Status WA HD
            </button>
            <button
              type="button"
              onClick={() => setShowEnhanceMobile((prev) => !prev)}
              aria-expanded={showEnhanceMobile}
              className="btn-outline min-h-[38px] px-2.5 text-[11px] md:hidden"
            >
              {showEnhanceMobile ? 'Tutup' : 'Opsi'}
            </button>
          </div>
        </div>

        <div className={showEnhanceMobile ? 'space-y-2.5' : 'hidden space-y-2 md:block'}>
        <div>
          <span className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
            Resolusi Output
          </span>
          <div className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap">
            {UPSCALE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={disabled}
                title={option.hint}
                onClick={() => onChange({ upscaleTarget: option.value })}
                className={`min-h-[38px] rounded-md border px-2 text-[11px] font-medium transition-colors sm:h-7 sm:min-h-0 ${
                  upscaleTarget === option.value
                    ? 'border-[var(--accent)] text-[var(--accent)]'
                    : 'border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <span className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
            Enhance Kejernihan
          </span>
          <div className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap">
            {ENHANCE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={disabled}
                title={option.hint}
                onClick={() => onChange({ enhancePreset: option.value })}
                className={`min-h-[38px] rounded-md border px-2 text-[11px] font-medium transition-colors sm:h-7 sm:min-h-0 ${
                  enhancePreset === option.value
                    ? 'border-[var(--accent)] text-[var(--accent)]'
                    : 'border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p className="mt-1 text-[10px] leading-4 text-[var(--text-secondary)]">
            Natural HD &amp; Ultra Tajam menjalankan denoise ringan, upscale lanczos, penajaman,
            dan penguat warna; nilai kontras/saturasi editor tetap digabung.
          </p>
        </div>
        </div>

        {slowEnhanceNote ? (
          <p className="text-[11px] leading-4 text-[var(--warning)]">
            Video di atas 1 menit dengan Enhance 1080p membutuhkan waktu proses lebih lama. Untuk
            Status WA disarankan klip 15–60 detik.
          </p>
        ) : null}
      </div>

      <div>
        <span className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
          Target Ukuran File (Bebas MB)
        </span>
        <div className="grid grid-cols-3 gap-1.5 sm:flex sm:flex-wrap sm:items-center">
          {SIZE_PRESETS.map((preset) => {
            const active = targetSizeMb === preset.value;
            return (
              <button
                key={preset.label}
                type="button"
                disabled={disabled}
                onClick={() => onChange({ targetSizeMb: preset.value })}
                className={`min-h-[38px] rounded-md border px-2 text-[11px] font-medium transition-colors sm:h-7 sm:min-h-0 ${
                  active
                    ? 'border-[var(--accent)] text-[var(--accent)]'
                    : 'border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
          <label className="col-span-3 flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] sm:col-span-1">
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
              className="min-h-[38px] flex-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-right text-[11px] text-[var(--text-primary)] tabular-nums sm:h-7 sm:min-h-0 sm:w-20 sm:flex-none"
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
            {keepOriginalResolution ? (
              <p className="text-[var(--text-secondary)]">
                Resolusi asli dipertahankan (tanpa downscale) — bisa terlihat pecah bila bitrate
                rendah.
              </p>
            ) : enhanceActive ? (
              <p className="text-[var(--text-secondary)]">
                Mode Enhance aktif: resolusi mengikuti pilihan Upscale (
                {upscaleTarget === 'original' ? 'Asli' : upscaleTarget}) dan tidak diturunkan
                otomatis oleh bitrate.
              </p>
            ) : estimate.resolutionCap !== null && targetSizeMb !== null ? (
              <p className="text-[var(--text-secondary)]">
                Resolusi otomatis: maksimal {estimate.resolutionCap}p (scaling lanczos) agar tetap
                tajam.
              </p>
            ) : null}
            {upscaleTooSmall && upscaleSuggestedMb !== null ? (
              <p className="font-medium text-[var(--danger)]">
                Target {targetSizeMb} MB terlalu kecil untuk {upscaleTarget} (perkiraan{' '}
                {formatKbps(estimate.videoKbps)}). Hasil upscale bisa terlihat pecah — naikkan target
                ke {upscaleSuggestedMb} MB atau pilih Auto HD (kosongkan target).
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
