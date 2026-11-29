import type { TaskCookieInfo } from './types';

export type CookieTone = 'ok' | 'bad' | 'warn' | 'info' | 'muted';

export interface CookieBadgeModel {
  tone: CookieTone;
  label: string;
  /** 悬停时展示的细节，每行一条 */
  detail: string[];
}

const FORMAT_TEXT: Record<string, string> = {
  header: 'Cookie 头',
  value: '单个值',
  netscape: 'cookies.txt',
  json: 'JSON 导出',
  empty: '未填写',
  invalid: '无法识别',
};

const SOURCE_TEXT: Record<string, string> = {
  batch: '主界面输入',
  settings: '设置中保存',
  none: '未使用',
};

export function cookieFormatText(format: string | undefined): string {
  return FORMAT_TEXT[format ?? ''] ?? format ?? '';
}

export function cookieSourceText(source: string | undefined): string {
  return SOURCE_TEXT[source ?? ''] ?? '';
}

export function cookieDetailLines(info: TaskCookieInfo): string[] {
  const lines: string[] = [];
  lines.push(`来源：${cookieSourceText(info.source)}`);
  if (info.format) lines.push(`格式：${cookieFormatText(info.format)}`);
  if (info.attached) {
    lines.push(`附带条目（${info.count}）：${info.names.slice(0, 12).join('、') || '—'}${info.count > 12 ? ' …' : ''}`);
    if (info.domain) lines.push(`作用域：${info.domain}`);
  }
  if (info.sessdata === false && info.attached) lines.push('没有 SESSDATA：B 站视为未登录');
  if (info.login) {
    lines.push(
      info.login.authenticated
        ? `站点校验：已登录${info.login.username ? `（${info.login.username}）` : ''}`
        : `站点校验：未登录${info.login.error ? `（${info.login.error}）` : ''}`,
    );
  } else if (info.attached) {
    lines.push('尚未做站点登录校验');
  }
  if (info.note) lines.push(info.note);
  for (const warning of info.warnings ?? []) {
    if (warning !== info.note) lines.push(warning);
  }
  return lines;
}

/**
 * 把一个任务的 Cookie 使用情况压成徽章。
 * 返回 null 表示“本来就没配 Cookie”，不显示，避免刷屏。
 */
export function cookieBadge(info: TaskCookieInfo | undefined): CookieBadgeModel | null {
  if (!info) return null;
  const detail = cookieDetailLines(info);

  if (!info.attached) {
    // 没填 Cookie 也没出错：不显示
    if (info.source === 'none' && !info.note && info.format !== 'invalid') return null;
    const invalid = info.format === 'invalid';
    return {
      tone: invalid ? 'bad' : 'muted',
      label: invalid ? 'Cookie 无效' : '未带 Cookie',
      detail,
    };
  }

  if (info.login) {
    if (info.login.authenticated) {
      return {
        tone: 'ok',
        label: `Cookie 已登录${info.login.username ? ` · ${info.login.username}` : ''}`,
        detail,
      };
    }
    return {
      tone: 'bad',
      label: info.login.sessdata ? 'Cookie 登录失效' : 'Cookie 未含 SESSDATA',
      detail,
    };
  }

  if (info.sessdata === false && info.source !== 'none') {
    return { tone: 'warn', label: 'Cookie 无 SESSDATA', detail };
  }
  const warned = (info.warnings ?? []).some((warning) => warning.includes('已改用'));
  if (warned) {
    return { tone: 'warn', label: `已回退到设置 Cookie（${info.count} 项）`, detail };
  }
  return {
    tone: 'info',
    label: `已带 Cookie（${info.count} 项）`,
    detail,
  };
}
