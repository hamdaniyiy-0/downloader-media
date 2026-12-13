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
