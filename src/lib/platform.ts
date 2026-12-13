import type { Platform } from './types';
import { extractUrlsFromText } from './url';

const HOSTS: Record<string, Platform> = {
  'youtube.com': 'youtube',
  'www.youtube.com': 'youtube',
  'm.youtube.com': 'youtube',
  'music.youtube.com': 'youtube',
  'youtu.be': 'youtube',
  'tiktok.com': 'tiktok',
  'www.tiktok.com': 'tiktok',
  'vm.tiktok.com': 'tiktok',
  'vt.tiktok.com': 'tiktok',
  'm.tiktok.com': 'tiktok',
  'instagram.com': 'instagram',
  'www.instagram.com': 'instagram',
  'instagr.am': 'instagram',
};

export function detectPlatform(rawUrl: string): Platform | null {
  try {
    const candidate = extractUrlsFromText(rawUrl)[0] ?? rawUrl.trim();
    const url = new URL(candidate);
    if (url.protocol !== 'https:') return null;
    return HOSTS[url.hostname.toLowerCase()] ?? null;
  } catch {
    return null;
  }
}

export const PLATFORM_LABELS: Record<Platform, string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  instagram: 'Instagram',
};

export function platformLabel(platform: Platform): string {
  return PLATFORM_LABELS[platform];
}
