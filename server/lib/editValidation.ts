export type AspectRatioPreset = 'original' | '9:16' | '1:1' | '16:9';
export type FitMode = 'fill' | 'fit';
export type PadStyle = 'blur' | 'black';
export type RotationDegrees = 0 | 90 | 180 | 270;
export type PlaybackSpeed = 0.5 | 1 | 1.25 | 1.5 | 2;
export type OverlayPosition = 'bottom-left' | 'bottom-right' | 'top-center';
export type OverlaySize = 'sm' | 'md' | 'lg';
export type OverlayColor = 'white' | 'yellow' | 'black' | 'red';
export type ColorPreset = 'normal' | 'vivid' | 'warm' | 'bw';
export type EditOutputFormat = 'original' | '1080p' | '720p' | 'mp3' | 'gif' | 'webp';
export type AudioFadeSeconds = 0 | 0.5 | 1;
export type EnhancePreset = 'none' | 'natural' | 'vivid_sharp';
export type UpscaleTarget = 'original' | '720p' | '1080p';

export interface VideoEditOptions {
  startSeconds: number;
  endSeconds: number;
  aspectRatio: AspectRatioPreset;
  fitMode: FitMode;
  padStyle: PadStyle;
  cropFocusPercent: number;
  rotation: RotationDegrees;
  flipHorizontal: boolean;
  flipVertical: boolean;
  speed: PlaybackSpeed;
  muted: boolean;
  volumePercent: number;
  audioFadeSeconds: AudioFadeSeconds;
  colorPreset: ColorPreset;
  brightness: number;
  contrast: number;
  saturation: number;
  overlayText: string;
  overlayPosition: OverlayPosition;
  overlaySize: OverlaySize;
  overlayColor: OverlayColor;
  overlayBg: boolean;
  outputFormat: EditOutputFormat;
  /** Target ukuran akhir dalam MB; null = tanpa batas. */
  targetSizeMb: number | null;
  /** Optimasi kompatibilitas WhatsApp HD (H.264 High@4.1, AAC, 30fps). */
  waHdOptimize: boolean;
  /** Turunkan resolusi otomatis bila bitrate target terlalu rendah. */
  autoScale: boolean;
  /** Jangan downscale sama sekali (pertahankan resolusi asli). */
  keepOriginalResolution: boolean;
  /** Preset enhance kejernihan (denoise + unsharp + eq). */
  enhancePreset: EnhancePreset;
  /** Target upscale resolusi berdasarkan sisi pendek. */
  upscaleTarget: UpscaleTarget;
}

export interface ValidatedEditRequest {
  url: string;
  formatId?: string;
  edits: VideoEditOptions;
}

