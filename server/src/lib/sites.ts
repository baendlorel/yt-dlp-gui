import type { Engine } from './engine.js';
import { runCapture } from './ytdlp.js';

/**
 * yt-dlp 支持的站点目录。
 *
 * 目录的“全部站点”部分直接读当前安装的 yt-dlp（--list-extractors），
 * 所以升级 yt-dlp 后这里会自动跟着变，不存在写死的白名单。
 * 常用站点单独标注中文名和示例链接；B 站永远排第一个。
 */
export interface SupportedSite {
  /** 小写站点标识，用于去重 */
  key: string;
  /** 展示名 */
  label: string;
  /** 可直接填入输入框的示例链接（没有稳定示例的站点不填） */
  example?: string;
  /** 补充说明，例如当前版本标记为不可用 */
  note?: string;
  /** 是否属于常用站点 */
  featured?: boolean;
}

export interface SiteCatalog {
  /** 站点总数（常用 + yt-dlp 内置） */
  total: number;
  /** yt-dlp 报告的提取器数量（含同一站点的子提取器） */
  extractorCount: number;
  sites: SupportedSite[];
  error?: string;
}

/** 常用站点：顺序即展示顺序，B 站必须在第一个 */
export const FEATURED_SITES: SupportedSite[] = [
  {
    key: 'bilibili',
    label: '哔哩哔哩（B 站）',
    example: 'https://www.bilibili.com/video/BV1GJ411x7h7',
    featured: true,
  },
  {
    key: 'youtube',
    label: 'YouTube',
    example: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    featured: true,
  },
  { key: 'twitter', label: 'X（推特）', featured: true },
  { key: 'vimeo', label: 'Vimeo', featured: true },
  { key: 'tiktok', label: 'TikTok', featured: true },
  { key: 'douyin', label: '抖音', featured: true },
  { key: 'weibo', label: '微博', featured: true },
  { key: 'xiaohongshu', label: '小红书', featured: true },
  { key: 'acfun', label: 'AcFun', featured: true },
  { key: 'nicovideo', label: 'niconico', featured: true },
  { key: 'soundcloud', label: 'SoundCloud', featured: true },
  { key: 'twitch', label: 'Twitch', featured: true },
];

const FEATURED_KEYS = FEATURED_SITES.map((site) => site.key);
const CACHE_TTL_MS = 10 * 60_000;

let cache: { version: string; file: string; at: number; catalog: SiteCatalog } | null = null;

interface ExtractorEntry {
  key: string;
  label: string;
  note?: string;
}

/**
 * 读取 yt-dlp 的提取器列表。
 * 只保留站点级的根提取器（youtube / vimeo …），同一站点的子提取器
 * （youtube:playlist、twitter:card …）不重复列出；常用站点已单独展示。
 */
function parseExtractorList(stdout: string): { entries: ExtractorEntry[]; count: number } {
  const seen = new Set<string>();
  const entries: ExtractorEntry[] = [];
  let count = 0;

  for (const raw of stdout.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;
    count += 1;
    if (line === 'generic') continue;

    let note: string | undefined;
    const broken = line.match(/^(.*?)\s+\(CURRENTLY BROKEN\)$/i);
    if (broken?.[1]) {
      line = broken[1].trim();
      note = '当前 yt-dlp 版本标记为不可用';
    }

    // 只接收提取器 id；带空格的是说明文字，直接忽略
    if (!/^[A-Za-z0-9_.:-]+$/.test(line)) continue;
    const root = line.split(':')[0] ?? '';
    const key = root.toLowerCase();
    if (!key || key === 'generic' || seen.has(key)) continue;
    // 常用站点自己的提取器（BiliBiliBangumi 等）不重复出现
    if (FEATURED_KEYS.some((featured) => key === featured || key.startsWith(featured))) continue;

    seen.add(key);
    entries.push({ key, label: root, ...(note ? { note } : {}) });
  }

  entries.sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }));
  return { entries, count };
}

function fallbackCatalog(error?: string): SiteCatalog {
  return {
    total: FEATURED_SITES.length,
    extractorCount: 0,
    sites: FEATURED_SITES.map((site) => ({ ...site })),
    ...(error ? { error } : {}),
  };
}

export async function getSiteCatalog(engine: Engine): Promise<SiteCatalog> {
  const now = Date.now();
  if (
    cache &&
    cache.version === engine.version &&
    cache.file === engine.file &&
    now - cache.at < CACHE_TTL_MS
  ) {
    return cache.catalog;
  }

  const result = await runCapture(engine, ['--list-extractors'], { timeoutMs: 30_000 });
  if (result.code !== 0 && !result.stdout.trim()) {
    return fallbackCatalog(
      result.timedOut ? '读取 yt-dlp 站点列表超时，请稍后重试' : '读取 yt-dlp 站点列表失败',
    );
  }

  const { entries, count } = parseExtractorList(result.stdout);
  const catalog: SiteCatalog = {
    total: FEATURED_SITES.length + entries.length,
    extractorCount: count,
    sites: [
      ...FEATURED_SITES.map((site) => ({ ...site })),
      ...entries.map<SupportedSite>((entry) => ({ ...entry })),
    ],
  };

  cache = { version: engine.version, file: engine.file, at: now, catalog };
  return catalog;
}

/** 只返回常用站点，供首页站点提示使用（不启动子进程） */
export function featuredSites(): SupportedSite[] {
  return FEATURED_SITES.map((site) => ({ ...site }));
}
