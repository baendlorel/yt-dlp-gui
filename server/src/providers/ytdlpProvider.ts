import fs from 'node:fs';
import path from 'node:path';
import {
  cookieHeaderFromAnalysis,
  cookieHost,
  defaultCookieDomain,
  isBilibiliHost,
} from '../lib/cookies.js';
import type { DownloadOptions, ExpandResult, MediaItem, Settings } from '../types.js';
import type { Engine } from '../lib/engine.js';
import { runCapture } from '../lib/ytdlp.js';
import type { CookieReport, CookieUsage, Provider, ProviderContext } from './types.js';

const PROGRESS_TEMPLATE =
  'download:PROGRESS|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|' +
  '%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|' +
  '%(progress.fragment_index)s|%(progress.fragment_count)s';

const FORMAT_TEMPLATE = '%(title).120B [%(id)s].%(ext)s';

interface RawEntry {
  id?: string;
  title?: string;
  fulltitle?: string;
  url?: string;
  webpage_url?: string;
  original_url?: string;
  uploader?: string;
  channel?: string;
  creator?: string;
  duration?: number | null;
  thumbnail?: string;
  thumbnails?: Array<{ url?: string }>;
  playlist_index?: number;
  _type?: string;
  entries?: RawEntry[];
  playlist_title?: string;
  [key: string]: unknown;
}

/**
 * 编码筛选。B 站等站点的 HEVC 可能是 hvc1（Apple/MP4 常见）而不是 hev1，
 * 只写 hev1 会匹配不到，最后静默回退到 AV1——不少播放器解 AV1 会卡顿。
 */
const CODEC_FILTER: Record<string, string[]> = {
  h264: ['[vcodec^=avc1]'],
  hevc: ['[vcodec^=hvc1]', '[vcodec^=hev1]'],
  av1: ['[vcodec^=av01]'],
  auto: [],
};

/** 从 yt-dlp 的 stderr 尾部挑几行可读的报错，去掉进度行与 ERROR 前缀 */
export function lastErrorLines(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !line.startsWith('[download]') &&
        !line.startsWith('PROGRESS') &&
        !line.startsWith('WARNING:'),
    );
  return lines
    .slice(-3)
    .join(' ')
    .replace(/^ERROR:\s*/i, '')
    .slice(0, 500);
}

export function cookieUsageNote(ctx: ProviderContext): string | undefined {
  const analysis = ctx.cookieAnalysis;
  if (!analysis) return '没有可用的 Cookie';
  if (analysis.error) return analysis.error;
  if (analysis.format === 'empty') return '没有填写 Cookie';
  if (analysis.pairs.length === 0) return 'Cookie 里没有可识别的条目';
  if (analysis.applicable.length === 0) return 'Cookie 与目标站点域名不匹配，未发送';
  return undefined;
}

/**
 * 基于 yt-dlp 的通用适配器基类。
 * 子类通常只需要覆盖 match/normalize 与少量参数即可获得完整下载能力。
 */
export class YtDlpProvider implements Provider {
  id = 'generic';
  label = '通用站点';
  description = '由 yt-dlp 支持的任意站点，使用通用解析规则';
  examples = ['https://www.youtube.com/watch?v=...'];
  priority = 1000;

  match(url: string): boolean {
    return /^https?:\/\//i.test(url);
  }

  async normalize(url: string, _ctx: ProviderContext): Promise<string> {
    return url.trim();
  }

  protected extraExpandArgs(ctx: ProviderContext): string[] {
    return this.cookiePlan(ctx).args;
  }

  protected extraDownloadArgs(item: MediaItem, _options: DownloadOptions, ctx: ProviderContext): string[] {
    return this.cookiePlan(item.url, ctx).args;
  }

  /**
   * Cookie 优先进 cookies.txt，并按目标站点的注册域补全域名，
   * 这样 api. / youtubei. 等子域也能带上登录态。
   *
   * 以请求头（--add-header Cookie:）形式传入被 yt-dlp 标为 Deprecated Feature：
   * 它要求同一进程里没有 cookiejar，而且只能作用于输入域名。所以只有在
   * 无法写文件时才退回请求头，并且那种情况下不再同时传 --cookies。
   */
  protected cookiePlan(urlOrCtx: string | ProviderContext, ctxArg?: ProviderContext): {
    args: string[];
    usage: CookieUsage;
  } {
    const ctx = typeof urlOrCtx === 'string' ? (ctxArg as ProviderContext) : urlOrCtx;
    const url = typeof urlOrCtx === 'string' ? urlOrCtx : undefined;
    const analysis = ctx.cookieAnalysis;
    const host = ctx.cookieHost;
    if (!analysis || analysis.error || analysis.applicable.length === 0) {
      return { args: [], usage: { attached: false, names: [], note: cookieUsageNote(ctx) } };
    }

    const names = analysis.applicable.map((pair) => pair.name);
    const sessdata = isBilibiliHost(host) ? analysis.hasSessdata : undefined;

    if (ctx.cookieFile) {
      return {
        args: ['--cookies', ctx.cookieFile],
        usage: { domain: defaultCookieDomain(host), attached: true, sessdata, names },
      };
    }

    const header = cookieHeaderFromAnalysis(analysis);
    if (!header) {
      return { args: [], usage: { attached: false, names, note: cookieUsageNote(ctx) } };
    }
    return {
      args: ['--add-header', `Cookie:${header}`],
      usage: {
        // 请求头形式由 yt-dlp 限定到输入 URL 的域名，这里按实际 URL 展示
        domain: cookieHost(url) ?? host,
        attached: true,
        sessdata,
        names,
        note: '以请求头形式发送，仅作用于该域名',
      },
    };
  }

