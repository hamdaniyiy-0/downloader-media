import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AspectRatioPreset,
  EditOutputFormat,
  OverlayPosition,
  OverlaySize,
  VideoEditOptions,
} from './editValidation.js';
import { MediaError } from './ytdlp.js';

const execFileAsync = promisify(execFile);

const FFMPEG_TIMEOUT_MS = Number(process.env.MEDIAVAULT_EDIT_TIMEOUT_MS || 360_000);
const MAX_STDERR_BYTES = 128 * 1024;

export interface MediaProbe {
  durationSeconds: number;
  width: number;
  height: number;
  fps: number;
}

function parseFrameRate(raw: string | undefined): number {
  if (!raw) return 0;
  const [num, den] = raw.split('/');
  const n = Number(num);
  const d = den === undefined ? 1 : Number(den);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d <= 0 || n <= 0) return 0;
  return Math.round((n / d) * 100) / 100;
}

/** Baca durasi, resolusi, dan fps asli langsung dari file input via ffprobe. */
export async function probeMediaFile(filePath: string, signal?: AbortSignal): Promise<MediaProbe> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,avg_frame_rate,r_frame_rate:format=duration',
        '-of',
        'json',
        filePath,
      ],
      { timeout: 15_000, maxBuffer: 1024 * 1024, signal },
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        width?: number;
        height?: number;
        avg_frame_rate?: string;
        r_frame_rate?: string;
      }>;
      format?: { duration?: string };
    };
    const stream = parsed.streams?.[0];
    const duration = Number.parseFloat(parsed.format?.duration ?? '0');
    const fps =
      parseFrameRate(stream?.avg_frame_rate) || parseFrameRate(stream?.r_frame_rate);
    return {
      durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : 0,
      width: Math.round(Number(stream?.width) || 0),
      height: Math.round(Number(stream?.height) || 0),
      fps,
    };
  } catch {
    return { durationSeconds: 0, width: 0, height: 0, fps: 0 };
  }
}

const OVERLAY_FONT_SIZE: Record<OverlaySize, number> = {
  sm: 22,
  md: 30,
  lg: 40,
};

const FONT_CANDIDATES = [
  'C:/Windows/Fonts/segoeui.ttf',
  'C:/Windows/Fonts/arial.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/System/Library/Fonts/Helvetica.ttc',
];

function resolveDrawtextFontOption(): string {
  for (const candidate of FONT_CANDIDATES) {
    if (existsSync(candidate)) {
      const escapedPath = candidate.replace(/:/g, '\\:');
      return `fontfile='${escapedPath}':`;
    }
  }
  return '';
}

function escapeDrawtext(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/'/g, '\u2019')
    .replace(/:/g, '\\:')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function overlayPositionExpr(position: OverlayPosition): string {
  switch (position) {
    case 'bottom-left':
      return 'x=24:y=h-th-24';
    case 'bottom-right':
      return 'x=w-tw-24:y=h-th-24';
    case 'top-center':
      return 'x=(w-tw)/2:y=24';
  }
}

function resolveAspectDimensions(
  aspectRatio: Exclude<AspectRatioPreset, 'original'>,
  outputFormat: EditOutputFormat,
): { width: number; height: number } {
  const is1080 = outputFormat === '1080p';
  const is720 = outputFormat === '720p';
  switch (aspectRatio) {
    case '9:16':
      return is1080 ? { width: 1080, height: 1920 } : { width: 720, height: 1280 };
    case '1:1':
      return is720 ? { width: 720, height: 720 } : { width: 1080, height: 1080 };
    case '16:9':
      return is1080 ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };
  }
}

export interface CompressionBudget {
  totalKbps: number;
  audioKbps: number;
  videoKbps: number;
  maxrateKbps: number;
  bufsizeKbps: number;
}

/**
 * Hitung anggaran bitrate dari target ukuran file. Durasi yang dipakai adalah
 * durasi efektif (setelah trim & speed), sesuai output ffmpeg.
 */
