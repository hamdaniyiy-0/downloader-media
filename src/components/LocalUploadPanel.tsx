import { useEffect, useRef, useState } from 'react';
import { compressImage, type ImageAspect } from '../lib/imageCompress';
import { createCompressEdits } from '../lib/compress';
import {
  deleteLocalSession,
  localPreviewUrl,
  LOCAL_VIDEO_ACCEPT,
  MAX_LOCAL_VIDEO_BYTES,
  processLocalSession,
  processLocalUpload,
  uploadLocalVideo,
  validateLocalVideoFile,
  type LocalSessionInfo,
} from '../lib/local';
import type { DownloadUiState, MediaInspectResult, VideoEditOptions } from '../lib/types';
import { formatBytes } from '../lib/format';
import { CompressSettings } from './CompressSettings';
import { ShareResultCard } from './ShareResultCard';
import { VideoEditorPanel } from './VideoEditorPanel';

const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp';

const IMAGE_ASPECTS: Array<{ value: ImageAspect; label: string }> = [
  { value: 'original', label: 'Asli' },
  { value: '9:16', label: '9:16 Status' },
  { value: '1:1', label: '1:1' },
  { value: '16:9', label: '16:9' },
];

const IMAGE_SIZE_PRESETS = [
  { bytes: 200 * 1024, label: '200 KB' },
  { bytes: 500 * 1024, label: '500 KB' },
  { bytes: 1024 * 1024, label: '1 MB' },
  { bytes: 2 * 1024 * 1024, label: '2 MB' },
  { bytes: 5 * 1024 * 1024, label: '5 MB' },
];

interface ImageResult {
  url: string;
  file: File;
  width: number;
  height: number;
  quality: number;
}

interface VideoResult {
  url: string;
  file: File;
  size: number;
  actualBitrateKbps?: number;
  outputResolution?: string;
  sourceResolution?: string;
}