  cookieReport(item: MediaItem, ctx: ProviderContext): CookieReport {
    return { source: ctx.cookieSource ?? 'none', ...this.cookiePlan(item.url, ctx).usage };
  }

  protected subtitleLangs(): string {
    return 'zh-CN,zh-Hans,zh,en,en-US';
  }

  /**
   * 字幕 / 弹幕参数。通用站点默认连自动字幕一起下载（YouTube 等站点
   * 大部分字幕是自动生成的）；B 站会覆盖这个方法追加弹幕。
   */
  protected subtitleArgs(options: DownloadOptions): string[] {
    if (!options.subtitles) return [];
    return ['--write-subs', '--write-auto-subs', '--sub-langs', this.subtitleLangs()];
  }

  protected entryUrl(entry: RawEntry, fallback: string): string {
    const candidate = entry.webpage_url || entry.url || entry.original_url;
    return typeof candidate === 'string' && /^https?:\/\//i.test(candidate) ? candidate : fallback;
  }

  protected toItem(entry: RawEntry, parentUrl: string, index?: number, playlistTitle?: string): MediaItem {
    const thumb =
      entry.thumbnail ||
      (Array.isArray(entry.thumbnails) ? entry.thumbnails.find((t) => t?.url)?.url : undefined) ||
      undefined;
    return {
      url: this.entryUrl(entry, parentUrl),
      id: typeof entry.id === 'string' ? entry.id : undefined,
      title:
        (typeof entry.title === 'string' && entry.title.trim()) ||
        (typeof entry.fulltitle === 'string' && entry.fulltitle.trim()) ||
        (typeof entry.id === 'string' ? entry.id : undefined) ||
        '未命名媒体',
      uploader:
        (typeof entry.uploader === 'string' && entry.uploader) ||
        (typeof entry.channel === 'string' && entry.channel) ||
        (typeof entry.creator === 'string' && entry.creator) ||
        undefined,
      duration: typeof entry.duration === 'number' ? entry.duration : undefined,
      thumbnail: thumb,
      webpageUrl: typeof entry.webpage_url === 'string' ? entry.webpage_url : undefined,
      playlistTitle,
      playlistIndex: typeof entry.playlist_index === 'number' ? entry.playlist_index : index,
    };
  }

  async expand(url: string, ctx: ProviderContext): Promise<ExpandResult> {
    const max = Math.max(1, Math.min(500, ctx.settings.maxPlaylistItems));
    const result = await runCapture(
      ctx.engine,
      [
        '-J',
        '--flat-playlist',
        '--no-warnings',
        '--no-progress',
        '--playlist-end',
        String(max),
        ...this.extraExpandArgs(ctx),
        url,
      ],
      { signal: ctx.signal, timeoutMs: 180000 },
    );

    if (result.aborted) throw new Error('解析已取消');
    if (result.timedOut) throw new Error('解析超时（180 秒），链接可能包含过多条目');
    if (!result.stdout.trim()) {
      throw new Error(this.friendlyError(result.stderrTail) || '解析失败：没有返回数据');
    }

    let data: RawEntry | null;
    try {
      data = JSON.parse(result.stdout) as RawEntry | null;
    } catch {
      throw new Error(this.friendlyError(result.stderrTail) || '解析失败：yt-dlp 返回了无法识别的数据');
    }
    if (!data || typeof data !== 'object') {
      throw new Error(this.friendlyError(result.stderrTail) || '解析失败：视频不存在、已删除或需要登录');
    }

    const isPlaylist = data._type === 'playlist' || Array.isArray(data.entries);
    if (!isPlaylist) {
      return { items: [this.toItem(data, url)] };
    }

    const entries = (Array.isArray(data.entries) ? data.entries : []).filter(
      (entry): entry is RawEntry => Boolean(entry) && typeof entry === 'object',
    );
    const playlistTitle = typeof data.title === 'string' ? data.title : undefined;
    const items = entries.slice(0, max).map((entry, index) => this.toItem(entry, url, index, playlistTitle));
    if (items.length === 0) {
      throw new Error('链接解析结果为空（可能需要登录或该合集不可见）');
    }
    return { items, playlistTitle };
  }

