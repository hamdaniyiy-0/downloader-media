# --- Deno binary (untuk JS runtime / n-challenge YouTube) ---
FROM denoland/deno:bin AS deno

FROM node:20-bookworm-slim

# ffmpeg untuk merge/MP3, python3-pip untuk yt-dlp[default] (termasuk yt-dlp-ejs),
# unzip & curl untuk perkakas pendukung.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    python3-pip \
    ca-certificates \
    curl \
    unzip \
  && rm -rf /var/lib/apt/lists/*

# Deno dari image resmi (tanpa installer interaktif)
COPY --from=deno /deno /usr/local/bin/deno
RUN chmod a+rx /usr/local/bin/deno

# yt-dlp + ekstra "default" agar yt-dlp-ejs (pemecah signature/n-challenge) ikut.
# curl-cffi dipasang terpisah: wajib untuk --impersonate (TikTok/Instagram).
RUN pip3 install --no-cache-dir --break-system-packages -U "yt-dlp[default]" curl-cffi

# Gagalkan build lebih awal kalau tool inti tidak tersedia.
RUN yt-dlp --version && deno --version && ffmpeg -version | head -n 1

WORKDIR /app

# Install dependensi terlebih dahulu agar layer cache optimal
COPY package*.json ./
RUN npm ci

# Salin seluruh source code
COPY . .

# Pastikan frontend memanggil API pada domain yang sama (same-origin)
ENV VITE_API_BASE_URL=""
ENV VITE_BASE_PATH="/"
RUN npm run build

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV YTDLP_BIN=yt-dlp
ENV YTDLP_JS_RUNTIME=deno

EXPOSE 3001

CMD ["npm", "start"]
