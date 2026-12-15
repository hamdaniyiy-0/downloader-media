export type Platform = 'youtube' | 'youtube-music' | 'tiktok' | 'instagram' | 'spotify';

export interface VideoFormat {
  type: 'video';
  formatId: string;
  label: string;
  resolution: string;
  ext: 'mp4';
  approxSizeBytes: number;
}

export interface AudioFormat {
  type: 'audio';
  formatId: 'mp3-320';
  label: 'MP3 320kbps';
  resolution: 'Audio';
  ext: 'mp3';
  approxSizeBytes: number;
}

export type MediaFormat = VideoFormat | AudioFormat;

export interface MediaInspectResult {
  id: string;
  sourceUrl: string;
  platform: Platform;
  title: string;
  author: string;
  durationSeconds: number;
  thumbnailUrl: string;
  previewUrl?: string;
  mediaType?: 'video' | 'images' | 'audio';
  images?: string[];
  audioUrl?: string;
  album?: string;
  warning?: string;
  recommendedFormat: MediaFormat;
  availableFormats: MediaFormat[];
}

export interface PlaylistItem {
  id: string;
  url: string;
  title: string;
  author: string;
  durationSeconds: number;
  thumbnailUrl: string;
}

export interface PlaylistResult {
  platform: Platform;
  title: string;
  sourceUrl: string;
  items: PlaylistItem[];
}

export type QueueStatus = 'pending' | 'inspecting' | 'downloading' | 'done' | 'failed';

export interface QueueItem {
  id: string;
  url: string;
  status: QueueStatus;
  title?: string;
  author?: string;
  platform?: Platform;
  formatLabel?: string;
  error?: string;
  result?: MediaInspectResult;
}

export interface DownloadHistoryItem {
  id: string;
  sourceUrl: string;
  platform: Platform;
  title: string;
  author: string;
  thumbnailUrl: string;
  formatLabel: string;
  fileSizeLabel: string;
  downloadedAt: string;
}

export interface WorkspacePreferences {
  autoDownloadHd: boolean;
  autoPasteOnFocus: boolean;
}

export type EditProgressStage = 'preparing' | 'processing' | 'downloading';

export interface DownloadUiState {
  status: 'idle' | 'downloading' | 'done' | 'failed';
  mode?: 'hd' | 'mp3' | 'edited';
  stage?: EditProgressStage;
  progress?: number;
  error?: string;
  downloadUrl?: string;
  filename?: string;
  manualSaveRequired?: boolean;
  /** File hasil export (untuk navigator.share) bila mode edited. */
  shareFile?: File;
  /** Ukuran byte file hasil, untuk label kartu selesai. */
  fileSizeBytes?: number;
  /** Bitrate aktual hasil encode (kbps), dari header respons server. */
  outputBitrateKbps?: number;
  /** Label resolusi hasil, mis. "1080p". */
  outputResolution?: string;
  /** Label resolusi sumber sebelum diproses, mis. "480p". */
  sourceResolution?: string;
  /** Ukuran file sumber sebelum dikompres (bila diketahui). */
  originalSizeBytes?: number;
}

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
  targetSizeMb: number | null;
  waHdOptimize: boolean;
  autoScale: boolean;
  keepOriginalResolution: boolean;
  enhancePreset: EnhancePreset;
  upscaleTarget: UpscaleTarget;
}
