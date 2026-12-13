FROM node:20-bookworm-slim

# Install ffmpeg, python3 (dibutuhkan yt-dlp), ca-certificates, dan curl
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    ca-certificates \
    curl \
  && curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp \
  && rm -rf /var/lib/apt/lists/*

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

EXPOSE 3001

CMD ["npm", "start"]
