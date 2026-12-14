/**
 * Error domain media dengan status HTTP. Dipisahkan dari ytdlp.ts agar modul
 * fallback (mis. TikTok) dapat memakai kelas yang sama tanpa circular import.
 */
export class MediaError extends Error {
  status: number;
  detail?: string;

  constructor(message: string, status = 502, detail?: string) {
    super(message);
    this.name = 'MediaError';
    this.status = status;
    this.detail = detail;
  }
}
