# MediaVault Studio

Aplikasi web utilitas untuk mengunduh video publik dari YouTube, TikTok, dan Instagram. Mendukung video MP4 kualitas HD, audio MP3 320 kbps, dan riwayat lokal di browser.

## Stack

- Frontend: React 19 + TypeScript + Vite + Tailwind CSS 4
- Backend: Express + TypeScript (`tsx`)
- Media engine: binary sistem `yt-dlp` dan `ffmpeg`
- Penyimpanan: `localStorage` (`mv_history`, `mv_prefs`), tanpa database dan tanpa autentikasi

## Prasyarat

- Node.js 20+ (disarankan 22/24)
- `yt-dlp` tersedia di `PATH`
- `ffmpeg` tersedia di `PATH`

Periksa dengan:

```bash
yt-dlp --version
ffmpeg -version
```

## Menjalankan

```bash
npm install
```

Buka dua terminal di folder ini:

```bash
# Terminal 1 — API Express di http://127.0.0.1:3001
npm run dev:server

# Terminal 2 — frontend Vite di http://localhost:5173
npm run dev
```

Frontend mem-proxy `/api` ke backend melalui konfigurasi Vite.

## Build & produksi

```bash
npm run build
npm start
```

`npm start` menjalankan API dan menyajikan hasil build dari `dist/` pada `http://127.0.0.1:3001`.

## Deployment Terpisah (GitHub Pages + Cloudflare Tunnel)

1. **Jalankan backend lokal + Cloudflare Tunnel**:
   ```bash
   # Set CORS_ORIGIN di .env (default mengizinkan https://hamdaniyiy-0.github.io & http://localhost:5173)
   npm run dev:server
   ```
   Di terminal lain, arahkan Cloudflare Tunnel ke `http://127.0.0.1:3001`:
   ```bash
   cloudflared tunnel --url http://127.0.0.1:3001
   ```
2. **Build & deploy frontend ke GitHub Pages** dengan URL tunnel Anda:
   ```bash
   # PowerShell:
   $env:VITE_API_BASE_URL="https://api-anda.domain.com"; npm run build; npm run deploy
   ```
   ```bash
   # Bash:
   VITE_API_BASE_URL=https://api-anda.domain.com npm run build && npm run deploy
   ```

## API

### `POST /api/inspect`

Body:

```json
{ "url": "https://www.youtube.com/watch?v=..." }
```

Mengembalikan metadata video, format yang direkomendasikan, dan daftar format HD/MP3. Timeout pemrosesan metadata: 30 detik.

### `GET /api/download?url=...&mode=hd|mp3[&formatId=...]`

- `mode=hd`: mengunduh video terbaik (atau formatId terpilih), menggabungkan video + audio melalui ffmpeg, lalu mengirim MP4.
- `mode=mp3`: mengekstrak audio dan melakukan transcode MP3 320 kbps.

File diproses di direktori sementara yang unik dan dihapus setelah respons selesai atau koneksi ditutup. Tidak ada file permanen yang disimpan server.

## Keamanan

- Hanya `https:` dengan allowlist host YouTube, TikTok, dan Instagram.
- IP privat, localhost, dan hostname internal ditolak.
- Semua proses memakai `spawn` dengan array argumen (`shell: false`).
- Timeout proses dan terminasi saat klien memutus koneksi.
- Nama file disanitasi dan dibatasi panjangnya.
- Tidak ada cookie atau kredensial pengguna yang disimpan server.

## Struktur utama

```text
server/
  index.ts
  routes/inspect.ts
  routes/download.ts
  lib/ytdlp.ts
  lib/validateUrl.ts
src/
  App.tsx
  components/TopBar.tsx
  components/UrlInput.tsx
  components/ResultCard.tsx
  components/HistoryTable.tsx
  lib/platform.ts
  lib/history.ts
  lib/types.ts
  index.css
```
