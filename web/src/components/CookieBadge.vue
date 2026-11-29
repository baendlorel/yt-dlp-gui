<script setup lang="ts">
import { computed } from 'vue';
import AppIcon from './AppIcon.vue';
import { cookieBadge } from '../cookie';
import type { TaskCookieInfo } from '../types';

const props = defineProps<{ info?: TaskCookieInfo; compact?: boolean }>();

const model = computed(() => cookieBadge(props.info));
const icon = computed(() => {
  switch (model.value?.tone) {
    case 'ok':
      return 'check' as const;
    case 'bad':
    case 'warn':
      return 'alert' as const;
    default:
      return 'link' as const;
  }
});
const title = computed(() => (model.value ? model.value.detail.join('\n') : ''));
</script>

<template>
  <span v-if="model" class="cookie-badge" :data-tone="model.tone" :title="title">
    <AppIcon :name="icon" :size="compact ? 11 : 12" />
    <span class="cookie-badge-text">{{ model.label }}</span>
  </span>
</template>
