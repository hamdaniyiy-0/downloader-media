import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import type {
  AspectRatioPreset,
  EditOutputFormat,
  OverlayPosition,
  OverlaySize,
  VideoEditOptions,
} from './editValidation.js';
import { MediaError } from './ytdlp.js';

const FFMPEG_TIMEOUT_MS = Number(process.env.MEDIAVAULT_EDIT_TIMEOUT_MS || 360_000);
const MAX_STDERR_BYTES = 128 * 1024;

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
 * Batas tinggi otomatis agar video tidak pecah saat bitrate target rendah.
 * WhatsApp HD selalu dibatasi 1080p; target kecil turun ke 720p/480p.
 */
function resolveAutoHeightCap(
  edits: VideoEditOptions,
  budget: CompressionBudget | null,
): number | null {
  if (!edits.autoScale) return null;

  let cap = edits.waHdOptimize ? 1080 : null;
  if (budget) {
    if (budget.videoKbps < 250) {
      cap = cap === null ? 480 : Math.min(cap, 480);
    } else if (budget.videoKbps < 450) {
      cap = cap === null ? 720 : Math.min(cap, 720);
    }
  }
  return cap;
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

export function buildFfmpegArgs(
  inputPath: string,
  outputPath: string,
  edits: VideoEditOptions,
): string[] {
  const isAnimatedExport = edits.outputFormat === 'gif' || edits.outputFormat === 'webp';
  const rawInputDuration = Math.max(0.1, Number((edits.endSeconds - edits.startSeconds).toFixed(3)));
  // GIF/WebP dibatasi 12 detik agar RAM & CPU server Railway tetap ringan.
  const inputDuration = isAnimatedExport ? Math.min(rawInputDuration, 12) : rawInputDuration;
  const outputDuration = Math.max(0.1, Number((inputDuration / edits.speed).toFixed(3)));

  const budget = isAnimatedExport ? null : computeCompressionBudget(edits, outputDuration);
  const heightCap = isAnimatedExport ? null : resolveAutoHeightCap(edits, budget);
  const capFilters: string[] = heightCap ? [`scale=-2:'min(${heightCap},ih)'`] : [];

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
        `scale=${width}:${height}:force_original_aspect_ratio=increase`,
        `crop=${width}:${height}:(iw-${width})*${focusRatio}:(ih-${height})*${focusRatio}`,
        ...postFilters,
        ...capFilters,
      ];
      filterComplex = `[0:v]${chain.join(',')}[vout]`;
    } else if (edits.padStyle === 'black') {
      const chain = [
        ...preFilters,
        `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`,
        ...postFilters,
        ...capFilters,
      ];
      filterComplex = `[0:v]${chain.join(',')}[vout]`;
    } else {
      const preChain = preFilters.length > 0 ? `[0:v]${preFilters.join(',')}[vpre];` : '';
      const sourceLabel = preFilters.length > 0 ? '[vpre]' : '[0:v]';
      const postChainFilters = [...postFilters, ...capFilters];
      const postChain = postChainFilters.length > 0 ? `,${postChainFilters.join(',')}` : '';
      filterComplex =
        `${preChain}${sourceLabel}split=2[fg][bg];` +
        `[bg]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},boxblur=20:5[bg_blur];` +
        `[fg]scale=${width}:${height}:force_original_aspect_ratio=decrease[fg_scaled];` +
        `[bg_blur][fg_scaled]overlay=(W-w)/2:(H-h)/2${postChain}[vout]`;
    }
  } else {
    const scaleCap: string[] = [];
    if (edits.outputFormat === '1080p') {
      scaleCap.push("scale=-2:'min(1080,ih)'");
    } else if (edits.outputFormat === '720p') {
      scaleCap.push("scale=-2:'min(720,ih)'");
    }
    const chain = [...preFilters, ...scaleCap, ...postFilters, ...capFilters, 'scale=trunc(iw/2)*2:trunc(ih/2)*2'];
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

    if (edits.muted || edits.volumePercent === 0) {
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
  } else if (edits.waHdOptimize || budget) {
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart');
    if (edits.waHdOptimize) {
      // Profil & level yang paling diterima WhatsApp; 30fps mencegah re-encode.
      args.push('-profile:v', 'high', '-level', '4.1', '-r', '30');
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
    } else {
      args.push('-crf', '21');
    }
    args.push('-threads', '2', outputPath);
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

export async function processEditedVideo(options: {
  inputPath: string;
  outputPath: string;
  edits: VideoEditOptions;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}): Promise<string> {
  const args = buildFfmpegArgs(options.inputPath, options.outputPath, options.edits);
  const expectedDurationUs = Math.max(
    100_000,
    ((options.edits.endSeconds - options.edits.startSeconds) / options.edits.speed) * 1_000_000,
  );

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let stderr = '';
    let stdoutBuffer = '';
    let lastReportedProgress = -1;

    const reportProgress = (pct: number) => {
      const clamped = Math.max(0, Math.min(99, Math.round(pct)));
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
      child = spawn('ffmpeg', args, {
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
            reportProgress((us / expectedDurationUs) * 100);
          }
        } else if (line.startsWith('progress=end')) {
          options.onProgress?.(100);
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
        options.onProgress?.(100);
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

  const info = await stat(options.outputPath).catch(() => null);
  if (!info || !info.isFile() || info.size === 0) {
    throw new MediaError('File hasil edit kosong atau tidak ditemukan.', 502);
  }

  return options.outputPath;
}