export function computeCompressionBudget(
  edits: VideoEditOptions,
  effectiveDurationSeconds: number,
): CompressionBudget | null {
  if (!edits.targetSizeMb || edits.targetSizeMb <= 0) return null;

  const targetBytes = edits.targetSizeMb * 1024 * 1024 * 0.93;
  const duration = Math.max(0.1, effectiveDurationSeconds);
  const totalKbps = Math.floor((targetBytes * 8) / duration / 1000);
  const muted = edits.muted || edits.volumePercent === 0;

  let audioKbps = 0;
  if (!muted) {
    if (edits.waHdOptimize) audioKbps = 160;
    else if (totalKbps < 400) audioKbps = 96;
    else if (totalKbps < 1000) audioKbps = 128;
    else audioKbps = 160;
  }

  const videoKbps = Math.max(120, totalKbps - audioKbps);
  return {
    totalKbps,
    audioKbps,
    videoKbps,
    maxrateKbps: Math.round(videoKbps * 1.15),
    bufsizeKbps: Math.round(videoKbps * 2),
  };
}

/**
 * Batas resolusi otomatis berdasarkan bitrate video:
 * >= 1400 kbps tetap hingga 1080p, 550–1399 kbps maks 720p, < 550 kbps maks 480p.
 * Tidak berlaku bila user memilih "Pertahankan Resolusi Asli".
 */
function resolveHeightCap(
  edits: VideoEditOptions,
  budget: CompressionBudget | null,
): number | null {
  if (edits.keepOriginalResolution || !edits.autoScale) return null;

  let cap: number | null = edits.waHdOptimize ? 1080 : null;
  if (budget) {
    const bitrateCap = budget.videoKbps >= 1400 ? 1080 : budget.videoKbps >= 550 ? 720 : 480;
    cap = cap === null ? bitrateCap : Math.min(cap, bitrateCap);
  }
  return cap;
}

/** Batasi sisi pendek ke `cap` px (landscape: tinggi, portrait: lebar) dengan lanczos. */
function buildShortSideCapFilter(cap: number): string {
  return `scale='if(gte(iw,ih),-2,trunc(min(${cap},iw)/2)*2)':'if(gte(iw,ih),trunc(min(${cap},ih)/2)*2,-2)':flags=lanczos`;
}

function buildAudioFilters(edits: VideoEditOptions, outputDurationSeconds: number): string[] {
  const filters: string[] = [];

  if (edits.muted || edits.volumePercent === 0) {
    filters.push('volume=0');
    return filters;
  }

  if (edits.speed !== 1) {
    filters.push(`atempo=${edits.speed}`);
  }

  if (edits.volumePercent !== 100) {
    const volumeFactor = Number((edits.volumePercent / 100).toFixed(2));
    filters.push(`volume=${volumeFactor}`);
  }

  if (edits.audioFadeSeconds > 0 && outputDurationSeconds > 0.2) {
    const fadeDuration = Number(
      Math.min(edits.audioFadeSeconds, outputDurationSeconds / 2).toFixed(3),
    );
    if (fadeDuration > 0.05) {
      const fadeOutStart = Math.max(0, Number((outputDurationSeconds - fadeDuration).toFixed(3)));
      filters.push(`afade=t=in:st=0:d=${fadeDuration}`);
      filters.push(`afade=t=out:st=${fadeOutStart}:d=${fadeDuration}`);
    }
  }

  return filters;
}

export interface BuildFfmpegOptions {
  probe?: MediaProbe | null;
  /** 1 = analisis 2-pass, 2 = encode final 2-pass. */
  pass?: 1 | 2;
  passLogFile?: string;
}

