<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import { ref, watch } from "vue";
import { copyText } from "../copy.ts";
import { en } from "../i18n/en.ts";
import type { NginxClient } from "../nginx-client.ts";
import AppDialog from "./AppDialog.vue";

const props = defineProps<{ site: { slug: string; name: string } | null; client: NginxClient }>();
const emit = defineEmits<{ close: [] }>();

const t = en.nginx;
const text = ref<string | null>(null);
const problem = ref("");
const copied = ref(false);

async function load(): Promise<void> {
  const site = props.site;
  text.value = null;
  problem.value = "";
  copied.value = false;
  if (!site) return;
  try {
    const result = await props.client.read(site.slug);
    if (props.site === site) text.value = result.text;
  } catch (failure) {
    if (props.site === site) problem.value = failure instanceof Error ? failure.message : "";
  }
}

async function copy(): Promise<void> {
  if (text.value !== null) copied.value = await copyText(text.value);
}

watch(() => props.site, load);
</script>

<template>
  <AppDialog
    class="ngx-wide"
    :open="!!site"
    :title="site ? t.fileTitle.replace('{site}', site.name) : ''"
    @close="emit('close')"
  >
    <template v-if="site">
      <div v-if="problem" class="state" role="alert">
        <p class="form-error">{{ t.fileFailed }}. {{ problem }}</p>
        <button type="button" class="quiet" @click="load">{{ t.retry }}</button>
      </div>
      <div v-else-if="text === null" class="skeleton" aria-busy="true" :aria-label="t.fileLabel">
        <span v-for="n in 8" :key="n" class="skeleton-line" :style="{ width: `${35 + n * 6}%` }" />
      </div>
      <pre v-else class="ngx-pre file" tabindex="0" role="region" :aria-label="t.fileLabel">{{
        text
      }}</pre>
    </template>
    <template #footer>
      <button type="button" class="quiet" :disabled="text === null" @click="copy">
        {{ copied ? t.copied : t.copy }}
      </button>
      <button type="button" class="quiet" autofocus @click="emit('close')">{{ t.close }}</button>
    </template>
  </AppDialog>
</template>

<style scoped>
.skeleton {
  display: grid;
  gap: 12px;
  padding: 12px 0;
}
.file {
  max-height: min(64dvh, 640px);
  margin-top: 8px;
}
.state button {
  margin-top: 12px;
}
</style>
