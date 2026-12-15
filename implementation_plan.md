# MediaVault Studio — Implementation Plan

Dokumen ini adalah spesifikasi kerja yang menjadi acuan implementasi fitur.
Desain wajib mengikuti sistem "Clean Utility Studio" yang sudah ada: border 1px,
palet 60-30-10, Plus Jakarta Sans + JetBrains Mono, angka `tabular-nums`,
tanpa gradien neon atau elemen dekoratif berlebihan.

## Status saat ini

- Unduh video HD & MP3 dari YouTube/TikTok/Instagram (yt-dlp + ffmpeg).
- Inspect metadata dengan pesan error asli dan retry jaringan.
- Toggle "Unduh HD otomatis", riwayat `localStorage`, filter platform, pencarian.
- Satu tautan per proses. Belum ada antrean, trimmer, preset resolusi, subtitle,
  thumbnail HD, maupun caption.

## DEPLOY (Railway) — Perbaikan "Requested format is not available"

- `Dockerfile` berbasis `node:20-bookworm-slim` + `ffmpeg`, `python3-pip`,
  `unzip`, `curl`; Deno disalin dari image resmi `denoland/deno:bin` ke
  `/usr/local/bin/deno`.
- yt-dlp dipasang via pip: `pip3 install --break-system-packages -U
  "yt-dlp[default,curl-cffi]"` — `default` membawa `yt-dlp-ejs` (pemecah
  signature/n-challenge), `curl-cffi` menjaga `--impersonate` TikTok/Instagram.
- Server menambahkan `--js-runtimes deno` (fallback otomatis ke `node` di lokal)
  dan `--remote-components ejs:npm` bila didukung versi yt-dlp.
- Cookies hanya dikirim untuk client YouTube `default`/`web`/`mweb`/`tv`; client
  `android`/`ios`/`android_vr` berjalan tanpa cookies.
- `Dockerfile` memakai `node:22-bookworm-slim` dan memasang plugin +
  server `bgutil-ytdlp-pot-provider`; `scripts/start-container.sh` menyalakan
  server POT di `127.0.0.1:4416` sebelum `npm start` agar PO Token tersedia
  otomatis untuk setiap panggilan yt-dlp.
- `YTDLP_PROXY` opsional diteruskan sebagai `--proxy`; `BGUTIL_POT_PORT` mengatur
  port server POT. Log startup menampilkan jumlah baris cookies dan status
  domain `youtube.com` tanpa pernah mencetak isi cookie.
- Selector audio `ba/b`; video `bv*+ba/b` dengan fallback otomatis ke selector
  generik bila format eksplisit hasil inspeksi sudah tidak tersedia.
- Detail teknis yt-dlp hanya ditulis ke `console.error` (Deploy Logs); UI hanya
  menampilkan pesan ramah yang bisa ditindaklanjuti.

## FASE 1 — Antrean Multi-Link & Pratinjau (Selesai)

### Backend (`server/routes/inspect.ts`, `server/routes/download.ts`)
- `POST /api/inspect` mengembalikan `previewUrl` opsional (URL stream progresif
  CDN untuk TikTok/Instagram) agar kartu hasil dapat menampilkan pemutar mini,
  serta mendukung `AbortController` saat koneksi ditutup klien.
- `GET /api/download` mendukung pembatalan aman dan mengembalikan detail error
  yang jelas untuk antrean batch.
- Tetap memakai `spawn` + array argumen, tanpa shell string.
- Validasi URL tetap allowlist domain resmi; IP privat/lokal ditolak.

### Frontend (`UrlInput.tsx`, `BatchQueue.tsx`, `ResultCard.tsx`, `App.tsx`)
- `UrlInput` menjadi textarea multi-baris (satu tautan per baris) dengan tombol
  Tempel (Clipboard API) dan tombol "Tempel & Unduh HD".
- `BatchQueue` menampilkan daftar antrean unduhan di bawah input dengan status
  per tautan: "Menunggu", "Memeriksa...", "Mengunduh...", "Selesai", atau "Gagal",
  termasuk ringkasan jumlah dan aksi ulangi/hapus selesai.
- Pemrosesan berurutan (sequential) untuk menghindari beban server berlebih.
- Kartu hasil menampilkan pemutar `<video>` mini jika `previewUrl` tersedia,
  atau gambar thumbnail besar yang dapat diklik untuk membuka video di tab baru.
- Unduhan otomatis mengikuti toggle "Unduh HD otomatis"; jika nonaktif, antrean
  hanya memeriksa metadata dan item berstatus Selesai.

## FASE 2 — Trimmer & Preset Resolusi

### Backend
- `GET /api/download` menerima `start` dan `end` (`MM:SS` / `HH:MM:SS`); bila ada,
  tambahkan `--download-sections "*START-END"` dan `--force-keyframes-at-cuts`.
- Menerima `max_resolution` (`1080p` default, `2160p`/4K, `best`) dan memfilter
  format dengan `-f bestvideo[height<=?N]+bestaudio/best`.
- Validasi rentang: `end > start`, durasi maksimum wajar, format ketat.

