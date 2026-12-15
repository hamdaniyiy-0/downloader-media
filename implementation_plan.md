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

## Aturan lintas fase

- Tidak mengubah styling dasar; gunakan kelas utilitas/komponen yang ada.
- Semua perintah eksternal memakai `spawn`/`execFile` dengan array argumen.
- Nama file pada `Content-Disposition` disanitasi (ASCII fallback + UTF-8).
- Setiap fase diakhiri `npm run lint`, `npm run build`, dan uji endpoint nyata.
