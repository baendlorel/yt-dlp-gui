import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';

/**
 * Cookie 解析 / 校验 / 落盘。
 *
 * 设计原则：
 *  - 解析结果必须“可解释”：格式、命中的条目、为什么没用上，都返回给上层展示；
 *  - 任何失败都不能静默退化成“把路径当成 Cookie 值”；
 *  - 每个任务写自己的 cookies.txt（yt-dlp 退出时会把 Cookie 写回文件，
 *    共享文件在并发任务下会互相覆盖）。
 */
export const COOKIE_DOMAIN = '.bilibili.com';
const COOKIE_FILE_NAME = 'cookies.txt';
const MAX_COOKIE_FILE_BYTES = 2 * 1024 * 1024;
const MAX_INPUT_LENGTH = 16384;

const ATTRIBUTES = new Set([
  'domain',
  'path',
  'expires',
  'max-age',
  'secure',
  'httponly',
  'samesite',
  'priority',
  'partitioned',
  'version',
  'comment',
]);

const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** 浏览器导出的 Cookie 文件里常见的二级后缀，用来推断注册域 */
const TWO_PART_TLDS = new Set([
  'com.cn',
  'net.cn',
  'org.cn',
  'gov.cn',
  'edu.cn',
  'co.uk',
  'org.uk',
  'ac.uk',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.au',
  'net.au',
  'org.au',
  'co.kr',
  'or.kr',
  'com.tw',
  'com.hk',
  'com.sg',
  'com.br',
  'com.mx',
  'co.in',
  'co.nz',
  'com.tr',
  'com.ru',
  'co.za',
]);

const BILIBILI_SHORT_HOSTS = new Set(['b23.tv', 'bili2233.cn']);

export type CookieFormat = 'header' | 'value' | 'netscape' | 'json' | 'empty' | 'invalid';
export type CookieSource = 'batch' | 'settings' | 'none';

export interface CookiePair {
  name: string;
  value: string;
  /** Netscape / JSON 导出里带的域；请求头形式的 Cookie 没有域 */
  domain?: string;
}

export interface CookieAnalysis {
  format: CookieFormat;
  /** 输入是否是文件路径 */
  fromPath: boolean;
  path?: string;
  /** 解析出的全部条目 */
  pairs: CookiePair[];
  /** 与目标站点匹配、真正会随请求发出的条目 */
  applicable: CookiePair[];
  /** 仅条目名，永远不把值返回给前端 */
  names: string[];
  hasSessdata: boolean;
  warnings: string[];
  error?: string;
}

export interface CookieResolution {
  source: CookieSource;
  analysis: CookieAnalysis;
  /** 主界面 Cookie 解析失败、已回退到设置时的原因 */
  fallbackReason?: string;
}

// ── 基础工具 ─────────────────────────────────────────────

function clampInput(raw: string): string {
  return raw.length > MAX_INPUT_LENGTH ? raw.slice(0, MAX_INPUT_LENGTH) : raw;
}

function stripQuotes(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1);
  }
  return v;
}

function cleanValue(value: string): string {
  // Netscape 格式用制表符分隔字段，值里出现制表符/换行会破坏整行
  return value.replace(/[\t\r\n]/g, '').trim();
}

function normalizeDomain(domain: string): string {
  let value = domain.trim().toLowerCase();
  if (!value) return '';
  // 可能带端口（Chrome JSON 导出）
  value = value.replace(/:\d+$/, '');
  value = value.replace(/\.$/, '');
  return value;
}

function malformedValue(value: string): boolean {
  const v = value.trim().toLowerCase();
  return (
    !v ||
    /^(?:xxx+|\.\.\.|…|<.*>|\{.*\}|your[-_ ]?cookie|paste[-_ ]?here|你的|粘贴|填入|请填|sessdata)$/.test(v)
  );
}

export function baseDomain(host: string): string {
  const clean = normalizeDomain(host).replace(/^\./, '');
  if (!clean) return '';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(clean) || clean === 'localhost' || clean.includes(':')) return clean;
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  if (TWO_PART_TLDS.has(lastTwo)) return parts.slice(-3).join('.');
  return lastTwo;
}

export function isBilibiliHost(host: string | undefined): boolean {
  if (!host) return false;
  const h = normalizeDomain(host).replace(/^\./, '');
  return h === 'bilibili.com' || h.endsWith('.bilibili.com') || BILIBILI_SHORT_HOSTS.has(h);
}

