/** 画质档位。audio 表示只要音频。 */
export type QualityOption = 'max' | '2160' | '1440' | '1080' | '720' | '480' | '360' | 'audio';
export type CodecPreference = 'auto' | 'h264' | 'hevc' | 'av1';
export type AudioFormat = 'm4a' | 'mp3';

export interface DownloadOptions {
  quality: QualityOption;
  codec: CodecPreference;
  audioFormat: AudioFormat;
  /** 下载 CC / AI 字幕（B 站字幕需要登录） */
  subtitles: boolean;
  /** 下载弹幕 XML（B 站无需登录） */
  danmaku: boolean;
  /** 同时保存封面 */
  thumbnail: boolean;
  /** 同时保存 .info.json 元数据 */
  metadata: boolean;
  /** 是否把合集 / 分 P / 收藏夹展开成多条任务 */
  expandPlaylist: boolean;
  /** 单个链接最多展开多少条 */
  maxItems: number;
}

export type TaskStatus =
  | 'queued'
  | 'downloading'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'canceled';

export type CookieFormatKind = 'header' | 'value' | 'netscape' | 'json' | 'empty' | 'invalid';
export type CookieSourceKind = 'batch' | 'settings' | 'none';

/** 站点侧确认的登录态（目前只有 B 站会校验） */
export interface TaskLoginInfo {
  authenticated: boolean;
  username?: string;
  mid?: number;
  /** Cookie 里是否含 SESSDATA */
  sessdata: boolean;
  error?: string;
}

/** 这次任务实际是如何使用 Cookie 的，用于在任务行上展示 */
export interface TaskCookieInfo {
  source: CookieSourceKind;
  format: CookieFormatKind;
  /** 是否真的把 Cookie 传给了 yt-dlp */
  attached: boolean;
  /** 是否含 SESSDATA（B 站登录的关键条目） */
  sessdata?: boolean;
  /** 实际附带的条目名，永远不包含值 */
  names: string[];
  count: number;
  /** Cookie 生效的域 */
  domain?: string;
  /** 未生效 / 降级的原因 */
  note?: string;
  /** 是否已向站点校验过登录态 */
  checked?: boolean;
  login?: TaskLoginInfo;
  /** 解析过程中的提醒 */
  warnings?: string[];
}

export interface TaskProgress {
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  speed: number;
  eta: number | null;
  /** DASH 音视频是分段下载的，记录当前是第几段（视频=1，音频=2） */
  stream?: number;
}

export interface DownloadTask {
  id: string;
  batchId: string;
  providerId: string;
  providerLabel: string;
  url: string;
  /** 站点侧的媒体 ID（如 BV 号），用于定位落盘文件 */
  mediaId?: string;
  /** 实际下载到的视频编码（avc1 / hvc1 / av01 …），用于提示播放兼容性 */
  videoCodec?: string;
  title: string;
  uploader?: string;
  duration?: number;
  thumbnail?: string;
  webpageUrl?: string;
  playlistTitle?: string;
  playlistIndex?: number;
  status: TaskStatus;
  progress: TaskProgress;
  filePath?: string;
  error?: string;
  errorDetail?: string;
  logTail?: string;
  options: DownloadOptions;
  /** 本任务实际使用的 Cookie（来源、条目、登录校验结果） */
  cookie?: TaskCookieInfo;
  /** 本任务专属的 cookies.txt；仅在执行期间存在 */
  cookieFile?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  attempt: number;
}

export interface BatchError {
  input: string;
  message: string;
}

export interface DownloadBatch {
  id: string;
  createdAt: number;
  inputs: string[];
  options: DownloadOptions;
  taskIds: string[];
  errors: BatchError[];
  /** 链接解析中（展开合集等） */
  resolving: boolean;
  canceled: boolean;
}

export interface Settings {
  downloadDir: string;
  concurrency: number;
  fragmentConcurrency: number;
  maxPlaylistItems: number;
  /** B 站 SESSDATA 或完整 Cookie 字符串 */
  cookie: string;
  /** 总开关：关闭后任何站点都不发送 Cookie */
  enableCookie: boolean;
  ffmpegPath: string;
  ytdlpPath: string;
  pythonPath: string;
  organizeByProvider: boolean;
}

export type PublicSettings = Omit<Settings, 'cookie'> & {
  hasCookie: boolean;
  cookiePreview: string;
};

export interface AppState {
  version: 1;
  tasks: DownloadTask[];
  batches: DownloadBatch[];
  settings: Settings;
}

export interface MediaItem {
  url: string;
  id?: string;
  title?: string;
  uploader?: string;
  duration?: number;
  thumbnail?: string;
  webpageUrl?: string;
  playlistTitle?: string;
  playlistIndex?: number;
}

export interface ExpandResult {
  items: MediaItem[];
  playlistTitle?: string;
}

export function defaultOptions(maxItems = 300): DownloadOptions {
  return {
    quality: 'max',
    codec: 'h264',
    audioFormat: 'm4a',
    subtitles: false,
    danmaku: false,
    thumbnail: false,
    metadata: false,
    expandPlaylist: true,
    maxItems,
  };
}

export function normalizeOptions(input: unknown, maxItemsFallback = 300): DownloadOptions {
  const raw = (input ?? {}) as Partial<DownloadOptions>;
  const base = defaultOptions(maxItemsFallback);
  const qualities: QualityOption[] = ['max', '2160', '1440', '1080', '720', '480', '360', 'audio'];
  const codecs: CodecPreference[] = ['auto', 'h264', 'hevc', 'av1'];
  const audioFormats: AudioFormat[] = ['m4a', 'mp3'];
  return {
    quality: qualities.includes(raw.quality as QualityOption) ? (raw.quality as QualityOption) : base.quality,
    codec: codecs.includes(raw.codec as CodecPreference) ? (raw.codec as CodecPreference) : base.codec,
    audioFormat: audioFormats.includes(raw.audioFormat as AudioFormat)
      ? (raw.audioFormat as AudioFormat)
      : base.audioFormat,
    subtitles: Boolean(raw.subtitles),
    danmaku: Boolean(raw.danmaku),
    thumbnail: Boolean(raw.thumbnail),
    metadata: Boolean(raw.metadata),
    expandPlaylist: raw.expandPlaylist !== false,
    maxItems: clampInt(raw.maxItems, 1, 500, maxItemsFallback),
  };
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}
