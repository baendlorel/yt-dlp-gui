import { YtDlpProvider } from './ytdlpProvider.js';
import type { ProviderContext } from './types.js';

/** 从一段分享文案里挑出第一个 http(s) 链接 */
const URL_IN_TEXT = /https?:\/\/[^\s<>"'，。；、）)】]+/i;

/** 用户经常直接粘贴不带协议的网址，例如 youtu.be/xxx、www.bilibili.com/video/... */
const DOMAIN_LIKE = /^(?:[\w-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#].*)?$/i;

const WRAPPER_HEAD = /^[<「『“"'（(【[]+/;
const WRAPPER_TAIL = /[>」』”"'）)】\]]+$/;
const PUNCT_TAIL = /[.,;:!?，。；：！？、]+$/;

/**
 * 兜底适配器：yt-dlp 原版支持的任意站点。
 *
 * 不维护站点白名单，也不限制域名——只要 yt-dlp 认这个链接，就能解析和下载。
 * 站点专属的 URL 规则、Referer、清晰度映射由各自的 Provider 负责；
 * 这里只做“把用户粘贴的内容变成合法链接”这一层通用清洗。
 */
export class GenericProvider extends YtDlpProvider {
  id = 'generic';
  label = '通用站点';
  description = 'yt-dlp 原版支持的所有站点（YouTube、X、Vimeo、抖音……），无需逐个适配';
  examples = ['https://www.youtube.com/watch?v=...', 'https://x.com/.../status/...', 'https://vimeo.com/...'];
  priority = 1000;

  /** 永远兜底；registry 会按 priority 保证 B 站等专属适配器先匹配 */
  match(_url: string): boolean {
    return true;
  }

  async normalize(url: string, _ctx: ProviderContext): Promise<string> {
    let value = url.trim();
    if (!value) throw new Error('链接为空');

    // 复制分享文案时经常带着标题、表情和中文标点，只取其中的链接
    const embedded = value.match(URL_IN_TEXT);
    if (embedded?.[0]) value = embedded[0];
    value = value.replace(WRAPPER_HEAD, '').replace(WRAPPER_TAIL, '').replace(PUNCT_TAIL, '').trim();

    if (!value) throw new Error('链接为空');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value) && DOMAIN_LIKE.test(value)) {
      value = `https://${value}`;
    }
    return value;
  }
}
