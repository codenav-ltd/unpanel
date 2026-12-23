<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import { CheckCircleOutlined, CloseCircleOutlined } from "@ant-design/icons-vue";
import { useId } from "vue";
import { en } from "../i18n/en.ts";
import type { NginxStatus } from "../nginx-protocol.ts";

defineProps<{
  status: Extract<NginxStatus, { installed: true }>;
  testing: boolean;
  reloading: boolean;
}>();
const emit = defineEmits<{ test: []; reload: [] }>();
const outputOpen = defineModel<boolean>("outputOpen", { required: true });

const t = en.nginx;
const outputId = useId();
</script>

<template>
  <div class="bar" :data-failing="!status.test.ok">
    <div class="line">
      <span class="svc-state" :data-tone="status.running ? 'ok' : 'off'">
        <i aria-hidden="true" />{{ status.running ? t.running : t.stopped }}
      </span>
      <span class="version">{{ t.version.replace("{version}", status.version) }}</span>
      <span class="test" :data-ok="status.test.ok">
        <CheckCircleOutlined v-if="status.test.ok" aria-hidden="true" />
        <CloseCircleOutlined v-else aria-hidden="true" />
        {{ status.test.ok ? t.testPasses : t.testFails }}
      </span>
      <button
        type="button"
        class="link-button"
        :aria-expanded="outputOpen"
        :aria-controls="outputId"
        @click="outputOpen = !outputOpen"
      >
        {{ outputOpen ? t.hideOutput : t.showOutput }}
      </button>
      <div class="buttons">
        <button type="button" class="quiet" :disabled="testing" @click="emit('test')">
          <span v-if="testing" class="spinner" aria-hidden="true" />{{ t.test }}
        </button>
        <button
          type="button"
          class="quiet svc-btn"
          :aria-disabled="!status.running || reloading"
          :title="status.running ? undefined : t.reloadStopped"
          @click="status.running && !reloading && emit('reload')"
        >
          <span v-if="reloading" class="spinner" aria-hidden="true" />{{ t.reload }}
        </button>
      </div>
    </div>
    <pre
      v-show="outputOpen"
      :id="outputId"
      class="ngx-pre"
      data-wrap
      tabindex="0"
      role="region"
      :aria-label="t.outputLabel"
      >{{ status.test.output || t.noOutput }}</pre>
  </div>
</template>

<style scoped>
.bar {
  margin-bottom: 16px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
}
.bar[data-failing="true"] {
  border-color: color-mix(in srgb, var(--danger) 45%, var(--line));
}
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 18px;
  font-size: 13px;
}
.version {
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: 12px;
}
.test {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
}
.test[data-ok="true"] .anticon {
  color: var(--ok);
}
.test[data-ok="false"] {
  color: var(--danger);
}
.line .link-button {
  margin-inline-start: -8px;
  font-size: 12px;
}
.buttons {
  display: flex;
  gap: 8px;
  margin-inline-start: auto;
}
.buttons button {
  min-height: 32px;
  padding: 4px 12px;
  font-size: 13px;
}
.bar > .ngx-pre {
  margin-top: 10px;
}
@media (max-width: 640px) {
  .buttons {
    width: 100%;
  }
  .buttons button {
    flex: 1;
    min-height: 40px;
  }
}
</style>
