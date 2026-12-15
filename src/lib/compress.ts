import type { MediaInspectResult, VideoEditOptions } from './types';

export interface CompressionEstimate {
  totalKbps: number;
  audioKbps: number;
  videoKbps: number;
  level: 'sharp' | 'good' | 'low';
  /** Pesan peringatan bila target terlalu kecil untuk durasi video. */
  warning: string | null;
}

/**
 * Estimasi kasar bitrate dari target ukuran. Rumus disamakan dengan backend
 * (margin container 7%) agar angka di UI tidak menyesatkan.
 */
export function estimateCompression(
  durationSeconds: number,
  targetSizeMb: number | null,
  options: { muted?: boolean; waHdOptimize?: boolean } = {},
): CompressionEstimate | null {
  if (!targetSizeMb || targetSizeMb <= 0) return null;

  const duration = Math.max(1, durationSeconds);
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
  const level: CompressionEstimate['level'] =
    videoKbps >= 1800 ? 'sharp' : videoKbps >= 900 ? 'good' : 'low';

  let warning: string | null = null;
  if (videoKbps < 450) {
    warning =
      'Target terlalu kecil untuk durasi ini. Resolusi otomatis diturunkan (720p/480p) agar tidak pecah.';
  } else if (totalKbps < 200) {
    warning = 'Target sangat kecil; kualitas video akan rendah.';
  }

  return { totalKbps, audioKbps, videoKbps, level, warning };
}

export function formatKbps(kbps: number): string {
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(2)} Mbps`;
  return `${Math.round(kbps)} kbps`;
}

/**
 * Bangun opsi edit default untuk kompres cepat dari kartu hasil.
 */
export function createCompressEdits(
  result: MediaInspectResult,
  _formatId: string | undefined,
  overrides: Pick<VideoEditOptions, 'targetSizeMb' | 'waHdOptimize' | 'autoScale'>,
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
    autoScale: overrides.autoScale,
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
