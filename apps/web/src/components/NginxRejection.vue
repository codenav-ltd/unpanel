<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import { CloseCircleOutlined } from "@ant-design/icons-vue";
import { ref } from "vue";
import { en } from "../i18n/en.ts";

/** A change `nginx -t` refused: what that means for the node, then what Nginx said. */
const props = defineProps<{
  output: string;
  alreadyBroken: boolean;
  /** Replaces the sentence about the change, for a refusal that had no change behind it. */
  lead?: string;
}>();

const t = en.nginx;
const root = ref<HTMLElement | null>(null);
defineExpose({ focus: () => root.value?.focus() });
</script>

<template>
  <div ref="root" class="ngx-notice" data-tone="danger" role="alert" tabindex="-1">
    <p>
      <CloseCircleOutlined aria-hidden="true" />{{
        props.lead ?? (alreadyBroken ? t.alreadyBroken : t.rejected)
      }}
    </p>
    <pre class="ngx-pre" data-wrap tabindex="0" role="region" :aria-label="t.outputLabel">{{
      output || t.noOutput
    }}</pre>
  </div>
</template>