export function LocalUploadPanel() {
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<'image' | 'video' | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const [imageAspect, setImageAspect] = useState<ImageAspect>('original');
  const [imageWa, setImageWa] = useState(true);
  const [imageSizeValue, setImageSizeValue] = useState('500');
  const [imageSizeUnit, setImageSizeUnit] = useState<'KB' | 'MB'>('KB');
  const [imageBusy, setImageBusy] = useState(false);
  const [imageResult, setImageResult] = useState<ImageResult | null>(null);

  const [videoMeta, setVideoMeta] = useState<{ duration: number; width: number; height: number } | null>(
    null,
  );
  const [videoWa, setVideoWa] = useState(true);
  const [videoTargetMb, setVideoTargetMb] = useState<number | null>(null);
  const [videoKeepOriginal, setVideoKeepOriginal] = useState(false);
  const [videoEnhancePreset, setVideoEnhancePreset] =
    useState<VideoEditOptions['enhancePreset']>('none');
  const [videoUpscaleTarget, setVideoUpscaleTarget] =
    useState<VideoEditOptions['upscaleTarget']>('original');
  const [videoBusy, setVideoBusy] = useState(false);
  const [videoProgress, setVideoProgress] = useState(0);
  const [videoStage, setVideoStage] = useState<string | null>(null);
  const [videoResult, setVideoResult] = useState<VideoResult | null>(null);

  const [editorSession, setEditorSession] = useState<LocalSessionInfo | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorProgress, setEditorProgress] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const editorSessionRef = useRef<LocalSessionInfo | null>(null);

  useEffect(() => {
    editorSessionRef.current = editorSession;
  }, [editorSession]);

  // Bersihkan object URL & sesi server saat komponen dilepas.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (editorSessionRef.current) {
        deleteLocalSession(editorSessionRef.current.id);
      }
    };
  }, []);

  useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  useEffect(() => {
    if (!imageResult?.url) return;
    const url = imageResult.url;
    return () => URL.revokeObjectURL(url);
  }, [imageResult?.url]);

  useEffect(() => {
    if (!videoResult?.url) return;
    const url = videoResult.url;
    return () => URL.revokeObjectURL(url);
  }, [videoResult?.url]);

  // Metadata video dibaca langsung di browser.
  useEffect(() => {
    if (!previewUrl || kind !== 'video' || !file) {
      setVideoMeta(null);
      return;
    }
    const element = document.createElement('video');
    element.preload = 'metadata';
    element.src = previewUrl;
    const onLoaded = () => {
      setVideoMeta({
        duration: Number.isFinite(element.duration) ? element.duration : 0,
        width: element.videoWidth || 0,
        height: element.videoHeight || 0,
      });
    };
    element.addEventListener('loadedmetadata', onLoaded);
    element.addEventListener('error', () => setVideoMeta(null));
    element.load();
    return () => {
      element.removeEventListener('loadedmetadata', onLoaded);
      element.removeAttribute('src');
      element.load();
    };
  }, [previewUrl, kind, file]);

  const resetResults = () => {
    setImageResult(null);
    setVideoResult(null);
    setError(null);
    setVideoProgress(0);
    setVideoStage(null);
    setEditorOpen(false);
  };

  const acceptFile = (nextFile: File | null) => {
    if (!nextFile) return;
    const isImage = /^image\//i.test(nextFile.type) || /\.(jpe?g|png|webp)$/i.test(nextFile.name);
    const isVideo = /^video\//i.test(nextFile.type) || /\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(nextFile.name);

    if (!isImage && !isVideo) {
      setError('File tidak didukung. Gunakan gambar JPG/PNG/WEBP atau video MP4/MOV/WEBM/MKV.');
      return;
    }

    if (isVideo) {
      const validation = validateLocalVideoFile(nextFile);
      if (validation) {
        setError(validation);
        return;
      }
    }

    abortRef.current?.abort();
    abortRef.current = null;
    if (editorSessionRef.current) {
      deleteLocalSession(editorSessionRef.current.id);
      editorSessionRef.current = null;
    }
    setEditorSession(null);

    setFile(nextFile);
    setKind(isImage ? 'image' : 'video');
    setPreviewUrl(URL.createObjectURL(nextFile));
    resetResults();
  };

  const imageTargetBytes = (() => {
    const parsed = Number(imageSizeValue.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return Math.round(parsed * (imageSizeUnit === 'MB' ? 1024 * 1024 : 1024));
  })();

  const handleCompressImage = async () => {
    if (!file || kind !== 'image') return;
    setImageBusy(true);
    setError(null);
    setImageResult(null);
    try {
      const result = await compressImage({
        file,
        targetBytes: imageTargetBytes,
        aspect: imageAspect,
        waHd: imageWa,
      });
      const base = file.name.replace(/\.[^.]+$/, '') || 'foto';
      const outFile = new File([result.blob], `${base}.jpg`, { type: 'image/jpeg' });
      setImageResult({
        url: URL.createObjectURL(result.blob),
        file: outFile,
        width: result.width,
        height: result.height,
        quality: result.quality,
      });
    } catch (compressionError) {
      setError(
        compressionError instanceof Error ? compressionError.message : 'Gagal mengompres gambar.',
      );
    } finally {
      setImageBusy(false);
    }
  };

  const buildVideoEdits = (): VideoEditOptions => {
    const duration = videoMeta && videoMeta.duration > 0 ? Math.ceil(videoMeta.duration) : 86_400;
    const pseudo = {
      durationSeconds: duration,
    } as MediaInspectResult;
    return createCompressEdits(pseudo, undefined, {
      targetSizeMb: videoTargetMb,
      waHdOptimize: videoWa,
      keepOriginalResolution: videoKeepOriginal,
      enhancePreset: videoEnhancePreset,
      upscaleTarget: videoUpscaleTarget,
    });
  };

  const sourceResolutionLabel = videoMeta
    ? `${Math.min(videoMeta.width, videoMeta.height)}p`
    : undefined;

  const startVideoOperation = (label: string) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setVideoBusy(true);
    setError(null);
    setVideoResult(null);
    setVideoProgress(0);
    setVideoStage(label);
    return controller;
  };

  const handleCompressVideo = async () => {
    if (!file || kind !== 'video') return;
    const controller = startVideoOperation('Mengunggah video…');
    try {
      const result = await processLocalUpload(file, buildVideoEdits(), {
        signal: controller.signal,
        onUploadProgress: (percent) => {
          setVideoProgress(percent);
          if (percent >= 99) setVideoStage('Memproses kompresi di server…');
        },
      });
      const outFile = new File([result.blob], result.filename, {
        type: result.blob.type || 'video/mp4',
      });
      setVideoResult({
        url: URL.createObjectURL(result.blob),
        file: outFile,
        size: result.blob.size,
        actualBitrateKbps: result.meta?.actualBitrateKbps,
        outputResolution: result.meta?.outputResolution,
        sourceResolution: result.meta?.sourceResolution,
      });
      setVideoStage(null);
    } catch (processError) {
      if (!(processError instanceof DOMException && processError.name === 'AbortError')) {
        setError(processError instanceof Error ? processError.message : 'Gagal memproses video.');
      }
    } finally {
      setVideoBusy(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const handleOpenEditor = async () => {
    if (!file || kind !== 'video') return;
    if (editorSession) {
      setEditorOpen((prev) => !prev);
      return;
    }
    const controller = startVideoOperation('Mengunggah video untuk editor…');
    try {
      const session = await uploadLocalVideo(file, {
        signal: controller.signal,
        onUploadProgress: (percent) => {
          setVideoProgress(percent);
          if (percent >= 99) setVideoStage('Membaca metadata video…');
        },
      });
      editorSessionRef.current = session;
      setEditorSession(session);
      setEditorOpen(true);
      setVideoStage(null);
    } catch (uploadError) {
      if (!(uploadError instanceof DOMException && uploadError.name === 'AbortError')) {
        setError(uploadError instanceof Error ? uploadError.message : 'Gagal mengunggah video.');
      }
    } finally {
      setVideoBusy(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const handleApplyEditor = async (edits: VideoEditOptions) => {
    if (!editorSession) return;

    let controller = abortRef.current;
    if (!controller) {
      controller = new AbortController();
      abortRef.current = controller;
    }
    setEditorBusy(true);
    setEditorProgress(0);
    setError(null);
    setVideoStage('Memproses di server…');

    try {
      const result = await processLocalSession(editorSession.id, edits, controller.signal);
      const outFile = new File([result.blob], result.filename, {
        type: result.blob.type || 'video/mp4',
      });
      const previous = videoResult?.url;
      if (previous) URL.revokeObjectURL(previous);
      setVideoResult({
        url: URL.createObjectURL(result.blob),
        file: outFile,
        size: result.blob.size,
        actualBitrateKbps: result.meta?.actualBitrateKbps,
        outputResolution: result.meta?.outputResolution,
        sourceResolution: result.meta?.sourceResolution,
      });
      deleteLocalSession(editorSession.id);
      editorSessionRef.current = null;
      setEditorSession(null);
      setEditorOpen(false);
      setVideoStage(null);
    } catch (processError) {
      if (!(processError instanceof DOMException && processError.name === 'AbortError')) {
        setError(processError instanceof Error ? processError.message : 'Gagal memproses video.');
      }
    } finally {
      setEditorBusy(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const handleCancelEditor = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setEditorBusy(false);
    setEditorProgress(0);
    setVideoStage(null);
  };

  const editorDownloadState: DownloadUiState = editorBusy
    ? { status: 'downloading', mode: 'edited', stage: 'processing', progress: editorProgress }
    : { status: 'idle' };

  const editorResult: MediaInspectResult | null = editorSession
    ? {
        id: editorSession.id,
        sourceUrl: `local://${editorSession.id}`,
        platform: 'youtube',
        title: editorSession.originalName,
        author: 'Video lokal',
        durationSeconds: editorSession.durationSeconds,
        thumbnailUrl: '',
        recommendedFormat: {
          type: 'video',
          formatId: 'local',
          label: 'Video Lokal',
          resolution: `${editorSession.width}x${editorSession.height}`,
          ext: 'mp4',
          approxSizeBytes: file?.size ?? 0,
        },
        availableFormats: [],
      }
    : null;

  const savingsPercent =
    imageResult && file && file.size > 0
      ? Math.max(0, Math.round((1 - imageResult.file.size / file.size) * 100))
      : 0;

  return (
    <div className="space-y-3">
      <div
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          acceptFile(event.dataTransfer.files?.[0] ?? null);
        }}
        className={`cursor-pointer rounded-xl border-2 border-dashed px-5 py-7 transition-colors sm:px-6 sm:py-8 ${
          dragging
            ? 'border-[var(--accent)] bg-[var(--accent)]/5'
            : 'border-[var(--border)] bg-[var(--background)]/50 hover:border-[var(--accent)]/60 hover:bg-[var(--surface-hover)]/60'
        }`}
      >
        <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:items-center sm:justify-between sm:text-left">
          <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start sm:gap-3.5">
            <div
              aria-hidden="true"
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--accent)] sm:h-11 sm:w-11"
            >
              <svg
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
            </div>
            <div>
              <p className="text-sm font-semibold text-[var(--text-primary)] sm:text-[15px]">
                Pilih atau drag &amp; drop video/foto dari Galeri HP atau PC
              </p>
              <p className="mt-1 text-xs leading-5 text-[var(--text-secondary)]">
                Foto JPG/PNG/WEBP dikompres instan di browser. Video MP4/MOV/WEBM/MKV diproses di
                server (maks. {Math.round(MAX_LOCAL_VIDEO_BYTES / (1024 * 1024))} MB).
              </p>
              <p className="mt-1.5 text-[11px] font-medium text-[var(--accent)]">
                Mendukung Kompres Bebas Ukuran, Enhance HD 1080p, dan Share Status WA
              </p>
            </div>
          </div>
          <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
            <input
              ref={inputRef}
              type="file"
              accept={`${IMAGE_ACCEPT},${LOCAL_VIDEO_ACCEPT}`}
              className="hidden"
              onChange={(event) => {
                acceptFile(event.target.files?.[0] ?? null);
                event.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                inputRef.current?.click();
              }}
              className="btn-primary min-h-[44px] w-full whitespace-nowrap px-4 text-sm sm:h-10 sm:min-h-0 sm:w-auto"
            >
              Pilih File
            </button>
            {file ? (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  abortRef.current?.abort();
                  abortRef.current = null;
                  if (editorSessionRef.current) {
                    deleteLocalSession(editorSessionRef.current.id);
                    editorSessionRef.current = null;
                  }
                  setFile(null);
                  setKind(null);
                  setPreviewUrl(null);
                  setEditorSession(null);
                  resetResults();
                }}
                className="btn-outline min-h-[44px] w-full whitespace-nowrap text-sm sm:h-10 sm:min-h-0 sm:w-auto"
              >
                Ganti
              </button>
            ) : null}
          </div>
        </div>
        {file ? (
          <p className="mono mt-2 truncate text-[11px] text-[var(--text-secondary)]">
            {file.name} · {formatBytes(file.size)}
            {kind === 'video' && videoMeta
              ? ` · ${videoMeta.width}×${videoMeta.height} · ${Math.round(videoMeta.duration)} dtk`
              : ''}
          </p>
        ) : null}
      </div>

      {error ? (
        <p className="rounded-md border border-[var(--danger)] px-3 py-2 text-xs text-[var(--danger)]">
          {error}
        </p>
      ) : null}

      {file && kind === 'image' ? (
        <div className="surface-card space-y-3 p-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_240px]">
            <div className="overflow-hidden rounded-md border border-[var(--border)] bg-[var(--background)]">
              <img
                src={imageResult?.url || previewUrl || ''}
                alt="Pratinjau gambar"
                className="max-h-64 w-full object-contain"
              />
            </div>
            <div className="space-y-3">
              <label className="flex cursor-pointer items-start gap-2 text-xs text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={imageWa}
                  onChange={(event) => setImageWa(event.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)]"
                />
                <span>
                  <span className="font-medium text-[var(--text-primary)]">
                    WhatsApp HD Optimal
                  </span>{' '}
                  — JPEG bersih, sisi terpanjang maks 2560px.
                </span>
              </label>

              <div>
                <span className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
                  Rasio Crop
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {IMAGE_ASPECTS.map((aspect) => (
                    <button
                      key={aspect.value}
                      type="button"
                      onClick={() => setImageAspect(aspect.value)}
                      className={`h-7 rounded-md border px-2 text-[11px] font-medium ${
                        imageAspect === aspect.value
                          ? 'border-[var(--accent)] text-[var(--accent)]'
                          : 'border-[var(--border)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {aspect.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
                  Target Ukuran (bebas)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {IMAGE_SIZE_PRESETS.map((preset) => {
                    const active =
                      imageTargetBytes !== null && Math.abs(imageTargetBytes - preset.bytes) < 1024;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setImageSizeUnit('KB');
                          setImageSizeValue(String(Math.round(preset.bytes / 1024)));
                        }}
                        className={`h-7 rounded-md border px-2 text-[11px] font-medium ${
                          active
                            ? 'border-[var(--accent)] text-[var(--accent)]'
                            : 'border-[var(--border)] text-[var(--text-secondary)]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-1.5 flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={imageSizeValue}
                    onChange={(event) => setImageSizeValue(event.target.value)}
                    className="h-8 w-24 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-right text-xs text-[var(--text-primary)] tabular-nums"
                  />
                  <select
                    value={imageSizeUnit}
                    onChange={(event) => setImageSizeUnit(event.target.value as 'KB' | 'MB')}
                    className="select-control h-8 w-20 text-xs"
                  >
                    <option value="KB">KB</option>
                    <option value="MB">MB</option>
                  </select>
                  <span className="text-[11px] text-[var(--text-secondary)]">tanpa batas kaku</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleCompressImage()}
                disabled={imageBusy}
                className="btn-primary min-h-[44px] w-full text-sm sm:h-10 sm:min-h-0"
              >
                {imageBusy ? 'Mengompres…' : 'Kompres Gambar'}
              </button>
            </div>
          </div>

          {imageResult ? (
            <div className="space-y-2">
              <p className="mono text-[11px] text-[var(--text-secondary)]">
                Asli {formatBytes(file.size)} → hasil {formatBytes(imageResult.file.size)}
                {savingsPercent > 0 ? ` · hemat ${savingsPercent}%` : ''} ·{' '}
                {imageResult.width}×{imageResult.height} · kualitas{' '}
                {Math.round(imageResult.quality * 100)}%
              </p>
              <ShareResultCard
                file={imageResult.file}
                downloadUrl={imageResult.url}
                title={file.name}
                filename={imageResult.file.name}
                originalSizeBytes={file.size}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {file && kind === 'video' ? (
        <>
          <div className="surface-card space-y-3 p-4">
            <div className="overflow-hidden rounded-md border border-[var(--border)] bg-black">
              <video
                src={previewUrl || undefined}
                controls
                preload="metadata"
                playsInline
                className="max-h-72 w-full object-contain"
              />
            </div>
            {videoMeta ? null : (
              <p className="text-[11px] text-[var(--text-secondary)]">
                Metadata video belum terbaca di browser. Kompres cepat tetap memakai metadata dari
                server.
              </p>
            )}

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                Kompres &amp; Optimasi WhatsApp
              </span>
              <span className="mono text-[11px] text-[var(--text-secondary)]">
                {videoMeta ? `${Math.round(videoMeta.duration)} dtk` : '—'}
              </span>
            </div>
            <CompressSettings
              idPrefix="local-video"
              targetSizeMb={videoTargetMb}
              waHdOptimize={videoWa}
              keepOriginalResolution={videoKeepOriginal}
              enhancePreset={videoEnhancePreset}
              upscaleTarget={videoUpscaleTarget}
              durationSeconds={videoMeta?.duration ?? 0}
              disabled={videoBusy}
              onChange={(patch) => {
                if (patch.targetSizeMb !== undefined) setVideoTargetMb(patch.targetSizeMb);
                if (patch.waHdOptimize !== undefined) setVideoWa(patch.waHdOptimize);
                if (patch.keepOriginalResolution !== undefined) {
                  setVideoKeepOriginal(patch.keepOriginalResolution);
                }
                if (patch.enhancePreset !== undefined) {
                  setVideoEnhancePreset(patch.enhancePreset);
                }
                if (patch.upscaleTarget !== undefined) {
                  setVideoUpscaleTarget(patch.upscaleTarget);
                }
              }}
            />

            {videoStage ? (
              <div className="space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]">
                  <div
                    className="h-full bg-[var(--accent)] transition-all duration-200"
                    style={{ width: `${Math.max(4, videoProgress)}%` }}
                  />
                </div>
                <p className="mono text-[11px] text-[var(--text-secondary)]">{videoStage}</p>
              </div>
            ) : null}

            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={() => void handleCompressVideo()}
                disabled={videoBusy || !file}
                className="btn-primary min-h-[44px] w-full text-sm sm:h-10 sm:min-h-0 sm:flex-1"
              >
                {videoBusy && !editorOpen ? 'Memproses…' : 'Kompres Cepat'}
              </button>
              <button
                type="button"
                onClick={() => void handleOpenEditor()}
                disabled={videoBusy || !file}
                className="btn-outline min-h-[44px] w-full text-sm sm:h-10 sm:min-h-0 sm:flex-1"
              >
                {editorOpen ? 'Tutup Editor' : 'Buka di Video Editor'}
              </button>
            </div>
          </div>

          {videoResult ? (
            <ShareResultCard
              file={videoResult.file}
              downloadUrl={videoResult.url}
              title={videoResult.file.name}
              filename={videoResult.file.name}
              originalSizeBytes={file?.size}
              outputResolution={videoResult.outputResolution}
              outputBitrateKbps={videoResult.actualBitrateKbps}
              sourceResolution={videoResult.sourceResolution ?? sourceResolutionLabel}
            />
          ) : null}

          {editorOpen && editorResult ? (
            <VideoEditorPanel
              result={editorResult}
              downloadState={editorDownloadState}
              previewSrcOverride={localPreviewUrl(editorSession!)}
              onApplyAndDownload={(edits) => void handleApplyEditor(edits)}
              onCancelDownload={handleCancelEditor}
              onClose={() => {
                setEditorOpen(false);
                if (editorSessionRef.current) {
                  deleteLocalSession(editorSessionRef.current.id);
                  editorSessionRef.current = null;
                }
                setEditorSession(null);
              }}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
