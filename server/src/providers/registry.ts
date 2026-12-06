import type { Settings } from '../types.js';
import type { Provider } from './types.js';
import { BilibiliProvider } from './bilibili.js';
import { GenericProvider } from './generic.js';

export class ProviderRegistry {
  private readonly providers: Provider[];

  constructor(providers: Provider[]) {
    // priority 越小越先匹配；B 站是 1，generic 是 1000，永远排在最后兜底
    this.providers = [...providers].sort((a, b) => a.priority - b.priority);
  }

  list(): Provider[] {
    return this.providers;
  }

  get(id: string): Provider | undefined {
    return this.providers.find((provider) => provider.id === id);
  }

  /** 按优先级匹配，generic 永远兜底 */
  match(url: string): Provider {
    return this.providers.find((provider) => provider.match(url)) ?? this.generic();
  }

  private generic(): Provider {
    const fallback = this.providers.find((provider) => provider.id === 'generic');
    if (!fallback) throw new Error('未配置兜底适配器');
    return fallback;
  }

  outputDirFor(id: string, settings: Settings): string {
    const provider = this.get(id) ?? this.generic();
    return provider.outputDir(settings);
  }
}

export function createRegistry(): ProviderRegistry {
  // 顺序只是声明顺序；真正的匹配顺序由 priority 决定
  return new ProviderRegistry([new BilibiliProvider(), new GenericProvider()]);
}