  protected formatArgs(options: DownloadOptions): string[] {
    if (options.quality === 'audio') {
      // 选 M4A 时优先挑 m4a 音频轨（YouTube 的默认最佳音轨是 webm/opus）；
      // 站点没有 m4a 时再回退到任意最佳音轨。
      const preferred = options.audioFormat === 'mp3' ? 'ba/b' : 'ba[ext=m4a]/ba/b';
      const args = ['-f', preferred];
      if (options.audioFormat === 'mp3') {
        args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
      }
      return args;
    }

    const height = options.quality === 'max' ? 0 : Number(options.quality);
    const cap = height > 0 ? `[height<=${height}]` : '';

    // 首选用户选的编码；没有时优先回退到兼容性最好的 H.264，最后才回退任意编码
    const filters = [...(CODEC_FILTER[options.codec] ?? [])];
    if (options.codec !== 'h264') filters.push('[vcodec^=avc1]');
    const selectors = [
      ...new Set([...filters.map((filter) => `bv*${cap}${filter}`), `bv*${cap}`]),
    ];

    const args = ['-f', `${selectors.map((selector) => `${selector}+ba`).join('/')}/b`, '--merge-output-format', 'mp4'];
    return args;
  }

  outputDir(settings: Settings): string {
    const base = path.resolve(settings.downloadDir);
    const dir = settings.organizeByProvider ? path.join(base, this.id) : base;
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  downloadArgs(item: MediaItem, options: DownloadOptions, ctx: ProviderContext): string[] {
    const dir = this.outputDir(ctx.settings);
    const args: string[] = [
      '--no-colors',
      '--newline',
      '--no-warnings',
      '--no-playlist',
      ...(process.platform === 'win32' ? ['--windows-filenames'] : []),
      // 重试 / 换编码重下时覆盖同名文件，而不是直接跳过
      '--force-overwrites',
      '--no-mtime',
      '--retries',
      '10',
      '--fragment-retries',
      '10',
      '--retry-sleep',
      '2',
      '--concurrent-fragments',
      String(Math.max(1, ctx.settings.fragmentConcurrency)),
      '--paths',
      `home:${dir}`,
      '--output',
      FORMAT_TEMPLATE,
      '--progress',
      '--progress-template',
      PROGRESS_TEMPLATE,
      '--print',
      'after_move:FILE|%(filepath)s',
      '--print',
      'after_move:VCODEC|%(vcodec)s',
      ...this.formatArgs(options),
    ];

    if (ctx.engine.ffmpegPath) {
      args.push('--ffmpeg-location', ctx.engine.ffmpegPath);
    }
    args.push(...this.subtitleArgs(options));
    if (options.thumbnail) {
      args.push('--write-thumbnail');
    }
    if (options.metadata) {
      args.push('--write-info-json');
    }

    args.push(...this.extraDownloadArgs(item, options, ctx));
    args.push(item.url);
    return args;
  }

  /**
   * 把 yt-dlp 的英文报错翻译成可操作的中文提示。
   *
   * 这里是站点无关的通用版本：YouTube、X、Vimeo、抖音……都走这套。
   * B 站会在子类里先用 SESSDATA / 大会员 / 412 等站点专属规则覆盖。
   */
  friendlyError(stderr: string): string {
    const text = stderr.toLowerCase();
    if (!text.trim()) return '';
    if (text.includes('ffmpeg') && (text.includes('not found') || text.includes('not installed'))) {
      return '未找到 ffmpeg：该视频的音视频是分离流，需要 ffmpeg 合并，请在设置中指定 ffmpeg 路径。';
    }
    if (text.includes('drm') || text.includes('protected by')) {
      return '该内容受 DRM 保护，yt-dlp 无法下载。';
    }
    if (text.includes('http error 403') || text.includes('forbidden')) {
      return '请求被拒绝（403）：可能需要登录 Cookie，或该站点有防盗链 / 地区限制。';
    }
    if (text.includes('http error 429') || text.includes('too many requests')) {
      return '请求过于频繁（429）：请稍后重试，或降低并发与分片数。';
    }
    if (text.includes('http error 404') || text.includes('not found')) {
      return '内容不存在或已被删除（404），请检查链接。';
    }
    if (
      text.includes('private video') ||
      text.includes('members-only') ||
      text.includes('members only') ||
      text.includes('premium') ||
      text.includes('subscription')
    ) {
      return '该内容需要登录或付费会员权限，请提供对应站点的 Cookie 后重试。';
    }
    if (text.includes('login') || text.includes('sign in') || text.includes('cookies') || text.includes('authentication')) {
      return '需要登录信息：请在主界面的 Cookie 输入框填写该站点导出的 Cookie（不同站点请分开提交）。';
    }
    if (text.includes('not available in your country') || text.includes('geo') || text.includes('region')) {
      return '该内容有地区限制，当前网络无法访问。';
    }
    if (text.includes('requested format is not available')) {
      return '该清晰度不可用（可能需要登录），请降低画质或换个编码后重试。';
    }
    if (text.includes('unsupported url')) {
      return 'yt-dlp 无法识别这个链接：请确认它指向具体视频 / 音频页面，而不是首页或搜索结果。';
    }
    if (text.includes('unable to download webpage') || text.includes('failed to resolve')) {
      return '无法访问该链接，请检查链接是否有效、站点是否可访问。';
    }
    if (text.includes('video unavailable') || text.includes('not available')) {
      return '内容不可用（可能已删除、地区限制或需要登录）。';
    }
    return lastErrorLines(stderr);
  }
}
