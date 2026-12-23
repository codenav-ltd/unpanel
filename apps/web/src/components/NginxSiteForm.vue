<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import { computed, ref, useId } from "vue";
import { en } from "../i18n/en.ts";
import type { NginxCertificate } from "../nginx-protocol.ts";
import {
  redirectCodes,
  templateKinds,
  type FieldErrors,
  type FormField,
  type SiteForm,
} from "../nginx-view.ts";
import NginxField from "./NginxField.vue";
import NginxHttpsFields from "./NginxHttpsFields.vue";
import SelectField from "./SelectField.vue";

defineProps<{
  /** A new site: its name can still be chosen. */
  creating: boolean;
  /** Only the errors that should be on screen now. */
  errors: FieldErrors;
  certificates: NginxCertificate[];
  certificatesError: string;
  selinux: boolean;
}>();
/** Typing hides a field's error; leaving the field brings it back. */
const emit = defineEmits<{ typing: [field: FormField]; leave: [field: FormField] }>();
const form = defineModel<SiteForm>({ required: true });

const t = en.nginx.form;
const group = useId();
const moreOpen = ref(false);
const codeOptions = redirectCodes.map((value) => ({ value, label: t.codes[`${value}`] }));
const slugHint = computed(() => form.value.slug.trim() || t.slugExample);

function onSlug(): void {
  form.value.slugEdited = form.value.slug !== "";
  emit("typing", "slug");
}

defineExpose({
  openMore: () => (moreOpen.value = true),
});
</script>

