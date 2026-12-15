# --- Deno binary (JS runtime untuk yt-dlp / n-challenge YouTube) ---
FROM denoland/deno:bin AS deno

# Node 22 wajib untuk server POT bgutil-ytdlp-pot-provider (engines: node >=22).
FROM node:22-bookworm-slim

# Perkakas sistem:
# - ffmpeg: merge video+audio & MP3
# - python3-pip: yt-dlp, plugin POT, curl-cffi
# - git + build-essential: build server POT (npm ci + tsc, termasuk canvas)
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    python3-pip \
    ca-certificates \
    curl \
    unzip \
    git \
    build-essential \
    pkg-config \
    libcairo2-dev \
    libpango1.0-dev \
    libjpeg62-turbo-dev \
    libgif-dev \
    librsvg2-dev \
  && rm -rf /var/lib/apt/lists/*

# Deno dari image resmi (tanpa installer interaktif)
COPY --from=deno /deno /usr/local/bin/deno
RUN chmod a+rx /usr/local/bin/deno

# yt-dlp + ekstra "default" agar yt-dlp-ejs (pemecah signature/n-challenge) ikut.
# curl-cffi dipasang terpisah: wajib untuk --impersonate (TikTok/Instagram).
RUN pip3 install --no-cache-dir --break-system-packages -U "yt-dlp[default]" curl-cffi

# Plugin PO Token: memberi token ke yt-dlp dari server bgutil di 127.0.0.1:4416.
RUN pip3 install --no-cache-dir --break-system-packages -U bgutil-ytdlp-pot-provider

# Server pembuat PO Token. Dijalankan oleh entrypoint, bukan diekspos ke publik.
ARG BGUTIL_VERSION=2.0.2
RUN git clone --depth 1 --single-branch --branch "${BGUTIL_VERSION}" \
      https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git /opt/bgutil \
  && cd /opt/bgutil/server \
  && npm ci \
  && npx tsc \
  && rm -rf /root/.npm

# Gagalkan build lebih awal kalau tool inti tidak tersedia.
RUN yt-dlp --version && node --version && deno --version && ffmpeg -version | head -n 1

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
ENV BGUTIL_POT_PORT=4416

EXPOSE 3001

ENTRYPOINT ["bash", "scripts/start-container.sh"]
