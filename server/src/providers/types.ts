import type { DownloadOptions, ExpandResult, MediaItem, Settings } from '../types.js';
import type { Engine } from '../lib/engine.js';
import type { CookieAnalysis, CookieResolution, CookieSource } from '../lib/cookies.js';

export interface ProviderContext {
  engine: Engine;
  settings: Settings;
  /** 本次任务在主页填写的 Cookie（解析失败时会被忽略，不会覆盖设置里的登录信息） */
  cookie?: string;
  /** 已解析好的 Cookie：来源、命中的条目、是否含 SESSDATA */
  cookieSource?: CookieSource;
  cookieAnalysis?: CookieAnalysis;
  /** 目标链接或主机，用于按域筛选 Cookie 条目 */
  cookieHost?: string;
  /** 本任务专属的 cookies.txt（yt-dlp 会把 Cookie 写回文件，不能跨任务共享） */
  cookieFile?: string;
  /** 批次 ID */
  batchId?: string;
  signal?: AbortSignal;
}

export interface CookieUsage {
  /** 实际传给鉴权接口 / yt-dlp 的 Cookie 域名 */
  domain?: string;
  /** 是否真的带上了 Cookie */
  attached: boolean;
  /** 是否含 SESSDATA（B 站登录态的关键条目） */
  sessdata?: boolean;
  /** 请求头 / 文件里实际包含的条目名 */
  names: string[];
  /** 未附带 Cookie 的原因 */
  note?: string;
}

/** 每个站点在任务上展示的 Cookie 使用结果 */
export interface CookieReport extends CookieUsage {
  source: CookieSource;
}

export interface ProviderRunResult {
  /** 站点侧是否确认已登录（B 站会调 nav 接口验证） */
  login?: {
    authenticated: boolean;
    username?: string;
    mid?: number;
    sessdata: boolean;
    error?: string;
  };
}

/**
 * 站点适配器接口。
 *
 * 新增站点时：实现 match / normalize / expand / downloadArgs 四件事，
 * 然后在 registry 里注册即可；队列、批量、进度、持久化、前端无需改动。
 * 只依赖 yt-dlp 通用能力的站点可以直接继承 GenericProvider。
 */
export interface Provider {
  id: string;
  label: string;
  description: string;
  examples: string[];
  /** 数值越小越优先匹配 */
  priority: number;
  match(url: string): boolean;
  normalize(url: string, ctx: ProviderContext): Promise<string>;
  expand(url: string, ctx: ProviderContext): Promise<ExpandResult>;
  /** 返回 yt-dlp 参数（不含 python/可执行文件本身） */
  downloadArgs(item: MediaItem, options: DownloadOptions, ctx: ProviderContext): string[];
  /** 本次下载实际如何使用了 Cookie（供任务行展示） */
  cookieReport(item: MediaItem, ctx: ProviderContext): CookieReport;
  /** 解析成功后的一次性回调：B 站会在这里确认登录态 */
  verifyAuth?(url: string, ctx: ProviderContext): Promise<ProviderRunResult | undefined>;
  /** 该站点下载文件的落盘目录 */
  outputDir(settings: Settings): string;
  /** 把 yt-dlp 的原始报错转成面向用户的中文提示 */
  friendlyError(stderr: string): string;
}

export type { CookieAnalysis, CookieResolution, CookieSource };
