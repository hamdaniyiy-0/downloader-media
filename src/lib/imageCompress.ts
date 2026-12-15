export type ImageAspect = 'original' | '9:16' | '1:1' | '16:9';

export interface ImageCompressInput {
  file: File;
  targetBytes: number | null;
  aspect: ImageAspect;
  waHd: boolean;
}

export interface ImageCompressResult {
  blob: Blob;
  width: number;
  height: number;
  quality: number;
  scale: number;
}

const WA_MAX_LONG_SIDE = 2560;
const HARD_MAX_LONG_SIDE = 4096;
const MIN_LONG_SIDE = 480;

async function decodeImage(file: File): Promise<{ width: number; height: number; draw: CanvasImageSource; release: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: bitmap,
        release: () => bitmap.close(),
      };
    } catch {
      // Fallback ke elemen img di bawah.
    }
  }

  const url = URL.createObjectURL(file);
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error('Gagal membaca gambar.'));
    element.src = url;
  });
  return {
    width: image.naturalWidth,
    height: image.naturalHeight,
    draw: image,
    release: () => URL.revokeObjectURL(url),
  };
}

function aspectValue(aspect: ImageAspect): number | null {
  switch (aspect) {
    case '9:16':
      return 9 / 16;
    case '1:1':
      return 1;
    case '16:9':
      return 16 / 9;
    default:
      return null;
  }
}

function cropRect(width: number, height: number, aspect: ImageAspect) {
  const target = aspectValue(aspect);
  if (target === null) return { sx: 0, sy: 0, sw: width, sh: height };

  const current = width / height;
  if (current > target) {
    const sw = Math.round(height * target);
    return { sx: Math.round((width - sw) / 2), sy: 0, sw, sh: height };
  }
  const sh = Math.round(width / target);
  return { sx: 0, sy: Math.round((height - sh) / 2), sw: width, sh };
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Gagal mengompres gambar.'));
      },
      'image/jpeg',
      quality,
    );
  });
}

/**
 * Kompresi gambar 100% di browser: crop rasio, batas dimensi WhatsApp HD,
 * lalu pencarian kualitas bertahap (dan auto-resize bila target tetap gagal).
 */
export async function compressImage(input: ImageCompressInput): Promise<ImageCompressResult> {
  const decoded = await decodeImage(input.file);
  try {
    const { sx, sy, sw, sh } = cropRect(decoded.width, decoded.height, input.aspect);
    const maxLongSide = Math.min(
      HARD_MAX_LONG_SIDE,
      input.waHd ? WA_MAX_LONG_SIDE : HARD_MAX_LONG_SIDE,
    );
    const cropLongSide = Math.max(sw, sh);
    let scale = Math.min(1, maxLongSide / cropLongSide);

    const render = (scaleFactor: number) => {
      const width = Math.max(1, Math.round(sw * scaleFactor));
      const height = Math.max(1, Math.round(sh * scaleFactor));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas tidak didukung browser ini.');
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(decoded.draw, sx, sy, sw, sh, 0, 0, width, height);
      return canvas;
    };

    const encodeAt = async (scaleFactor: number) => {
      const canvas = render(scaleFactor);
      const targetBytes = input.targetBytes;

      if (!targetBytes) {
        const blob = await canvasToBlob(canvas, input.waHd ? 0.92 : 0.9);
        return { blob, quality: input.waHd ? 0.92 : 0.9 };
      }

      let low = 0.4;
      let high = 0.94;
      let best: Blob | null = null;
      let bestQuality = 0.4;

      for (let attempt = 0; attempt < 7; attempt += 1) {
        const quality = (low + high) / 2;
        const blob = await canvasToBlob(canvas, quality);
        if (blob.size <= targetBytes) {
          best = blob;
          bestQuality = quality;
          low = quality;
        } else {
          high = quality;
        }
      }

      if (!best) {
        const fallback = await canvasToBlob(canvas, 0.4);
        best = fallback;
        bestQuality = 0.4;
      }

      return { blob: best, quality: bestQuality };
    };

    let result = await encodeAt(scale);
    let attempts = 0;
    while (
      input.targetBytes &&
      result.blob.size > input.targetBytes &&
      Math.max(sw, sh) * scale > MIN_LONG_SIDE &&
      attempts < 6
    ) {
      scale *= 0.85;
      attempts += 1;
      result = await encodeAt(scale);
    }

    const width = Math.max(1, Math.round(sw * scale));
    const height = Math.max(1, Math.round(sh * scale));
    return { blob: result.blob, width, height, quality: result.quality, scale };
  } finally {
    decoded.release();
  }
}