/** 从链接 / 裸域名 / BV 号推断 Cookie 使用的站点主机 */
export function cookieHost(input: string | undefined): string | undefined {
  const value = input?.trim();
  if (!value) return undefined;
  if (/^(?:BV[0-9A-Za-z]{10}|av\d+)$/i.test(value)) return 'www.bilibili.com';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const host = normalizeDomain(new URL(withScheme).hostname);
    if (BILIBILI_SHORT_HOSTS.has(host)) return 'www.bilibili.com';
    return host || undefined;
  } catch {
    return undefined;
  }
}

/** 每个任务 / 预览项落盘的 Cookie 域名；请求头形式的 Cookie 需要补一个域 */
export function defaultCookieDomain(host: string | undefined): string {
  if (!host) return COOKIE_DOMAIN;
  if (isBilibiliHost(host)) return COOKIE_DOMAIN;
  const base = baseDomain(host);
  if (!base || base === host) return host;
  return `.${base}`;
}

export function cookieMatchesHost(domain: string | undefined, host: string | undefined): boolean {
  if (!host) return true;
  if (!domain) return true;
  const d = normalizeDomain(domain).replace(/^\./, '');
  const h = normalizeDomain(host).replace(/^\./, '');
  if (!d) return true;
  return h === d || h.endsWith(`.${d}`);
}

// ── 解析 ─────────────────────────────────────────────────

function pushPair(
  pairs: CookiePair[],
  seen: Set<string>,
  name: string,
  value: string,
  domain?: string,
): void {
  const key = (name ?? '').trim();
  if (!key || !COOKIE_NAME.test(key) || ATTRIBUTES.has(key.toLowerCase())) return;
  if (seen.has(key)) return;
  const val = cleanValue(value);
  if (val.length > 8192) return;
  seen.add(key);
  pairs.push(domain ? { name: key, value: val, domain: normalizeDomain(domain) } : { name: key, value: val });
}

/** 只在输入确实“像路径”时才读文件，绝不把读失败的路径当成 Cookie 值 */
function looksLikePath(value: string): boolean {
  const v = stripQuotes(value);
  if (!v || v.length > 1024) return false;
  if (/[\r\n\t]/.test(v)) return false;
  if (/^[A-Za-z]:[\\/]/.test(v)) return true;
  if (/^\\\\[^\\]/.test(v)) return true;
  if (/^(?:\.{1,2})[\\/]/.test(v)) return true;
  if (/^~[\\/]/.test(v)) return true;
  if (/^[\\/]/.test(v) && !v.includes('=') && !v.includes(';')) return true;
  if (/\.(?:txt|json)$/i.test(v) && !/[;=%]/.test(v)) return true;
  return false;
}

function expandPath(value: string): string {
  const v = stripQuotes(value);
  if (v === '~') return config.root;
  if (/^~[\\/]/.test(v)) return path.resolve(config.root, v.slice(2));
  return path.resolve(config.root, v);
}

function parseNetscape(text: string): CookiePair[] {
  const pairs: CookiePair[] = [];
  const seen = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine;
    if (!line.trim()) continue;
    if (line.startsWith('#HttpOnly_')) line = line.slice('#HttpOnly_'.length);
    else if (line.trimStart().startsWith('#')) continue;

    // 标准 Netscape：domain \t include \t path \t secure \t expires \t name \t value
    let fields = line.split('\t');
    if (fields.length < 7) {
      // 有些导出工具用连续空格分隔；仅在字段数对得上时兜底
      const spaced = line.trim().split(/\s+/);
      if (spaced.length < 7) continue;
      fields = spaced;
    }
    const domain = normalizeDomain(fields[0] ?? '');
    const name = (fields[5] ?? '').trim();
    const value = fields[6] ?? '';
    if (!domain || !name) continue;
    // 同一个文件里同名不同域是正常情况（如 www / api）
    const key = `${domain}\t${name}`;
    if (seen.has(key) || !COOKIE_NAME.test(name) || ATTRIBUTES.has(name.toLowerCase())) continue;
    const val = cleanValue(value);
    if (val.length > 8192) continue;
    seen.add(key);
    pairs.push({ name, value: val, domain });
  }
  return pairs;
}