const ASPECT_RATIOS = new Set<AspectRatioPreset>(['original', '9:16', '1:1', '16:9']);
const FIT_MODES = new Set<FitMode>(['fill', 'fit']);
const PAD_STYLES = new Set<PadStyle>(['blur', 'black']);
const ROTATIONS = new Set<RotationDegrees>([0, 90, 180, 270]);
const SPEEDS = new Set<PlaybackSpeed>([0.5, 1, 1.25, 1.5, 2]);
const OVERLAY_POSITIONS = new Set<OverlayPosition>(['bottom-left', 'bottom-right', 'top-center']);
const OVERLAY_SIZES = new Set<OverlaySize>(['sm', 'md', 'lg']);
const OVERLAY_COLORS = new Set<OverlayColor>(['white', 'yellow', 'black', 'red']);
const COLOR_PRESETS = new Set<ColorPreset>(['normal', 'vivid', 'warm', 'bw']);
const OUTPUT_FORMATS = new Set<EditOutputFormat>([
  'original',
  '1080p',
  '720p',
  'mp3',
  'gif',
  'webp',
]);
const AUDIO_FADES = new Set<AudioFadeSeconds>([0, 0.5, 1]);
const ENHANCE_PRESETS = new Set<EnhancePreset>(['none', 'natural', 'vivid_sharp']);
const UPSCALE_TARGETS = new Set<UpscaleTarget>(['original', '720p', '1080p']);
const FORMAT_ID_PATTERN = /^[A-Za-z0-9_.+-]{1,80}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeOverlayText(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

export function validateEditRequestBody(
  body: unknown,
): { ok: true; data: ValidatedEditRequest } | { ok: false; error: string } {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'Payload edit tidak valid.' };
  }

  if (typeof body.url !== 'string' || body.url.trim().length === 0) {
    return { ok: false, error: 'Tautan video wajib disertakan.' };
  }

  let formatId: string | undefined;
  if (body.formatId !== undefined && body.formatId !== null && body.formatId !== '') {
    if (typeof body.formatId !== 'string' || !FORMAT_ID_PATTERN.test(body.formatId)) {
      return { ok: false, error: 'Format video yang dipilih tidak valid.' };
    }
    formatId = body.formatId;
  }

  if (!isPlainObject(body.edits)) {
    return { ok: false, error: 'Pengaturan edit tidak ditemukan.' };
  }

  const raw = body.edits;

  const startSeconds = raw.startSeconds;
  const endSeconds = raw.endSeconds;
  if (
    typeof startSeconds !== 'number' ||
    !Number.isFinite(startSeconds) ||
    startSeconds < 0 ||
    typeof endSeconds !== 'number' ||
    !Number.isFinite(endSeconds) ||
    endSeconds <= startSeconds
  ) {
    return {
      ok: false,
      error: 'Rentang waktu tidak valid. Waktu selesai harus lebih besar dari waktu mulai.',
    };
  }

  if (!ASPECT_RATIOS.has(raw.aspectRatio as AspectRatioPreset)) {
    return { ok: false, error: 'Preset rasio aspek tidak valid.' };
  }
  if (!FIT_MODES.has(raw.fitMode as FitMode)) {
    return { ok: false, error: 'Mode penyesuaian bingkai tidak valid.' };
  }
  const padStyle = raw.padStyle === undefined ? 'blur' : raw.padStyle;
  if (!PAD_STYLES.has(padStyle as PadStyle)) {
    return { ok: false, error: 'Gaya latar belakang padding tidak valid.' };
  }

  const cropFocusPercent = raw.cropFocusPercent === undefined ? 50 : raw.cropFocusPercent;
  if (
    typeof cropFocusPercent !== 'number' ||
    !Number.isFinite(cropFocusPercent) ||
    cropFocusPercent < 0 ||
    cropFocusPercent > 100
  ) {
    return { ok: false, error: 'Posisi fokus crop harus berada di antara 0 hingga 100.' };
  }

  if (!ROTATIONS.has(raw.rotation as RotationDegrees)) {
    return { ok: false, error: 'Nilai rotasi harus 0, 90, 180, atau 270 derajat.' };
  }
  if (typeof raw.flipHorizontal !== 'boolean' || typeof raw.flipVertical !== 'boolean') {
    return { ok: false, error: 'Pengaturan balik (flip) tidak valid.' };
  }
  if (!SPEEDS.has(raw.speed as PlaybackSpeed)) {
    return { ok: false, error: 'Kecepatan putar tidak valid.' };
  }
  if (typeof raw.muted !== 'boolean') {
    return { ok: false, error: 'Status bisukan audio tidak valid.' };
  }

  const volumePercent = raw.volumePercent;
  if (
    typeof volumePercent !== 'number' ||
    !Number.isFinite(volumePercent) ||
    volumePercent < 0 ||
    volumePercent > 200
  ) {
    return { ok: false, error: 'Volume harus berada di antara 0% hingga 200%.' };
  }

  const audioFadeSeconds = raw.audioFadeSeconds === undefined ? 0 : raw.audioFadeSeconds;
  if (!AUDIO_FADES.has(audioFadeSeconds as AudioFadeSeconds)) {
    return { ok: false, error: 'Durasi fade audio tidak valid.' };
  }

  const colorPreset = raw.colorPreset === undefined ? 'normal' : raw.colorPreset;
  if (!COLOR_PRESETS.has(colorPreset as ColorPreset)) {
    return { ok: false, error: 'Preset warna tidak valid.' };
  }

  const brightness = raw.brightness === undefined ? 0 : raw.brightness;
  if (
    typeof brightness !== 'number' ||
    !Number.isFinite(brightness) ||
    brightness < -50 ||
    brightness > 50
  ) {
    return { ok: false, error: 'Kecerahan harus berada di antara -50 hingga 50.' };
  }

  const contrast = raw.contrast === undefined ? 100 : raw.contrast;
  if (
    typeof contrast !== 'number' ||
    !Number.isFinite(contrast) ||
    contrast < 50 ||
    contrast > 150
  ) {
    return { ok: false, error: 'Kontras harus berada di antara 50 hingga 150.' };
  }

  const saturation = raw.saturation === undefined ? 100 : raw.saturation;
  if (
    typeof saturation !== 'number' ||
    !Number.isFinite(saturation) ||
    saturation < 0 ||
    saturation > 200
  ) {
    return { ok: false, error: 'Saturasi harus berada di antara 0 hingga 200.' };
  }

  const overlayTextRaw = raw.overlayText === undefined ? '' : raw.overlayText;
  if (typeof overlayTextRaw !== 'string') {
    return { ok: false, error: 'Teks overlay tidak valid.' };
  }
  if (!OVERLAY_POSITIONS.has(raw.overlayPosition as OverlayPosition)) {
    return { ok: false, error: 'Posisi teks overlay tidak valid.' };
  }
  if (!OVERLAY_SIZES.has(raw.overlaySize as OverlaySize)) {
    return { ok: false, error: 'Ukuran teks overlay tidak valid.' };
  }

  const overlayColor = raw.overlayColor === undefined ? 'white' : raw.overlayColor;
  if (!OVERLAY_COLORS.has(overlayColor as OverlayColor)) {
    return { ok: false, error: 'Warna teks overlay tidak valid.' };
  }

  const overlayBg = raw.overlayBg === undefined ? true : raw.overlayBg;
  if (typeof overlayBg !== 'boolean') {
    return { ok: false, error: 'Pengaturan latar teks overlay tidak valid.' };
  }

  const outputFormat = raw.outputFormat === undefined ? 'original' : raw.outputFormat;
  if (!OUTPUT_FORMATS.has(outputFormat as EditOutputFormat)) {
    return { ok: false, error: 'Format output tidak valid.' };
  }

  // Target ukuran bebas (MB). Tidak ada batas maksimal artifisial; hanya
  // angka positif yang masuk akal agar ffmpeg tidak diminta nilai mustahil.
  let targetSizeMb: number | null = null;
  if (raw.targetSizeMb !== undefined && raw.targetSizeMb !== null && raw.targetSizeMb !== '') {
    if (
      typeof raw.targetSizeMb !== 'number' ||
      !Number.isFinite(raw.targetSizeMb) ||
      raw.targetSizeMb < 1
    ) {
      return { ok: false, error: 'Target ukuran file minimal 1 MB.' };
    }
    targetSizeMb = Math.round(raw.targetSizeMb * 10) / 10;
  } else if (raw.targetSizeMb === '' || raw.targetSizeMb === null) {
    targetSizeMb = null;
  }

  const waHdOptimize = raw.waHdOptimize === undefined ? false : raw.waHdOptimize;
  if (typeof waHdOptimize !== 'boolean') {
    return { ok: false, error: 'Pengaturan optimasi WhatsApp tidak valid.' };
  }

  const autoScale = raw.autoScale === undefined ? true : raw.autoScale;
  if (typeof autoScale !== 'boolean') {
    return { ok: false, error: 'Pengaturan auto-scale tidak valid.' };
  }

  const keepOriginalResolution =
    raw.keepOriginalResolution === undefined ? false : raw.keepOriginalResolution;
  if (typeof keepOriginalResolution !== 'boolean') {
    return { ok: false, error: 'Pengaturan resolusi asli tidak valid.' };
  }

  const enhancePreset = raw.enhancePreset === undefined ? 'none' : raw.enhancePreset;
  if (!ENHANCE_PRESETS.has(enhancePreset as EnhancePreset)) {
    return { ok: false, error: 'Preset enhance tidak valid.' };
  }

  const upscaleTarget = raw.upscaleTarget === undefined ? 'original' : raw.upscaleTarget;
  if (!UPSCALE_TARGETS.has(upscaleTarget as UpscaleTarget)) {
    return { ok: false, error: 'Target upscale tidak valid.' };
  }

  return {
    ok: true,
    data: {
      url: body.url,
      formatId,
      edits: {
        startSeconds: Number(startSeconds.toFixed(3)),
        endSeconds: Number(endSeconds.toFixed(3)),
        aspectRatio: raw.aspectRatio as AspectRatioPreset,
        fitMode: raw.fitMode as FitMode,
        padStyle: padStyle as PadStyle,
        cropFocusPercent: Math.round(cropFocusPercent),
        rotation: raw.rotation as RotationDegrees,
        flipHorizontal: raw.flipHorizontal,
        flipVertical: raw.flipVertical,
        speed: raw.speed as PlaybackSpeed,
        muted: raw.muted,
        volumePercent: Math.round(volumePercent),
        audioFadeSeconds: audioFadeSeconds as AudioFadeSeconds,
        colorPreset: colorPreset as ColorPreset,
        brightness: Math.round(brightness),
        contrast: Math.round(contrast),
        saturation: Math.round(saturation),
        overlayText: sanitizeOverlayText(overlayTextRaw),
        overlayPosition: raw.overlayPosition as OverlayPosition,
        overlaySize: raw.overlaySize as OverlaySize,
        overlayColor: overlayColor as OverlayColor,
        overlayBg,
        outputFormat: outputFormat as EditOutputFormat,
        targetSizeMb,
        waHdOptimize,
        autoScale,
        keepOriginalResolution,
        enhancePreset: enhancePreset as EnhancePreset,
        upscaleTarget: upscaleTarget as UpscaleTarget,
      },
    },
  };
}
