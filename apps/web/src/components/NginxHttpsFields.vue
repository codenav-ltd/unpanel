<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import { WarningOutlined } from "@ant-design/icons-vue";
import { computed, useId } from "vue";
import { en } from "../i18n/en.ts";
import { NGINX_ACME_ROOT, type NginxCertificate } from "../nginx-protocol.ts";
import {
  certificateProblems,
  chosenCertificate,
  fittingCertificate,
  formatDay,
  httpsMode,
  parseDomains,
  type FieldErrors,
  type FormField,
  type HttpsMode,
  type SiteForm,
} from "../nginx-view.ts";
import NginxField from "./NginxField.vue";
import SelectField from "./SelectField.vue";

const props = defineProps<{
  certificates: NginxCertificate[];
  /** Why the certificates could not be listed, or empty. */
  certificatesError: string;
  errors: FieldErrors;
}>();
const emit = defineEmits<{ typing: [field: FormField]; leave: [field: FormField] }>();
const form = defineModel<SiteForm>({ required: true });

const t = en.nginx.form;
const group = useId();
const modes: { id: HttpsMode; label: string }[] = [
  { id: "off", label: t.httpsOff },
  { id: "found", label: t.httpsFound },
  { id: "paths", label: t.httpsPaths },
];

const mode = computed(() => httpsMode(form.value, props.certificates));
const domains = computed(() => parseDomains(form.value.domains));
const known = computed(() =>
  form.value.https ? chosenCertificate(form.value, props.certificates) : null,
);

const options = computed(() => [
  { value: "", label: t.chooseCertificate },
  ...props.certificates.map((item) => ({
    value: item.certificate,
    label: (item.expiresAt <= Date.now() ? t.certificateExpired : t.certificateExpires)
      .replace("{names}", item.names.join(", ") || item.certificate)
      .replace("{date}", formatDay(item.expiresAt)),
  })),
]);

const warnings = computed(() => {
  const certificate = known.value;
  if (!certificate) return [];
  const { expired, uncovered } = certificateProblems(certificate, domains.value, Date.now());
  return [
    ...(expired ? [t.expired.replace("{date}", formatDay(certificate.expiresAt))] : []),
    ...(uncovered.length ? [t.uncovered.replace("{domains}", uncovered.join(", "))] : []),
  ];
});

const certbot = computed(() =>
  t.certbot
    .replace("{root}", NGINX_ACME_ROOT)
    .replace("{domain}", domains.value.find((name) => !name.startsWith("*.")) ?? "example.com"),
);

function choose(certificate: string): void {
  const found = props.certificates.find((item) => item.certificate === certificate);
  form.value.certificate = found?.certificate ?? "";
  form.value.key = found?.key ?? "";
}

function select(next: HttpsMode): void {
  form.value.https = next !== "off";
  if (next === "off") return;
  form.value.typedPaths = next === "paths";
  if (next === "found" && !chosenCertificate(form.value, props.certificates)) {
    choose(fittingCertificate(props.certificates, domains.value, Date.now())?.certificate ?? "");
  }
}
</script>

<template>
  <fieldset class="choice-field">
    <legend>{{ t.https }}</legend>
    <div class="choice-row modes">
      <label
        v-for="item in modes"
        :key="item.id"
        class="choice-option"
        :data-selected="mode === item.id"
      >
        <input
          type="radio"
          class="choice-input"
          :name="group"
          :checked="mode === item.id"
          @change="select(item.id)"
        />
        {{ item.label }}
      </label>
    </div>
  </fieldset>

  <template v-if="mode === 'found'">
    <p v-if="certificatesError" class="form-warn" role="status">
      {{ t.certificatesFailed.replace("{reason}", certificatesError) }}
    </p>
    <div v-else-if="!certificates.length" class="none">
      <p class="hint">{{ t.noCertificates }}</p>
      <code class="ngx-command">{{ certbot }}</code>
    </div>
    <template v-else>
      <SelectField
        :label="t.certificate"
        :model-value="known?.certificate ?? ''"
        :options="options"
        @update:model-value="choose"
      />
      <p v-if="known" class="paths">{{ known.certificate }}<br />{{ known.key }}</p>
    </template>
    <p v-if="errors.certificate" class="form-error" role="alert" tabindex="-1" data-invalid>
      {{ errors.certificate }}
    </p>
  </template>
  <template v-else-if="mode === 'paths'">
    <NginxField v-slot="field" :label="t.certificatePath" :error="errors.certificate">
      <input
        :id="field.id"
        v-model="form.certificate"
        class="ngx-mono"
        autocomplete="off"
        spellcheck="false"
        :placeholder="t.certificatePlaceholder"
        :aria-describedby="field.describedby"
        :aria-invalid="field.invalid"
        @input="emit('typing', 'certificate')"
        @blur="emit('leave', 'certificate')"
      />
    </NginxField>
    <NginxField v-slot="field" :label="t.keyPath" :error="errors.key">
      <input
        :id="field.id"
        v-model="form.key"
        class="ngx-mono"
        autocomplete="off"
        spellcheck="false"
        :placeholder="t.keyPlaceholder"
        :aria-describedby="field.describedby"
        :aria-invalid="field.invalid"
        @input="emit('typing', 'key')"
        @blur="emit('leave', 'key')"
      />
    </NginxField>
  </template>

  <template v-if="mode !== 'off'">
    <p v-for="warning in warnings" :key="warning" class="form-warn" role="status">
      <WarningOutlined aria-hidden="true" /> {{ warning }}
    </p>
    <label class="ngx-check">
      <input v-model="form.redirectHttp" type="checkbox" />
      <span>{{ t.redirectHttp }}</span>
    </label>
  </template>
</template>

<style scoped>
.modes {
  grid-template-columns: minmax(0, 0.6fr) minmax(0, 1.4fr) minmax(0, 1fr);
}
.paths {
  margin: 6px 0 0;
  color: var(--text-3);
  font-family: var(--font-mono);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.none .hint {
  margin-top: 10px;
}
@media (max-width: 560px) {
  .modes {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