function parseJsonCookies(text: string): CookiePair[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }

  const pairs: CookiePair[] = [];
  const seen = new Set<string>();
  const add = (item: Record<string, unknown>): void => {
    const name = typeof item.name === 'string' ? item.name : typeof item.Name === 'string' ? item.Name : '';
    const value = typeof item.value === 'string' ? item.value : typeof item.Value === 'string' ? item.Value : '';
    const domainRaw = item.domain ?? item.Domain ?? item.host ?? item.Host;
    const domain = typeof domainRaw === 'string' ? normalizeDomain(domainRaw) : '';
    const key = `${domain}\t${name}`;
    if (!name || !COOKIE_NAME.test(name) || ATTRIBUTES.has(name.toLowerCase())) return;
    if (seen.has(key)) return;
    const val = cleanValue(value);
    if (val.length > 8192) return;
    seen.add(key);
    pairs.push(domain ? { name, value: val, domain } : { name, value: val });
  };

  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && typeof item === 'object') add(item as Record<string, unknown>);
    }
    return pairs;
  }
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    if (Array.isArray(record.cookies)) {
      for (const item of record.cookies) {
        if (item && typeof item === 'object') add(item as Record<string, unknown>);
      }
      return pairs;
    }
    // { "SESSDATA": "...", "bili_jct": "..." } 形式的简单映射
    for (const [name, value] of Object.entries(record)) {
      if (typeof value !== 'string') continue;
      if (!COOKIE_NAME.test(name) || ATTRIBUTES.has(name.toLowerCase())) continue;
      if (seen.has(name)) continue;
      const val = cleanValue(value);
      if (val.length > 8192) continue;
      seen.add(name);
      pairs.push({ name, value: val });
    }
  }
  return pairs;
}

function parseHeaderPairs(text: string): CookiePair[] {
  const pairs: CookiePair[] = [];
  const seen = new Set<string>();
  let domain: string | undefined;
  const parts = text.split(/[;\r\n]+/);
  for (const chunk of parts) {
    const part = chunk.trim();
    if (!part) continue;
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    let value = part.slice(index + 1);
    if (ATTRIBUTES.has(name.toLowerCase())) {
      if (name.toLowerCase() === 'domain') domain = normalizeDomain(stripQuotes(value)) || undefined;
      continue;
    }
    value = stripQuotes(value);
    pushPair(pairs, seen, name, value, domain);
  }
  return pairs;
}

/** 从多行粘贴（一整段请求头）里挑出 Cookie 值 */
function extractCookieLine(body: string): string {
  if (!/\r?\n/.test(body)) return body;
  const lines = body.split(/\r?\n/).map((line) => line.trim());
  const cookieLine = lines.find((line) => /^cookie\s*:/i.test(line));
  if (cookieLine) return cookieLine.replace(/^cookie\s*:\s*/i, '');
  // 没有 Cookie: 行时，挑最像 Cookie 的那一行（含分号或等号）
  const candidate = lines
    .filter((line) => /[=;]/.test(line) && line.length > 8)
    .sort((a, b) => b.length - a.length)[0];
  return candidate ?? body;
}

function interpret(
  pairs: CookiePair[],
  format: CookieFormat,
  host: string | undefined,
  extra: { fromPath: boolean; path?: string; warnings?: string[]; error?: string },
): CookieAnalysis {
  const warnings = extra.warnings ? [...extra.warnings] : [];
  const applicable = pairs.filter((pair) => cookieMatchesHost(pair.domain, host));
  const names = applicable.map((pair) => pair.name);
  const sessdata = applicable.find((pair) => pair.name.toLowerCase() === 'sessdata');
  const lowerSessdata = applicable.find((pair) => pair.name === 'sessdata');

  if (host && pairs.length > 0 && applicable.length === 0) {
    warnings.push(`Cookie 里没有与 ${host} 匹配的条目（域不匹配）`);
  }
  if (lowerSessdata) {
    warnings.push('条目名是小写 sessdata，B 站只认大写 SESSDATA，请检查是不是手误');
  }
  const placeholder = applicable.find((pair) => malformedValue(pair.value));
  if (placeholder) {
    warnings.push(`条目 ${placeholder.name} 的值看起来是占位符，不是真实 Cookie`);
  }
  if (!extra.error && applicable.length > 0 && !sessdata && isBilibiliHost(host)) {
    warnings.push('没有 SESSDATA：B 站高清 / 会员 / 字幕等需要登录的内容仍会受限');
  }

  return {
    format,
    fromPath: extra.fromPath,
    path: extra.path,
    pairs,
    applicable,
    names,
    hasSessdata: Boolean(sessdata),
    /** 输入本身的问题（解析失败 / 文件读不了） */
    error: extra.error,
    /** 输入能用，但有需要提醒的地方（缺 SESSDATA、域不匹配、占位符） */
    warnings,
  };
}

export interface AnalyzeOptions {
  /** 目标链接或主机；用于判断哪些条目会真正发出去 */
  host?: string;
}

