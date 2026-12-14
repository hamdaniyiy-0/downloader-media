const URL_EXTRACT_REGEX = /https?:\/\/[^\s<>"'`]+/gi;

/**
 * Extracts clean HTTP(S) URLs from mixed mobile share text (e.g. "Cek video ini https://vt.tiktok.com/...").
 */
export function extractUrlsFromText(raw: string): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];

  for (const line of raw.split(/\r?\n/)) {
    const matches = line.match(URL_EXTRACT_REGEX);
    if (matches && matches.length > 0) {
      for (const match of matches) {
        const cleaned = match.replace(/[),.!?;:\]}]+$/, '').trim();
        if (!cleaned || seen.has(cleaned)) continue;
        seen.add(cleaned);
        urls.push(cleaned);
      }
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    urls.push(trimmed);
  }

  return urls;
}

/**
 * Deteksi tautan playlist YouTube murni (bukan video dengan parameter list).
 */
export function isYouTubePlaylistUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    if (
      ![
        'youtube.com',
        'www.youtube.com',
        'm.youtube.com',
        'music.youtube.com',
        'youtu.be',
      ].includes(host)
    ) {
      return false;
    }
    return url.searchParams.has('list') && !url.searchParams.has('v');
  } catch {
    return false;
  }
}