### Frontend
- Input "Waktu Mulai" dan "Waktu Selesai" di `ResultCard` dengan validasi format.
- Dropdown preset resolusi; nilai dikirim ke endpoint unduhan dan dicatat di
  riwayat sebagai bagian dari label format.
- Indikator durasi potongan memakai `tabular-nums` dan ringkasan `MM:SS`.

## FASE 3 — Thumbnail HD, Caption, Subtitle

### Backend
- `GET /api/download-thumbnail?url=...` mem-proxy thumbnail asli (allowlist host
  CDN platform), mengembalikan attachment dengan nama file tersanitasi.
- `GET /api/download?url=...&mode=subtitle` menjalankan
  `--write-subs --write-auto-subs --sub-lang id,en --convert-subs srt`, membaca
  file hasil, lalu mengirimkannya sebagai `.srt` (fallback `.txt`).
- `POST /api/inspect` menambahkan `description` dan daftar `subtitles`
  (bahasa + tersedia otomatis/manual).

### Frontend
- Tombol outline "Unduh Cover HD", "Salin Caption", "Unduh Subtitle (.srt)".
- Status umpan balik singkat (berhasil disalin / subtitle tidak tersedia).
- Field caption ditampilkan ringkas (line-clamp) tanpa merusak tata letak.

## FASE 4 — Kompres Ukuran Bebas & Optimasi WhatsApp HD (Selesai)

### Backend (`editValidation.ts`, `ffmpegEdit.ts`)
- Parameter edit baru: `targetSizeMb` (bebas, minimal 1 MB), `waHdOptimize`, `autoScale`.
- Anggaran bitrate dihitung dari durasi efektif (trim + speed): margin 7%,
  audio 96/128/160 kbps (0 saat mute), video `max(120, total - audio)`, lalu
  `-b:v`, `-maxrate 1.15x`, `-bufsize 2x`, `-threads 2`.
- Auto-scale ke 720p/480p bila bitrate video < 450k/< 250k; bisa dimatikan.
- Mode WhatsApp: H.264 High@4.1, `yuv420p`, `+faststart`, 30fps, AAC 160k/44.1kHz,
  maksimal 1080p, CRF 21 bila tanpa target ukuran.

### Frontend (`CompressSettings.tsx`, `ShareResultCard.tsx`, editor & kartu hasil)
- Panel "Kompres & Optimasi WhatsApp" di editor dan opsi unduh cepat: preset
  10/15/25/50/100 MB + input bebas, estimasi bitrate/kualitas real-time,
  tombol "Format Status WA (9:16)".
- Setelah proses selesai file diambil sebagai Blob dengan progress, lalu kartu
  hasil menyediakan "Bagikan ke WhatsApp / Status WA" (`navigator.share` + file,
  fallback unduh) dan "Simpan ke Perangkat" plus tips ikon HD WhatsApp.

## FASE 5 — Upload File Lokal (Video & Gambar) (Selesai)

### UI & alur (`src/components/LocalUploadPanel.tsx`)
- Tab "Dari Link Sosmed" / "Upload Video / Foto" di area input utama.
- Drag & drop + tombol pilih file (`accept="video/*,image/*"`), deteksi otomatis gambar vs video.
- Gambar: kompres 100% di browser (Canvas), preset WhatsApp HD (sisi panjang maks 2560px),
  crop Asli/9:16/1:1/16:9, target bebas KB/MB dengan pencarian kualitas bertahap + resize otomatis.
  Menampilkan ukuran asli vs hasil, persen hemat, dimensi, dan kualitas akhir.
- Video: preview `<video>` dengan metadata dari browser (object URL dibersihkan saat ganti file/unmount),
  pilihan "Kompres Cepat" (langsung proses di server) atau "Buka di Video Editor" (trim/crop/filter/teks).

### Backend (`server/routes/local.ts`, dipasang di `/api/local`)
- `multer.diskStorage` ke `os.tmpdir()/mediavault-local` (streaming ke disk, bukan RAM).
- Batas upload 500 MB dengan pesan jelas; validasi ekstensi & MIME; `spawn` array tanpa shell.
- Endpoint: `POST /process-video` (upload + proses sekali jalan), `POST /upload` (sesi editor),
  `GET /:id/preview` (Range/seek), `POST /:id/process`, `DELETE /:id`.
- File input & output dihapus di `finally`; pembersihan berkala tiap 5 menit untuk file/sesi > 15 menit.
- Kompresi memakai pipeline `processEditedVideo` yang sama (bitrate dinamis, auto-scale, WhatsApp HD).

### Berbagi hasil
- Hasil video/gambar menjadi `File`, lalu `ShareResultCard` menampilkan
  "Bagikan ke WhatsApp / Status WA" (`navigator.share` + `canShare` + fallback) dan
  "Simpan ke Perangkat", plus tips ikon HD WhatsApp.
- Upload memakai `XMLHttpRequest` agar progress upload tampil.

## Aturan lintas fase

- Tidak mengubah styling dasar; gunakan kelas utilitas/komponen yang ada.
- Semua perintah eksternal memakai `spawn`/`execFile` dengan array argumen.
- Nama file pada `Content-Disposition` disanitasi (ASCII fallback + UTF-8).
- Setiap fase diakhiri `npm run lint`, `npm run build`, dan uji endpoint nyata.