export function analyzeCookie(input: string, options: AnalyzeOptions = {}): CookieAnalysis {
  const host = options.host ? normalizeDomain(options.host).replace(/^\./, '') : undefined;
  const raw = clampInput(input ?? '').trim();
  if (!raw) {
    return interpret([], 'empty', host, { fromPath: false, warnings: ['没有填写 Cookie'] });
  }

  let text = raw;
  let fromPath = false;
  let filePath: string | undefined;

  if (looksLikePath(raw)) {
    filePath = expandPath(raw);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      return interpret([], 'invalid', host, {
        fromPath: true,
        path: filePath,
        error: `找不到 Cookie 文件：${filePath}`,
      });
    }
    if (!stat.isFile()) {
      return interpret([], 'invalid', host, {
        fromPath: true,
        path: filePath,
        error: `Cookie 路径不是文件：${filePath}`,
      });
    }
    if (stat.size > MAX_COOKIE_FILE_BYTES) {
      return interpret([], 'invalid', host, {
        fromPath: true,
        path: filePath,
        error: `Cookie 文件过大（${Math.round(stat.size / 1024)} KB），请先精简`,
      });
    }
    try {
      text = fs.readFileSync(filePath, 'utf8').trim();
    } catch (error) {
      return interpret([], 'invalid', host, {
        fromPath: true,
        path: filePath,
        error: `无法读取 Cookie 文件：${error instanceof Error ? error.message : String(error)}`,
      });
    }
    fromPath = true;
    if (!text) {
      return interpret([], 'empty', host, { fromPath: true, path: filePath, error: 'Cookie 文件是空的' });
    }
  }

  const body = extractCookieLine(text.replace(/^cookie\s*:\s*/i, '').trim());
  const looksJson = /^[[{]/.test(body);
  const looksNetscape = body.includes('\t') && body.split(/\r?\n/).some((line) => line.split('\t').length >= 7);

  if (looksJson) {
    const pairs = parseJsonCookies(body);
    if (pairs.length === 0) {
      return interpret([], 'json', host, {
        fromPath,
        path: filePath,
        error: 'JSON Cookie 里没有可识别的条目（应包含 name / value）',
      });
    }
    return interpret(pairs, 'json', host, { fromPath, path: filePath });
  }

  if (looksNetscape) {
    const pairs = parseNetscape(body);
    if (pairs.length === 0) {
      return interpret([], 'netscape', host, {
        fromPath,
        path: filePath,
        error: 'cookies.txt 里没有可识别的 Netscape 条目',
      });
    }
    return interpret(pairs, 'netscape', host, { fromPath, path: filePath });
  }

  if (!body.includes('=')) {
    // 只粘贴了值：只有明确是 B 站时才能安全地当作 SESSDATA
    if (!isBilibiliHost(host)) {
      return interpret([], 'value', host, {
        fromPath,
        path: filePath,
        error: '无法识别：缺少 “名称=值”；只粘贴单个值时只能用于 B 站（按 SESSDATA 处理）',
      });
    }
    return interpret(
      [{ name: 'SESSDATA', value: cleanValue(stripQuotes(body)) }],
      'value',
      host,
      { fromPath, path: filePath },
    );
  }

  const pairs = parseHeaderPairs(body);
  if (pairs.length === 0) {
    return interpret([], 'header', host, {
      fromPath,
      path: filePath,
      error: 'Cookie 里没有可识别的 “名称=值” 条目（可能包含了 Domain/Path 等属性之外的无效内容）',
    });
  }
  return interpret(pairs, 'header', host, { fromPath, path: filePath });
}

// ── 选择主界面 / 设置里的 Cookie ─────────────────────────

export function resolveCookieInput(
  batchRaw: string | undefined,
  settingsRaw: string | undefined,
  host: string | undefined,
): CookieResolution {
  const batchInput = (batchRaw ?? '').trim();
  const settingsInput = (settingsRaw ?? '').trim();

  if (batchInput) {
    const analysis = analyzeCookie(batchInput, { host });
    if (analysis.names.length > 0 && !analysis.error) {
      return { source: 'batch', analysis };
    }
    if (analysis.format === 'invalid') {
      // 路径不存在 / 文件读不了：明确报错，不静默换成设置里的 Cookie
      return { source: 'none', analysis };
    }
    const reason =
      analysis.error ??
      (analysis.format === 'empty'
        ? '主界面 Cookie 为空'
        : `主界面 Cookie 没有适用于 ${host ?? '该站点'} 的条目`);
    if (settingsInput) {
      const fallback = analyzeCookie(settingsInput, { host });
      if (fallback.names.length > 0 && !fallback.error) {
        return {
          source: 'settings',
          analysis: {
            ...fallback,
            warnings: [...fallback.warnings, `${reason}，已改用设置中的登录信息`],
          },
          fallbackReason: reason,
        };
      }
    }
    return { source: 'none', analysis: { ...analysis, error: analysis.error ?? reason }, fallbackReason: reason };
  }

  if (settingsInput) {
    const analysis = analyzeCookie(settingsInput, { host });
    if (analysis.names.length > 0 && !analysis.error) {
      return { source: 'settings', analysis };
    }
    return { source: 'none', analysis };
  }

  return { source: 'none', analysis: analyzeCookie('', { host }) };
}

// ── 请求头 / 文件 ────────────────────────────────────────

export function cookieHeaderFromAnalysis(analysis: CookieAnalysis): string | null {
  if (analysis.applicable.length === 0 || analysis.error) return null;
  return analysis.applicable.map((pair) => `${pair.name}=${pair.value}`).join('; ');
}

function writeEntries(
  analysis: CookieAnalysis,
  file: string,
  fallbackDomain: string,
  host: string | undefined,
): string | null {
  if (analysis.error || analysis.applicable.length === 0) {
    fs.rmSync(file, { force: true });
    return null;
  }

  const seen = new Set<string>();
  const lines: string[] = [];
  for (const pair of analysis.applicable) {
    const domain = normalizeDomain(pair.domain ?? fallbackDomain) || fallbackDomain;
    const key = `${domain}\t${pair.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(
      [
        domain,
        domain.startsWith('.') ? 'TRUE' : 'FALSE',
        '/',
        'FALSE',
        '0',
        pair.name,
        pair.value,
      ].join('\t'),
    );
  }
  if (lines.length === 0) {
    fs.rmSync(file, { force: true });
    return null;
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  const content = [
    '# Netscape HTTP Cookie File',
    '# Generated by BiliFlow. Contains login credentials; do not commit or share.',
    host ? `# Scoped for ${host}` : '',
    '',
    ...lines,
    '',
  ]
    .filter((line, index, all) => line !== '' || index === 3 || index === all.length - 1)
    .join('\n');

  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.renameSync(temp, file);
  } catch {
    // Windows 上目标文件被占用时 rename 可能失败，退化为覆盖写
    fs.rmSync(file, { force: true });
    fs.renameSync(temp, file);
  }
  return file;
}

