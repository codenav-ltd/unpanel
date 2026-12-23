<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import { ref, useId } from "vue";
import { en } from "../i18n/en.ts";

defineProps<{
  /** The last complete version of the file; empty until there has been one. */
  text: string;
  /** The form has moved on from `text` and is not complete. */
  stale: boolean;
  file: string;
}>();

const t = en.nginx.form;
/** Narrow screens fold the file away; wide ones always show it beside the form. */
const open = ref(false);
const bodyId = useId();
</script>

<template>
  <section class="preview" :aria-label="t.preview">
    <header>
      <h3>{{ t.preview }}</h3>
      <button
        type="button"
        class="quiet fold"
        :aria-expanded="open"
        :aria-controls="bodyId"
        @click="open = !open"
      >
        {{ open ? t.previewHide : t.previewShow }}
      </button>
    </header>
    <div :id="bodyId" class="body" :data-open="open">
      <p v-if="!text" class="empty">{{ t.previewEmpty }}</p>
      <template v-else>
        <p class="hint">{{ t.previewHint.replace("{file}", file) }}</p>
        <p v-if="stale" class="stale" role="status">{{ t.previewStale }}</p>
        <pre class="ngx-pre" tabindex="0" role="region" :aria-label="t.preview">{{ text }}</pre>
      </template>
    </div>
  </section>
</template>

<style scoped>
.preview {
  min-width: 0;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 32px;
}
h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}
.fold {
  display: none;
  min-height: 32px;
  padding: 4px 12px;
  font-size: 12px;
}
.hint,
.stale {
  margin: 4px 0 8px;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.stale {
  color: var(--warn);
}
.empty {
  margin: 4px 0 0;
  padding: 32px 16px;
  border: 1px dashed var(--line);
  border-radius: var(--radius-sm);
  color: var(--text-3);
  font-size: 13px;
  text-align: center;
}
.ngx-pre {
  max-height: min(58dvh, 620px);
}
@media (max-width: 900px) {
  .fold {
    display: inline-flex;
  }
  .body[data-open="false"] {
    display: none;
  }
}
</style>