function evenFloor(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

function evenRound(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

/**
 * Hitung dimensi target upscale (selalu genap). Sisi pendek dinaikkan ke 720/1080
 * hanya jika sumber lebih kecil; jika sudah >= target, resolusi tidak diturunkan.
 * Untuk hasil crop editor, dimensi dasar diambil dari ukuran crop.
 */
function computeUpscaleDimensions(
  edits: VideoEditOptions,
  probe: MediaProbe | null | undefined,
  aspectDims: { width: number; height: number } | null,
): { width: number; height: number } | null {
  // Hasil crop/aspect editor: dimensi dasar mengikuti preset rasio, lalu diskalakan ke
  // target upscale yang dipilih (9:16 -> 720x1280 / 1080x1920, 16:9 -> 1280x720 / 1920x1080).
  if (aspectDims) {
    if (edits.upscaleTarget === 'original') {
      return { width: evenFloor(aspectDims.width), height: evenFloor(aspectDims.height) };
    }
    const targetShort = edits.upscaleTarget === '1080p' ? 1080 : 720;
    if (aspectDims.width === aspectDims.height) {
      return { width: targetShort, height: targetShort };
    }
    const longSide = evenRound((targetShort * 16) / 9);
    return aspectDims.width > aspectDims.height
      ? { width: longSide, height: targetShort }
      : { width: targetShort, height: longSide };
  }

  let w = probe?.width ?? 0;
  let h = probe?.height ?? 0;
  if (edits.rotation === 90 || edits.rotation === 270) {
    const tmp = w;
    w = h;
    h = tmp;
  }
  if (w <= 0 || h <= 0) return null;
  if (edits.upscaleTarget === 'original') {
    return { width: evenFloor(w), height: evenFloor(h) };
  }

  const targetShort = edits.upscaleTarget === '1080p' ? 1080 : 720;
  const shortSide = Math.min(w, h);
  const longSide = Math.max(w, h);
  if (shortSide >= targetShort) {
    // Sumber sudah >= target: jangan diturunkan resolusinya.
    return { width: evenFloor(w), height: evenFloor(h) };
  }

  const aspect = longSide / shortSide;
  const isStandardWide = Math.abs(aspect - 16 / 9) / (16 / 9) <= 0.03;
  const scaledLong = isStandardWide
    ? evenRound((targetShort * 16) / 9)
    : evenRound(longSide * (targetShort / shortSide));
  return w >= h
    ? { width: scaledLong, height: targetShort }
    : { width: targetShort, height: scaledLong };
}

export function buildFfmpegArgs(
  inputPath: string,
  outputPath: string,
  edits: VideoEditOptions,
  options: BuildFfmpegOptions = {},
): string[] {
  const pass = options.pass;
  const isAnimatedExport = edits.outputFormat === 'gif' || edits.outputFormat === 'webp';
  const rawInputDuration = Math.max(0.1, Number((edits.endSeconds - edits.startSeconds).toFixed(3)));
  // GIF/WebP dibatasi 12 detik agar RAM & CPU server Railway tetap ringan.
  const inputDuration = isAnimatedExport ? Math.min(rawInputDuration, 12) : rawInputDuration;
  const outputDuration = Math.max(0.1, Number((inputDuration / edits.speed).toFixed(3)));

  const budget = isAnimatedExport ? null : computeCompressionBudget(edits, outputDuration);
  const enhanceActive = edits.enhancePreset !== 'none' || edits.upscaleTarget !== 'original';
  // Saat mode Enhance/Upscale aktif, resolusi mengikuti pilihan user (tidak di-downscale
  // balik oleh auto-scale bitrate).
  const heightCap =
    isAnimatedExport || enhanceActive ? null : resolveHeightCap(edits, budget);
  const capFilters: string[] = heightCap ? [buildShortSideCapFilter(heightCap)] : [];

  const aspectDims =
    edits.aspectRatio !== 'original'
      ? resolveAspectDimensions(edits.aspectRatio, edits.outputFormat)
      : null;
  const enhanceTarget =
    enhanceActive && !isAnimatedExport
      ? computeUpscaleDimensions(edits, options.probe, aspectDims)
      : null;

  const enhanceEqContrast =
    edits.enhancePreset === 'vivid_sharp' ? 1.07 : edits.enhancePreset === 'natural' ? 1.04 : 1;
  const enhanceEqSaturation =
    edits.enhancePreset === 'vivid_sharp' ? 1.14 : edits.enhancePreset === 'natural' ? 1.08 : 1;
  const unsharpFilter =
    edits.enhancePreset === 'natural'
      ? 'unsharp=5:5:0.75:3:3:0.2'
      : edits.enhancePreset === 'vivid_sharp'
        ? 'unsharp=5:5:1.15:3:3:0.35'
        : null;

  // Urutan: denoise -> upscale lanczos + setsar -> (unsharp) -> eq gabungan di postFilters.
  const enhanceFilters: string[] = [];
  if (enhanceActive && !isAnimatedExport) {
    if (edits.enhancePreset !== 'none') enhanceFilters.push('hqdn3d=1.5:1.5:4:4');
    if (enhanceTarget) {
      enhanceFilters.push(`scale=${enhanceTarget.width}:${enhanceTarget.height}:flags=lanczos`);
    }
    enhanceFilters.push('setsar=1');
    if (unsharpFilter) enhanceFilters.push(unsharpFilter);
  }

  const highQualityMode =
    !isAnimatedExport && (edits.waHdOptimize || enhanceActive || budget !== null);

  // Preset medium untuk ketajaman; fast hanya untuk video panjang (> 120 dtk) agar tidak timeout.
  const x264Preset = budget && outputDuration > 120 ? 'fast' : 'medium';
  const inputFps = options.probe?.fps ?? 0;
  const limitFpsTo30 = edits.waHdOptimize && (inputFps <= 0 || inputFps > 30.5);

  const args: string[] = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-progress',
    'pipe:1',
    '-nostats',
    '-ss',
    String(edits.startSeconds),
    '-t',
    String(inputDuration),
    '-i',
    inputPath,
  ];

  if (edits.outputFormat === 'mp3') {
    args.push('-vn');
    const audioFilters = buildAudioFilters(edits, outputDuration);
    if (audioFilters.length > 0) {
      args.push('-af', audioFilters.join(','));
    }
    args.push('-c:a', 'libmp3lame', '-b:a', '320k', outputPath);
    return args;
  }

  const preFilters: string[] = [];

  if (edits.rotation === 90) {
    preFilters.push('transpose=1');
  } else if (edits.rotation === 180) {
    preFilters.push('transpose=1', 'transpose=1');
  } else if (edits.rotation === 270) {
    preFilters.push('transpose=2');
  }

  if (edits.flipHorizontal) {
    preFilters.push('hflip');
  }
  if (edits.flipVertical) {
    preFilters.push('vflip');
  }

  const postFilters: string[] = [];

  const brightnessVal = Number((edits.brightness / 100).toFixed(2));
  // Gabungkan pengaturan contrast/saturation user dengan penguat warna preset enhance.
  const contrastVal = Number(((edits.contrast / 100) * enhanceEqContrast).toFixed(3));
  const saturationVal = Number(
    ((edits.colorPreset === 'bw' ? 0 : edits.saturation / 100) * enhanceEqSaturation).toFixed(3),
  );

  if (brightnessVal !== 0 || contrastVal !== 1 || saturationVal !== 1) {
    postFilters.push(
      `eq=brightness=${brightnessVal}:contrast=${contrastVal}:saturation=${saturationVal}`,
    );
  }
  if (edits.colorPreset === 'warm') {
    postFilters.push('colorbalance=rs=0.06:gs=0.02:bs=-0.06');
  }

  if (edits.speed !== 1) {
    postFilters.push(`setpts=PTS/${edits.speed}`);
  }

  if (edits.overlayText.length > 0) {
    const escaped = escapeDrawtext(edits.overlayText);
    const fontOption = resolveDrawtextFontOption();
    const fontSize = OVERLAY_FONT_SIZE[edits.overlaySize];
    const posExpr = overlayPositionExpr(edits.overlayPosition);
    const boxOrBorder = edits.overlayBg
      ? 'box=1:boxcolor=black@0.65:boxborderw=8'
      : `borderw=2:bordercolor=${edits.overlayColor === 'black' ? 'white@0.85' : 'black@0.75'}`;
    postFilters.push(
      `drawtext=${fontOption}text='${escaped}':expansion=none:fontsize=${fontSize}:fontcolor=${edits.overlayColor}:${boxOrBorder}:${posExpr}`,
    );
  }

  let filterComplex: string;
  if (edits.aspectRatio !== 'original') {
    const { width, height } = resolveAspectDimensions(edits.aspectRatio, edits.outputFormat);
    const focusRatio = Number((edits.cropFocusPercent / 100).toFixed(4));
    if (edits.fitMode === 'fill') {
      const chain = [
        ...preFilters,
        `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos`,
        `crop=${width}:${height}:(iw-${width})*${focusRatio}:(ih-${height})*${focusRatio}`,
        ...enhanceFilters,
        ...postFilters,
        ...capFilters,
      ];
      filterComplex = `[0:v]${chain.join(',')}[vout]`;
    } else if (edits.padStyle === 'black') {
      const chain = [
        ...preFilters,
        `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos`,
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`,
        ...enhanceFilters,
        ...postFilters,
        ...capFilters,
      ];
      filterComplex = `[0:v]${chain.join(',')}[vout]`;
    } else {
      const preChain = preFilters.length > 0 ? `[0:v]${preFilters.join(',')}[vpre];` : '';
      const sourceLabel = preFilters.length > 0 ? '[vpre]' : '[0:v]';
      const postChainFilters = [...enhanceFilters, ...postFilters, ...capFilters];
      const postChain = postChainFilters.length > 0 ? `,${postChainFilters.join(',')}` : '';
      filterComplex =
        `${preChain}${sourceLabel}split=2[fg][bg];` +
        `[bg]scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height},boxblur=20:5[bg_blur];` +
        `[fg]scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos[fg_scaled];` +
        `[bg_blur][fg_scaled]overlay=(W-w)/2:(H-h)/2${postChain}[vout]`;
    }
  } else {
    const scaleCap: string[] = [];
    if (edits.outputFormat === '1080p') {
      scaleCap.push(buildShortSideCapFilter(1080));
    } else if (edits.outputFormat === '720p') {
      scaleCap.push(buildShortSideCapFilter(720));
    }
    const chain = [
      ...preFilters,
      ...scaleCap,
      ...enhanceFilters,
      ...postFilters,
      ...capFilters,
      'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    ];
    filterComplex = `[0:v]${chain.join(',')}[vout]`;
  }

  if (isAnimatedExport) {
    const width = edits.outputFormat === 'gif' ? 640 : 512;
    const base = `fps=15,scale='min(${width},iw)':-2:flags=lanczos`;
    if (edits.outputFormat === 'gif') {
      filterComplex +=
        `;[vout]${base},split[gif_frames][gif_palette_src];` +
        '[gif_palette_src]palettegen=stats_mode=diff[gif_palette];' +
        '[gif_frames][gif_palette]paletteuse=dither=bayer:bayer_scale=3[animout]';
    } else {
      filterComplex += `;[vout]${base}[animout]`;
    }
    args.push('-filter_complex', filterComplex, '-map', '[animout]', '-an');
  } else {
    args.push('-filter_complex', filterComplex, '-map', '[vout]');

    if (pass === 1 || edits.muted || edits.volumePercent === 0) {
      args.push('-an');
    } else {
      args.push('-map', '0:a?');
      const audioFilters = buildAudioFilters(edits, outputDuration);
      if (audioFilters.length > 0) {
        args.push('-af', audioFilters.join(','));
      }
      const audioKbps = edits.waHdOptimize ? 160 : budget ? budget.audioKbps : 192;
      args.push('-c:a', 'aac', '-b:a', `${Math.max(32, audioKbps)}k`);
      if (edits.waHdOptimize) {
        args.push('-ar', '44100');
      }
    }
  }

  if (edits.outputFormat === 'gif') {
    args.push('-c:v', 'gif', '-loop', '0', outputPath);
  } else if (edits.outputFormat === 'webp') {
    args.push(
      '-c:v',
      'libwebp',
      '-lossless',
      '0',
      '-q:v',
      '75',
      '-compression_level',
      '4',
      '-loop',
      '0',
      outputPath,
    );
  } else if (highQualityMode) {
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      x264Preset,
      '-profile:v',
      'high',
      '-level',
      '4.1',
      '-pix_fmt',
      'yuv420p',
    );
    if (limitFpsTo30) {
      // Batasi maksimal 30fps agar ramah WhatsApp HD.
      args.push('-r', '30');
    }
    if (budget) {
      args.push(
        '-b:v',
        `${budget.videoKbps}k`,
        '-maxrate',
        `${budget.maxrateKbps}k`,
        '-bufsize',
        `${budget.bufsizeKbps}k`,
      );
      if (pass && options.passLogFile) {
        args.push('-pass', String(pass), '-passlogfile', options.passLogFile);
      }
    } else {
      // Tanpa target MB: CRF rendah agar setajam mungkin. Mode Enhance memakai cap
      // 5000k/10000k yang aman untuk Status WhatsApp; mode WA HD biasa 6000k/12000k.
      const crf = outputDuration > 90 ? '19' : '18';
      const maxrate = enhanceActive ? '5000k' : '6000k';
      const bufsize = enhanceActive ? '10000k' : '12000k';
      args.push('-crf', crf, '-maxrate', maxrate, '-bufsize', bufsize);
    }
    args.push('-threads', '2');
    if (pass === 1) {
      args.push('-an', '-f', 'null', '-');
    } else {
      args.push('-movflags', '+faststart', outputPath);
    }
  } else {
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-threads',
      '2',
      outputPath,
    );
  }

  return args;
}

export function buildFrameArgs(
  inputPath: string,
  outputPath: string,
  edits: VideoEditOptions,
  seconds: number,
): string[] {
  const preFilters: string[] = [];
  if (edits.rotation === 90) preFilters.push('transpose=1');
  else if (edits.rotation === 180) preFilters.push('transpose=1', 'transpose=1');
  else if (edits.rotation === 270) preFilters.push('transpose=2');
  if (edits.flipHorizontal) preFilters.push('hflip');
  if (edits.flipVertical) preFilters.push('vflip');

  const postFilters: string[] = [];
  const brightnessVal = Number((edits.brightness / 100).toFixed(2));
  const contrastVal = Number((edits.contrast / 100).toFixed(2));
  const saturationVal =
    edits.colorPreset === 'bw' ? 0 : Number((edits.saturation / 100).toFixed(2));
  if (brightnessVal !== 0 || contrastVal !== 1 || saturationVal !== 1) {
    postFilters.push(
      `eq=brightness=${brightnessVal}:contrast=${contrastVal}:saturation=${saturationVal}`,
    );
  }
  if (edits.colorPreset === 'warm') {
    postFilters.push('colorbalance=rs=0.06:gs=0.02:bs=-0.06');
  }
  if (edits.overlayText.length > 0) {
    const escaped = escapeDrawtext(edits.overlayText);
    const fontOption = resolveDrawtextFontOption();
    const fontSize = OVERLAY_FONT_SIZE[edits.overlaySize];
    const posExpr = overlayPositionExpr(edits.overlayPosition);
    const boxOrBorder = edits.overlayBg
      ? 'box=1:boxcolor=black@0.65:boxborderw=8'
      : `borderw=2:bordercolor=${edits.overlayColor === 'black' ? 'white@0.85' : 'black@0.75'}`;
    postFilters.push(
      `drawtext=${fontOption}text='${escaped}':expansion=none:fontsize=${fontSize}:fontcolor=${edits.overlayColor}:${boxOrBorder}:${posExpr}`,
    );
  }

  let filterComplex: string;
  if (edits.aspectRatio !== 'original') {
    const { width, height } = resolveAspectDimensions(edits.aspectRatio, '1080p');
    const focusRatio = Number((edits.cropFocusPercent / 100).toFixed(4));
    if (edits.fitMode === 'fill') {
      filterComplex = `[0:v]${[
        ...preFilters,
        `scale=${width}:${height}:force_original_aspect_ratio=increase`,
        `crop=${width}:${height}:(iw-${width})*${focusRatio}:(ih-${height})*${focusRatio}`,
        ...postFilters,
      ].join(',')}[vout]`;
    } else if (edits.padStyle === 'black') {
      filterComplex = `[0:v]${[
        ...preFilters,
        `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`,
        ...postFilters,
      ].join(',')}[vout]`;
    } else {
      const preChain = preFilters.length > 0 ? `[0:v]${preFilters.join(',')}[vpre];` : '';
      const sourceLabel = preFilters.length > 0 ? '[vpre]' : '[0:v]';
      const postChain = postFilters.length > 0 ? `,${postFilters.join(',')}` : '';
      filterComplex =
        `${preChain}${sourceLabel}split=2[fg][bg];` +
        `[bg]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},boxblur=20:5[bg_blur];` +
        `[fg]scale=${width}:${height}:force_original_aspect_ratio=decrease[fg_scaled];` +
        `[bg_blur][fg_scaled]overlay=(W-w)/2:(H-h)/2${postChain}[vout]`;
    }
  } else {
    filterComplex = `[0:v]${[...preFilters, ...postFilters, 'scale=trunc(iw/2)*2:trunc(ih/2)*2'].join(',')}[vout]`;
  }

  return [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-ss',
    String(Math.max(0, seconds)),
    '-i',
    inputPath,
    '-frames:v',
    '1',
    '-filter_complex',
    filterComplex,
    '-map',
    '[vout]',
    '-c:v',
    'png',
    '-pix_fmt',
    'rgba',
    outputPath,
  ];
}

export async function extractVideoFrame(options: {
  inputPath: string;
  outputPath: string;
  edits: VideoEditOptions;
  seconds: number;
  signal?: AbortSignal;
}): Promise<string> {
  const args = buildFrameArgs(
    options.inputPath,
    options.outputPath,
    options.edits,
    options.seconds,
  );

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let stderr = '';
    let child: ReturnType<typeof spawn>;

    try {
      child = spawn('ffmpeg', args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch (error) {
      reject(new MediaError('Gagal menjalankan ffmpeg untuk frame.', 500, String(error)));
      return;
    }

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new MediaError('Pengambilan frame melebihi batas waktu.', 504));
    }, Math.min(FFMPEG_TIMEOUT_MS, 90_000));

    const onAbort = () => {
      child.kill('SIGKILL');
      finish(new MediaError('Pengambilan frame dibatalkan.', 499));
    };

    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr = (stderr + chunk.toString()).slice(-MAX_STDERR_BYTES);
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        finish(
          new MediaError(
            'ffmpeg belum terpasang di server sehingga frame tidak bisa diambil.',
            503,
            error.message,
          ),
        );
        return;
      }
      finish(new MediaError('Gagal menjalankan ffmpeg untuk frame.', 500, error.message));
    });

    child.on('close', (code) => {
      if (code === 0) {
        finish();
        return;
      }
      finish(
        new MediaError(
          'Gagal mengambil frame dari video.',
          502,
          stderr.trim().slice(-2000) || undefined,
        ),
      );
    });

    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });
  });

  const info = await stat(options.outputPath).catch(() => null);
  if (!info || !info.isFile() || info.size === 0) {
    throw new MediaError('File frame PNG kosong atau tidak ditemukan.', 502);
  }
  return options.outputPath;
}

export interface ProcessedVideoResult {
  outputPath: string;
  outputSizeBytes: number;
  actualBitrateKbps: number;
  outputResolution: string;
  outputWidth: number;
  outputHeight: number;
  /** Label resolusi sumber sebelum diproses, mis. "480p". */
  sourceResolution: string;
  effectiveDurationSec: number;
}

function formatResolutionLabel(width: number, height: number): string {
  const shortSide = Math.min(width, height);
  if (shortSide <= 0) return '-';
  return `${shortSide}p`;
}

async function removePassLogs(prefix: string): Promise<void> {
  const directory = path.dirname(prefix);
  const base = path.basename(prefix);
  const entries = await readdir(directory).catch(() => [] as string[]);
  await Promise.all(
    entries
      .filter((name) => name.startsWith(base))
      .map((name) => rm(path.join(directory, name), { force: true }).catch(() => undefined)),
  );
}

async function runFfmpeg(options: {
  args: string[];
  expectedDurationUs: number;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
  progressBase: number;
  progressSpan: number;
}): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let stderr = '';
    let stdoutBuffer = '';
    let lastReportedProgress = -1;

    const reportProgress = (pct: number) => {
      const scaled =
        options.progressBase + (Math.max(0, Math.min(100, pct)) / 100) * options.progressSpan;
      const clamped = Math.max(0, Math.min(99, Math.round(scaled)));
      if (clamped > lastReportedProgress) {
        lastReportedProgress = clamped;
        options.onProgress?.(clamped);
      }
    };

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('ffmpeg', options.args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(new MediaError('Gagal menjalankan ffmpeg.', 500, String(error)));
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, FFMPEG_TIMEOUT_MS);

    const onAbort = () => {
      aborted = true;
      child.kill('SIGKILL');
    };

    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        finish(
          new MediaError(
            'ffmpeg belum terpasang atau tidak ada di PATH server. Hubungi administrator.',
            503,
            error.message,
          ),
        );
        return;
      }
      finish(new MediaError('Gagal menjalankan ffmpeg untuk mengedit video.', 500, error.message));
    });

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdoutBuffer += chunk.toString();
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const us = Number(line.slice('out_time_us='.length).trim());
          if (Number.isFinite(us) && us >= 0) {
            reportProgress((us / options.expectedDurationUs) * 100);
          }
        } else if (line.startsWith('progress=end')) {
          reportProgress(100);
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
      if (stderr.length > MAX_STDERR_BYTES) {
        stderr = stderr.slice(-MAX_STDERR_BYTES);
      }
    });

    child.on('close', (code) => {
      if (settled) return;
      if (timedOut) {
        finish(new MediaError('Proses edit video melebihi batas waktu.', 500, stderr.trim()));
        return;
      }
      if (aborted) {
        finish(new MediaError('Proses edit video dibatalkan.', 499));
        return;
      }
      if (code === 0) {
        finish();
        return;
      }
      console.error('[ffmpeg] Edit error:', stderr.trim() || `exit code ${code ?? 'unknown'}`);
      finish(
        new MediaError(
          'Gagal memproses pengeditan video dengan ffmpeg.',
          500,
          stderr.trim().slice(-2000) || undefined,
        ),
      );
    });

    if (options.signal?.aborted) {
      onAbort();
      finish(new MediaError('Proses edit video dibatalkan.', 499));
      return;
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function processEditedVideo(options: {
  inputPath: string;
  outputPath: string;
  edits: VideoEditOptions;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}): Promise<ProcessedVideoResult> {
  // Baca metadata asli langsung dari file input di server (bukan dari client).
  const probe = await probeMediaFile(options.inputPath, options.signal);

  // Clamp rentang trim ke durasi asli hasil ffprobe.
  let edits = options.edits;
  if (probe.durationSeconds > 0) {
    if (edits.startSeconds >= probe.durationSeconds - 0.05) {
      throw new MediaError('Waktu mulai melebihi durasi video.', 400);
    }
    const clampedEnd = Math.min(edits.endSeconds, probe.durationSeconds);
    if (clampedEnd > edits.startSeconds) {
      edits = { ...edits, endSeconds: Number(clampedEnd.toFixed(3)) };
    }
  }

  const rawSpan = Math.max(0.1, edits.endSeconds - edits.startSeconds);
  const isAnimatedExport = edits.outputFormat === 'gif' || edits.outputFormat === 'webp';
  const effectiveInputSpan = isAnimatedExport ? Math.min(rawSpan, 12) : rawSpan;
  const effectiveDurationSec = Math.max(0.1, Number((effectiveInputSpan / edits.speed).toFixed(3)));
  const expectedDurationUs = Math.max(100_000, effectiveDurationSec * 1_000_000);

  const isVideoOutput = edits.outputFormat !== 'mp3' && !isAnimatedExport;
  const budget = isVideoOutput ? computeCompressionBudget(edits, effectiveDurationSec) : null;
  const passLogPrefix = path.join(
    path.dirname(options.outputPath),
    `ffmpeg2pass-${crypto.randomUUID()}`,
  );

  try {
    if (budget) {
      // 2-pass: pass 1 analisis, pass 2 encode final dengan bitrate presisi.
      const pass1Args = buildFfmpegArgs(options.inputPath, options.outputPath, edits, {
        probe,
        pass: 1,
        passLogFile: passLogPrefix,
      });
      await runFfmpeg({
        args: pass1Args,
        expectedDurationUs,
        signal: options.signal,
        onProgress: options.onProgress,
        progressBase: 0,
        progressSpan: 50,
      });

      const pass2Args = buildFfmpegArgs(options.inputPath, options.outputPath, edits, {
        probe,
        pass: 2,
        passLogFile: passLogPrefix,
      });
      await runFfmpeg({
        args: pass2Args,
        expectedDurationUs,
        signal: options.signal,
        onProgress: options.onProgress,
        progressBase: 50,
        progressSpan: 50,
      });
    } else {
      const args = buildFfmpegArgs(options.inputPath, options.outputPath, edits, { probe });
      await runFfmpeg({
        args,
        expectedDurationUs,
        signal: options.signal,
        onProgress: options.onProgress,
        progressBase: 0,
        progressSpan: 100,
      });
    }
    options.onProgress?.(100);

    const info = await stat(options.outputPath).catch(() => null);
    if (!info || !info.isFile() || info.size === 0) {
      throw new MediaError('File hasil edit kosong atau tidak ditemukan.', 502);
    }

    const outputProbe = await probeMediaFile(options.outputPath);
    const outputDurationSec =
      outputProbe.durationSeconds > 0 ? outputProbe.durationSeconds : effectiveDurationSec;
    const actualBitrateKbps = Math.max(
      1,
      Math.round((info.size * 8) / Math.max(0.1, outputDurationSec) / 1000),
    );

    return {
      outputPath: options.outputPath,
      outputSizeBytes: info.size,
      actualBitrateKbps,
      outputResolution: formatResolutionLabel(outputProbe.width, outputProbe.height),
      outputWidth: outputProbe.width,
      outputHeight: outputProbe.height,
      sourceResolution: formatResolutionLabel(probe.width, probe.height),
      effectiveDurationSec,
    };
  } finally {
    await removePassLogs(passLogPrefix);
  }
}