export function cookieFilePath(): string {
  return path.join(config.dataDir, COOKIE_FILE_NAME);
}

/** 设置页的长期 Cookie，固定写入 data/cookies.txt（兼容旧文档 / 外部工具） */
export function writeCookieFile(raw: string): string | null {
  const analysis = analyzeCookie(raw);
  return writeEntries(analysis, cookieFilePath(), COOKIE_DOMAIN, undefined);
}

/** 给某个任务 / 预览项写 cookies.txt；域名按目标站点和条目本身的域决定 */
export function writeAnalysisCookieFile(
  analysis: CookieAnalysis,
  file: string,
  host: string | undefined,
): string | null {
  return writeEntries(analysis, file, defaultCookieDomain(host), host);
}

function taskCookiePath(taskId: string): string {
  const safe = taskId.replace(/[^A-Za-z0-9_-]/g, '') || randomUUID();
  return path.join(config.dataDir, 'batch-cookies', `task-${safe}.txt`);
}

function previewCookiePath(token: string): string {
  return path.join(config.dataDir, 'batch-cookies', `preview-${token}.txt`);
}

export function taskCookieFile(taskId: string, analysis: CookieAnalysis, host: string | undefined): string | null {
  return writeAnalysisCookieFile(analysis, taskCookiePath(taskId), host);
}

export function tempCookieFile(token: string, analysis: CookieAnalysis, host: string | undefined): string | null {
  return writeAnalysisCookieFile(analysis, previewCookiePath(token), host);
}

export function removeCookieFile(file: string | null | undefined): void {
  if (!file) return;
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* 文件可能仍被 yt-dlp 占用，启动时会统一清理 */
  }
}

/** 服务启动时清理上一轮遗留的临时 Cookie */export function clearBatchCookieFiles(): void {
  try {
    fs.rmSync(path.join(config.dataDir, 'batch-cookies'), { recursive: true, force: true });
  } catch {
    /* 占用中的文件留给下次启动清理 */
  }
}
