<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import { ExclamationCircleOutlined } from "@ant-design/icons-vue";
import { computed, useId } from "vue";

/** A label, its control, a hint and the control's own error, wired together for screen readers. */
const props = defineProps<{ label: string; hint?: string; error?: string | undefined }>();

const id = useId();
const described = computed(
  () =>
    [props.error ? `${id}-error` : "", props.hint ? `${id}-hint` : ""].filter(Boolean).join(" ") ||
    undefined,
);
</script>

<template>
  <div class="field ngx-field">
    <label :for="id">{{ label }}</label>
    <slot :id="id" :describedby="described" :invalid="Boolean(error)" />
    <small v-if="error" :id="`${id}-error`" class="ngx-field-error">
      <ExclamationCircleOutlined aria-hidden="true" /> {{ error }}
    </small>
    <small v-if="hint" :id="`${id}-hint`" class="field-hint">{{ hint }}</small>
  </div>
</template>

<style scoped>
.field label {
  color: var(--text-3);
  font-size: 12px;
}
.ngx-field-error {
  color: var(--danger);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.field :slotted([aria-invalid="true"]) {
  border-color: var(--danger);
}
</style>
