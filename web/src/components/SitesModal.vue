<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AppIcon from './AppIcon.vue';
import { api } from '../api';
import { state, toast } from '../store';
import type { SiteCatalog, SupportedSite } from '../types';

const emit = defineEmits<{
  (event: 'close'): void;
  (event: 'pick', url: string): void;
}>();

const PAGE = 120;

/** 先用常用站点占位，完整列表读完后再替换，避免弹窗先空白几秒 */
const catalog = ref<SiteCatalog>({
  total: state.sites.featured.length,
  extractorCount: 0,
  sites: [...state.sites.featured],
});
const loaded = ref(false);
const loading = ref(true);
const error = ref('');
const query = ref('');
const limit = ref(PAGE);

const filtered = computed<SupportedSite[]>(() => {
  const all = catalog.value.sites;
  const q = query.value.trim().toLowerCase();
  if (!q) return all;
  return all.filter((site) => site.label.toLowerCase().includes(q) || site.key.includes(q));
});

const rows = computed(() => filtered.value.slice(0, limit.value));
const rest = computed(() => Math.max(0, filtered.value.length - rows.value.length));

watch(query, () => {
  limit.value = PAGE;
});

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const result = await api.sites();
    catalog.value = result;
    loaded.value = true;
    if (result.error) error.value = result.error;
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '读取站点列表失败';
  } finally {
    loading.value = false;
  }
}

function pick(site: SupportedSite): void {
  if (site.example) {
    emit('pick', site.example);
    emit('close');
    return;
  }
  toast(`直接粘贴 ${site.label} 的视频页链接即可，yt-dlp 会自动识别。`, 'info');
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close');
}

onMounted(() => {
  void load();
  window.addEventListener('keydown', onKeydown);
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="modal wide" role="dialog" aria-modal="true" aria-label="支持的站点">
      <div class="modal-head">
        <div>
          <h2>支持的站点</h2>
          <p>B 站优先；其余链接由 yt-dlp 原版支持，不需要逐个适配。</p>
        </div>
        <button class="icon-btn" type="button" aria-label="关闭" @click="emit('close')">
          <AppIcon name="close" />
        </button>
      </div>

      <div class="modal-body">
        <div class="sites-toolbar">
          <input
            v-model="query"
            class="input sites-search"
            type="search"
            spellcheck="false"
            autofocus
            placeholder="搜索站点，例如 YouTube、TikTok、抖音…"
          />
          <span class="sites-meta">
            <template v-if="loaded">
              共 {{ catalog.total }} 个站点
              <template v-if="catalog.extractorCount"> · yt-dlp {{ catalog.extractorCount }} 个提取器</template>
            </template>
            <template v-else>正在读取全部站点…</template>
          </span>
        </div>

        <div v-if="error" class="sites-warning">
          <AppIcon name="alert" :size="14" style="flex: none; margin-top: 1px" />
          <span>{{ error }}</span>
        </div>

        <div v-if="loading && rows.length" class="sites-loading">
          <AppIcon name="refresh" :size="12" class="spin" />
          正在读取 yt-dlp 的完整站点列表，先显示常用站点…
        </div>

        <div class="sites-list">
          <button
            v-for="site in rows"
            :key="site.key"
            class="site-row"
            type="button"
            :title="site.example ? `填入示例：${site.example}` : `粘贴 ${site.label} 的链接即可`"
            @click="pick(site)"
          >
            <span class="site-row-main">
              <span class="site-row-label">
                {{ site.label }}
                <span v-if="site.key === 'bilibili'" class="site-badge">优先</span>
                <span v-else-if="site.featured" class="site-badge soft">常用</span>
              </span>
              <span class="site-row-key">{{ site.key }}</span>
              <span v-if="site.note" class="site-row-note">{{ site.note }}</span>
            </span>
            <span class="site-row-action">
              <template v-if="site.example">填入示例</template>
              <template v-else>直接粘贴链接</template>
            </span>
          </button>

          <div v-if="filtered.length === 0" class="sites-empty">
            没有匹配的站点。yt-dlp 未列出的站点也可能由通用提取器支持，直接粘贴链接试试。
          </div>

          <button v-if="rest > 0" class="sites-more" type="button" @click="limit += PAGE">
            还有 {{ rest }} 个站点，显示更多
          </button>
        </div>
      </div>

      <div class="modal-foot">
        <span class="muted" style="font-size: 11.5px; line-height: 1.6">
          列表来自当前安装的 yt-dlp；升级 yt-dlp 后会自动出现新站点。
        </span>
        <span class="spacer"></span>
        <button class="btn btn-ghost" type="button" @click="emit('close')">关闭</button>
      </div>
    </div>
  </div>
</template>
