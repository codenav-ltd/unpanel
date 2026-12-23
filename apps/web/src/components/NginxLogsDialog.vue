<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import { ReloadOutlined } from "@ant-design/icons-vue";
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import { en } from "../i18n/en.ts";
import type { NginxClient, NginxLogKind } from "../nginx-client.ts";
import AppDialog from "./AppDialog.vue";

const LINES = 200;

const props = defineProps<{ site: { slug: string; name: string } | null; client: NginxClient }>();
const emit = defineEmits<{ close: [] }>();

const t = en.nginx;
const kinds: NginxLogKind[] = ["access", "error"];
const kind = ref<NginxLogKind>("access");
const lines = ref<string[]>([]);
const missing = ref(false);
const phase = ref<"loading" | "ready" | "error">("loading");
const problem = ref("");
const scroller = ref<HTMLElement | null>(null);
let controller = new AbortController();

async function load(): Promise<void> {
  controller.abort();
  controller = new AbortController();
  const { signal } = controller;
  const site = props.site;
  if (!site) return;
  phase.value = "loading";
  problem.value = "";
  try {
    const result = await props.client.logs(site.slug, kind.value, LINES, { signal });
    if (signal.aborted) return;
    lines.value = result.lines;
    missing.value = result.missing;
    phase.value = "ready";
    await nextTick();
    if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight;
  } catch (failure) {
    if (signal.aborted) return;
    problem.value = failure instanceof Error ? failure.message : "";
    phase.value = "error";
  }
}

function show(next: NginxLogKind): void {
  if (next === kind.value) return;
  kind.value = next;
  // The other log's lines must not sit under this tab while it loads.
  lines.value = [];
  void load();
}

watch(
  () => props.site,
  () => {
    kind.value = "access";
    lines.value = [];
    void load();
  },
);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <AppDialog
    class="ngx-wide"
    :open="!!site"
    :title="site ? t.logsTitle.replace('{site}', site.name) : ''"
    @close="emit('close')"
  >
    <template v-if="site">
      <div class="tools">
        <div class="kinds" role="group" :aria-label="t.logKindLabel">
          <button
            v-for="item in kinds"
            :key="item"
            type="button"
            class="history-tab"
            :aria-pressed="kind === item"
            @click="show(item)"
          >
            {{ t.logKinds[item] }}
          </button>
        </div>
        <span class="count" role="status">
          <template v-if="phase === 'ready' && lines.length">{{
            lines.length === 1
              ? t.logsCountOne
              : t.logsCount.replace("{count}", String(lines.length))
          }}</template>
        </span>
        <button type="button" class="quiet refresh" :disabled="phase === 'loading'" @click="load">
          <span v-if="phase === 'loading'" class="spinner" aria-hidden="true" /><ReloadOutlined
            v-else
            aria-hidden="true"
          />{{ t.refresh }}
        </button>
      </div>
      <div
        ref="scroller"
        class="lines"
        role="log"
        tabindex="0"
        aria-live="off"
        :aria-busy="phase === 'loading'"
        :aria-label="t.logRegion.replace('{kind}', t.logKinds[kind]).replace('{site}', site.name)"
      >
        <div v-if="phase === 'loading' && !lines.length" class="skeleton" aria-hidden="true">
          <span
            v-for="n in 8"
            :key="n"
            class="skeleton-line"
            :style="{ width: `${[92, 64, 78, 88, 45, 70, 83, 58][n - 1]}%` }"
          />
        </div>
        <p v-else-if="phase === 'error'" class="empty" role="alert">
          {{ t.logsFailed }}. {{ problem }}
        </p>
        <p v-else-if="missing" class="empty">{{ t.logsMissing }}</p>
        <p v-else-if="!lines.length" class="empty">
          {{ kind === "access" ? t.logsEmptyAccess : t.logsEmptyError }}
        </p>
        <template v-else>
          <div v-for="(line, index) in lines" :key="index" class="line">{{ line }}</div>
        </template>
      </div>
    </template>
  </AppDialog>
</template>

<style scoped>
.tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 8px 0 10px;
}
.kinds {
  display: flex;
  gap: 4px;
}
.count {
  color: var(--text-3);
  font-size: 12px;
}
.refresh {
  min-height: 32px;
  margin-inline-start: auto;
  padding: 4px 12px;
  font-size: 12px;
}
.lines {
  height: min(56dvh, 560px);
  min-height: 220px;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 6px 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--ink);
}
.lines:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}
.line {
  padding: 1px 12px;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.line:hover {
  background: var(--bg-hover);
}
.skeleton {
  display: grid;
  gap: 10px;
  padding: 8px 12px;
}
.empty {
  margin: 0;
  padding: 56px 16px;
  color: var(--text-2);
  font-size: 13px;
  text-align: center;
}
</style>
