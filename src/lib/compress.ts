import type { MediaInspectResult, VideoEditOptions } from './types';

export type QualityLevel = 'sharp' | 'good' | 'medium' | 'low';

export interface CompressionEstimate {
  totalKbps: number;
  audioKbps: number;
  videoKbps: number;
  level: QualityLevel;
  /** Pesan peringatan bila bitrate video di bawah 600 kbps. */
  warning: string | null;
  /** Saran target MB agar bitrate video >= 1500 kbps. */
  suggestedMb: number | null;
  /** Batas resolusi otomatis (sisi pendek); null = resolusi asli dipertahankan. */
  resolutionCap: 1080 | 720 | 480 | null;
}

export const QUALITY_LABELS: Record<QualityLevel, string> = {
  sharp: 'Sangat Tajam (HD)',
  good: 'Bagus (Jernih)',
  medium: 'Sedang (Mulai Terkompres)',
  low: 'Kritis (Risiko Burik)',
};

/**
 * Estimasi bitrate dari target ukuran. Rumus disamakan dengan backend
 * (margin container 7%, durasi efektif setelah trim/speed) agar angka di UI
 * tidak menyesatkan. Mengembalikan null bila target kosong atau durasi belum diketahui.
 */
/** Target MB minimum agar bitrate video mencapai `targetVideoKbps` (margin 7% sama dengan backend). */
export function computeSuggestedTargetMb(
  durationSeconds: number,
  targetVideoKbps: number,
  audioKbps: number,
): number {
  const duration = Math.max(0.1, durationSeconds);
  const rawMb =
    ((targetVideoKbps + audioKbps) * 1000 * duration) / (8 * 0.93 * 1024 * 1024);
  return Math.max(1, Math.ceil(rawMb * 10) / 10);
}

export function estimateCompression(
  durationSeconds: number,
  targetSizeMb: number | null,
  options: { muted?: boolean; waHdOptimize?: boolean; keepOriginalResolution?: boolean } = {},
): CompressionEstimate | null {
  if (!targetSizeMb || targetSizeMb <= 0) return null;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;

  const duration = Math.max(0.1, durationSeconds);
  const targetBytes = targetSizeMb * 1024 * 1024 * 0.93;
  const totalKbps = Math.floor((targetBytes * 8) / duration / 1000);

  let audioKbps = 0;
  if (!options.muted) {
    if (options.waHdOptimize) audioKbps = 160;
    else if (totalKbps < 400) audioKbps = 96;
    else if (totalKbps < 1000) audioKbps = 128;
    else audioKbps = 160;
  }

  const videoKbps = Math.max(120, totalKbps - audioKbps);
  const level: QualityLevel =
    videoKbps >= 2500
      ? 'sharp'
      : videoKbps >= 1200
        ? 'good'
        : videoKbps >= 600
          ? 'medium'
          : 'low';

  let warning: string | null = null;
  let suggestedMb: number | null = null;
  if (videoKbps < 600) {
    // Target agar videoKbps >= 1500 (audio di atas 1000 kbps total = 160 kbps atau mute).
    const targetAudioKbps = options.muted ? 0 : 160;
    suggestedMb = Math.max(
      computeSuggestedTargetMb(duration, 1500, targetAudioKbps),
      Math.ceil((targetSizeMb + 0.1) * 10) / 10,
    );
    warning = `Bitrate terlalu rendah untuk durasi ini, video berisiko burik! Naikkan target MB minimal ke ${suggestedMb} MB atau potong durasinya.`;
  }

  const resolutionCap: CompressionEstimate['resolutionCap'] = options.keepOriginalResolution
    ? null
    : videoKbps >= 1400
      ? 1080
      : videoKbps >= 550
        ? 720
        : 480;

  return {
    totalKbps,
    audioKbps,
    videoKbps,
    level,
    warning,
    suggestedMb,
    resolutionCap,
  };
}

export function formatKbps(kbps: number): string {
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(2)} Mbps`;
  return `${Math.round(kbps)} kbps`;
}

/** Label resolusi yang ramah untuk kartu hasil, mis. "1080p" -> "1080p Full HD". */
export function formatResolutionDisplay(label: string | undefined): string | null {
  if (!label || label === '-') return null;
  if (label === '1080p') return '1080p Full HD';
  if (label === '720p') return '720p HD';
  return label;
}

/**
 * Bangun opsi edit default untuk kompres cepat dari kartu hasil / upload lokal.
 */
export function createCompressEdits(
  result: MediaInspectResult,
  _formatId: string | undefined,
  overrides: Pick<VideoEditOptions, 'targetSizeMb' | 'waHdOptimize' | 'keepOriginalResolution'> &
    Partial<Pick<VideoEditOptions, 'enhancePreset' | 'upscaleTarget'>>,
): VideoEditOptions {
  const duration = Math.max(1, Math.round(result.durationSeconds || 60));
  return {
    startSeconds: 0,
    endSeconds: duration,
    aspectRatio: 'original',
    fitMode: 'fill',
    padStyle: 'blur',
    cropFocusPercent: 50,
    rotation: 0,
    flipHorizontal: false,
    flipVertical: false,
    speed: 1,
    muted: false,
    volumePercent: 100,
    audioFadeSeconds: 0,
    colorPreset: 'normal',
    brightness: 0,
    contrast: 100,
    saturation: 100,
    overlayText: '',
    overlayPosition: 'bottom-left',
    overlaySize: 'md',
    overlayColor: 'white',
    overlayBg: true,
    outputFormat: overrides.waHdOptimize ? '1080p' : 'original',
    targetSizeMb: overrides.targetSizeMb,
    waHdOptimize: overrides.waHdOptimize,
    autoScale: !overrides.keepOriginalResolution,
    keepOriginalResolution: overrides.keepOriginalResolution,
    enhancePreset: overrides.enhancePreset ?? 'none',
    upscaleTarget: overrides.upscaleTarget ?? 'original',
  };
}

export function compressionSummary(
  targetSizeMb: number | null,
  waHdOptimize: boolean,
): string {
  const parts: string[] = [];
  if (waHdOptimize) parts.push('WhatsApp HD');
  if (targetSizeMb) parts.push(`${targetSizeMb} MB`);
  return parts.join(' · ');
}