<template>
  <div class="ngx-fields">
    <fieldset class="choice-field">
      <legend>{{ t.template }}</legend>
      <div class="templates">
        <label
          v-for="kind in templateKinds"
          :key="kind"
          class="choice-option template"
          :data-selected="form.kind === kind"
        >
          <input
            v-model="form.kind"
            type="radio"
            class="choice-input"
            :name="group"
            :value="kind"
            :autofocus="creating && form.kind === kind"
          />
          <strong>{{ t.templates[kind].label }}</strong>
          <small>{{ t.templates[kind].hint }}</small>
        </label>
      </div>
    </fieldset>

    <NginxField v-slot="field" :label="t.domains" :hint="t.domainsHint" :error="errors.domains">
      <textarea
        :id="field.id"
        v-model="form.domains"
        class="domains"
        rows="2"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        :placeholder="t.domainsPlaceholder"
        :aria-describedby="field.describedby"
        :aria-invalid="field.invalid"
        @input="emit('typing', 'domains')"
        @blur="emit('leave', 'domains')"
      />
    </NginxField>

    <NginxField
      v-slot="field"
      :label="t.slug"
      :hint="(creating ? t.slugHint : t.slugFixed).replace('{slug}', slugHint)"
      :error="errors.slug"
    >
      <input
        :id="field.id"
        v-model="form.slug"
        class="ngx-mono"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        :readonly="!creating"
        :aria-describedby="field.describedby"
        :aria-invalid="field.invalid"
        @input="onSlug"
        @blur="emit('leave', 'slug')"
      />
    </NginxField>

    <template v-if="form.kind === 'proxy'">
      <NginxField v-slot="field" :label="t.upstream" :error="errors.upstream">
        <input
          :id="field.id"
          v-model="form.upstream"
          class="ngx-mono"
          inputmode="url"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          :placeholder="t.upstreamPlaceholder"
          :aria-describedby="field.describedby"
          :aria-invalid="field.invalid"
          @input="emit('typing', 'upstream')"
          @blur="emit('leave', 'upstream')"
        />
      </NginxField>
      <label class="ngx-check">
        <input v-model="form.websocket" type="checkbox" />
        <span>{{ t.websocket }}</span>
      </label>
      <div v-if="selinux" class="selinux">
        <p class="hint">{{ en.nginx.selinuxHint }}</p>
        <code class="ngx-command">{{ en.nginx.selinuxCommand }}</code>
      </div>
    </template>

    <template v-else-if="form.kind === 'static'">
      <NginxField v-slot="field" :label="t.root" :hint="t.rootHint" :error="errors.root">
        <input
          :id="field.id"
          v-model="form.root"
          class="ngx-mono"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          :placeholder="t.rootPlaceholder"
          :aria-describedby="field.describedby"
          :aria-invalid="field.invalid"
          @input="emit('typing', 'root')"
          @blur="emit('leave', 'root')"
        />
      </NginxField>
      <label class="ngx-check">
        <input v-model="form.spa" type="checkbox" />
        <span>{{ t.spa }}</span>
      </label>
    </template>

    <template v-else>
      <NginxField v-slot="field" :label="t.redirectTo" :error="errors.redirectTo">
        <input
          :id="field.id"
          v-model="form.redirectTo"
          class="ngx-mono"
          inputmode="url"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          :placeholder="t.redirectPlaceholder"
          :aria-describedby="field.describedby"
          :aria-invalid="field.invalid"
          @input="emit('typing', 'redirectTo')"
          @blur="emit('leave', 'redirectTo')"
        />
      </NginxField>
      <SelectField v-model="form.code" :label="t.code" :options="codeOptions" />
      <label class="ngx-check">
        <input v-model="form.preservePath" type="checkbox" />
        <span>{{ t.preservePath }}</span>
      </label>
    </template>

    <NginxHttpsFields
      v-model="form"
      :certificates="certificates"
      :certificates-error="certificatesError"
      :errors="errors"
      @typing="emit('typing', $event)"
      @leave="emit('leave', $event)"
    />

    <details
      class="more"
      :open="moreOpen"
      @toggle="moreOpen = ($event.target as HTMLDetailsElement).open"
    >
      <summary>{{ t.more }}</summary>
      <template v-if="form.kind === 'proxy'">
        <div class="pair">
          <NginxField
            v-slot="field"
            :label="t.bodyLimit"
            :hint="t.bodyLimitHint"
            :error="errors.bodyLimitMb"
          >
            <input
              :id="field.id"
              v-model="form.bodyLimitMb"
              inputmode="numeric"
              autocomplete="off"
              :aria-describedby="field.describedby"
              :aria-invalid="field.invalid"
              @input="emit('typing', 'bodyLimitMb')"
              @blur="emit('leave', 'bodyLimitMb')"
            />
          </NginxField>
          <NginxField
            v-slot="field"
            :label="t.readTimeout"
            :hint="t.readTimeoutHint"
            :error="errors.readTimeoutSec"
          >
            <input
              :id="field.id"
              v-model="form.readTimeoutSec"
              inputmode="numeric"
              autocomplete="off"
              :aria-describedby="field.describedby"
              :aria-invalid="field.invalid"
              @input="emit('typing', 'readTimeoutSec')"
              @blur="emit('leave', 'readTimeoutSec')"
            />
          </NginxField>
        </div>
        <label class="ngx-check">
          <input v-model="form.preserveHost" type="checkbox" />
          <span
            >{{ t.preserveHost }}<small>{{ t.preserveHostHint }}</small></span
          >
        </label>
      </template>
      <label class="ngx-check">
        <input v-model="form.ipv6" type="checkbox" />
        <span>{{ t.ipv6 }}</span>
      </label>
      <label v-if="form.https" class="ngx-check">
        <input v-model="form.hsts" type="checkbox" />
        <span
          >{{ t.hsts }}<small>{{ t.hstsHint }}</small></span
        >
      </label>
    </details>
  </div>
</template>

<style scoped>
.ngx-fields {
  min-width: 0;
}
.templates {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  margin-top: 4px;
}
.template {
  flex-direction: column;
  align-items: flex-start;
  justify-content: flex-start;
  gap: 2px;
  text-align: start;
}
.template strong {
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
}
.template small {
  color: var(--text-3);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.4;
}
.ngx-fields :deep(.ngx-mono) {
  font-family: var(--font-mono);
  font-size: 13px;
}
.domains {
  min-height: 3.6rem !important;
  font-family: var(--font-mono) !important;
  font-size: 13px !important;
}
input[readonly] {
  border-style: dashed;
  color: var(--text-2);
}
.ngx-fields :deep(.ngx-check) {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-top: 12px;
  font-size: 13px;
  line-height: 1.45;
  cursor: pointer;
}
.ngx-fields :deep(.ngx-check input) {
  flex: none;
  width: 16px;
  height: 16px;
  margin: 1px 0 0;
  accent-color: var(--primary);
}
.ngx-fields :deep(.ngx-check small) {
  display: block;
  margin-top: 2px;
  color: var(--text-3);
  font-size: 12px;
}
.selinux .hint {
  margin-top: 10px;
}
.more {
  margin-top: 16px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}
.more summary {
  padding: 6px 0;
  border-radius: var(--radius-sm);
  color: var(--text-2);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}
.more summary:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 12px;
  align-items: start;
}
@media (max-width: 560px) {
  .templates,
  .pair {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
