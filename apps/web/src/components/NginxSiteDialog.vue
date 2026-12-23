<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import { WarningOutlined } from "@ant-design/icons-vue";
import { computed, nextTick, ref, useId, watch } from "vue";
import { en } from "../i18n/en.ts";
import { nginxProblem, type NginxClient } from "../nginx-client.ts";
import {
  renderNginxSite,
  type NginxCertificate,
  type NginxChangeResult,
  type NginxManagedSite,
  type NginxSiteSpec,
} from "../nginx-protocol.ts";
import {
  checkForm,
  emptyForm,
  foldedFields,
  formFields,
  formFromSpec,
  parseDomains,
  siteFile,
  siteName,
  suggestSlug,
  type FieldErrors,
  type FormField,
  type SiteForm,
} from "../nginx-view.ts";
import { useStepUp } from "../step-up.ts";
import AppDialog from "./AppDialog.vue";
import NginxPreview from "./NginxPreview.vue";
import NginxRejection from "./NginxRejection.vue";
import NginxSiteForm from "./NginxSiteForm.vue";
import ReauthenticateDialog from "./ReauthenticateDialog.vue";

/** `site: null` creates one. A new object each time the form is opened. */
export interface EditorTarget {
  site: NginxManagedSite | null;
}
export type AppliedChange = Extract<NginxChangeResult, { status: "applied" }>;

const props = defineProps<{
  target: EditorTarget | null;
  client: NginxClient;
  version: string;
  ipv6: boolean;
  selinux: boolean;
  certificates: NginxCertificate[];
  certificatesError: string;
  takenSlugs: string[];
}>();
const emit = defineEmits<{
  close: [];
  saved: [result: AppliedChange, spec: NginxSiteSpec];
  viewFile: [slug: string, name: string];
  /** The node may differ from the list behind the form; read it again. */
  stale: [];
}>();

const t = en.nginx.form;
const formId = useId();
const { open: verifying, intercept, verified, cancel: cancelVerify } = useStepUp();

const form = ref<SiteForm>(emptyForm(false));
const creating = ref(true);
/** The file hash the form was filled from; `null` writes a new file. */
const hash = ref<string | null>(null);
const modified = ref(false);
const shown = ref(new Set<FormField>());
const saving = ref(false);
const failure = ref("");
const conflict = ref(false);
const gone = ref(false);
const loaded = ref("");
const takenName = ref("");
const rejection = ref<Extract<NginxChangeResult, { status: "rejected" }> | null>(null);
const discarding = ref(false);
const preview = ref("");
let initial = "";

const fields = ref<InstanceType<typeof NginxSiteForm> | null>(null);
const rejectionBox = ref<InstanceType<typeof NginxRejection> | null>(null);
const notices = ref<HTMLElement | null>(null);
const keepButton = ref<HTMLButtonElement | null>(null);

const checked = computed(() => checkForm(form.value));
const errors = computed<FieldErrors>(() => {
  const visible: FieldErrors = {};
  for (const field of shown.value) {
    const message = checked.value.errors[field];
    if (message) visible[field] = message;
  }
  if (takenName.value && takenName.value === form.value.slug)
    visible.slug = t.slugTaken.replace("{slug}", takenName.value);
  return visible;
});
const name = computed(() => props.target?.site && siteName(props.target.site));
const title = computed(() =>
  name.value ? t.editTitle.replace("{site}", name.value) : t.createTitle,
);

function fill(site: NginxManagedSite | null): void {
  form.value = site?.spec
    ? { ...formFromSpec(site.spec), enabled: site.enabled }
    : emptyForm(props.ipv6);
  creating.value = !site;
  hash.value = site?.hash ?? null;
  modified.value = site?.modified ?? false;
  initial = JSON.stringify(form.value);
  shown.value = new Set();
}

watch(
  () => props.target,
  (target) => {
    cancelVerify();
    if (!target) return;
    saving.value = false;
    failure.value = "";
    conflict.value = false;
    gone.value = false;
    loaded.value = "";
    takenName.value = "";
    rejection.value = null;
    discarding.value = false;
    preview.value = "";
    fill(target.site);
  },
);

watch(
  () => form.value.domains,
  (domains) => {
    if (!creating.value || form.value.slugEdited) return;
    form.value.slug = suggestSlug(parseDomains(domains)[0] ?? "", props.takenSlugs);
  },
);

watch(
  checked,
  ({ spec }) => {
    if (spec) preview.value = renderNginxSite(spec, props.version);
  },
  { immediate: true },
);

function typing(field: FormField): void {
  shown.value.delete(field);
}

/** An untouched empty field is not nagged about until the site is saved. */
function leave(field: FormField): void {
  if (form.value[field].trim()) shown.value.add(field);
}

function focusNotices(): void {
  void nextTick(() => {
    notices.value?.scrollIntoView({ block: "start" });
    (rejectionBox.value ?? notices.value)?.focus();
  });
}

function focusInvalid(): void {
  void nextTick(() => {
    const invalid = document
      .getElementById(formId)
      ?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid]');
    if (invalid) invalid.focus();
    else focusNotices();
  });
}

async function save(): Promise<void> {
  if (saving.value || !props.target) return;
  const { spec, errors: found } = checked.value;
  shown.value = new Set(formFields);
  if (!spec) {
    if (foldedFields.some((field) => found[field])) fields.value?.openMore();
    focusInvalid();
    return;
  }
  const target = props.target;
  saving.value = true;
  failure.value = "";
  loaded.value = "";
  rejection.value = null;
  try {
    const result = await props.client.apply(spec, hash.value);
    if (props.target !== target) return;
    if (result.status === "applied") {
      emit("saved", result, spec);
      return;
    }
    rejection.value = result;
    focusNotices();
  } catch (error) {
    if (props.target !== target) return;
    if (intercept(error, save)) return;
    const kind = nginxProblem(error);
    if (kind === "conflict" && hash.value === null) {
      takenName.value = spec.slug;
      emit("stale");
      focusInvalid();
      return;
    }
    if (kind === "conflict") conflict.value = true;
    else if (kind === "not-found") {
      gone.value = true;
      hash.value = null;
      modified.value = false;
    } else failure.value = error instanceof Error ? error.message : "";
    if (kind !== "busy") emit("stale");
    focusNotices();
  } finally {
    if (props.target === target) saving.value = false;
  }
}

async function loadCurrent(): Promise<void> {
  const target = props.target;
  const slug = form.value.slug;
  failure.value = "";
  try {
    const current = (await props.client.sites()).managed.find((site) => site.slug === slug);
    // Another site may be open by now; this answer is not about it.
    if (props.target !== target) return;
    conflict.value = false;
    if (!current) {
      gone.value = true;
      hash.value = null;
      modified.value = false;
    } else if (!current.spec) {
      failure.value = t.currentUnreadable;
    } else {
      fill(current);
      rejection.value = null;
      loaded.value = t.loadedCurrent;
    }
    emit("stale");
  } catch (error) {
    if (props.target !== target) return;
    failure.value = error instanceof Error ? error.message : "";
  }
  focusNotices();
}

function requestClose(): void {
  if (saving.value) return;
  if (discarding.value) {
    discarding.value = false;
    return;
  }
  if (JSON.stringify(form.value) === initial) {
    emit("close");
    return;
  }
  discarding.value = true;
  void nextTick(() => keepButton.value?.focus());
}

/* Taken on keydown: a second Escape in a row would otherwise close the native dialog
   without asking, and leave this component believing it is still open. */
function onKey(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  event.preventDefault();
  requestClose();
}
</script>

<template>
  <AppDialog
    class="ngx-editor"
    :open="!!target"
    :title="title"
    @close="requestClose"
    @keydown="onKey"
  >
    <template v-if="target">
      <div ref="notices" class="notices" tabindex="-1">
        <NginxRejection
          v-if="rejection"
          ref="rejectionBox"
          :output="rejection.output"
          :already-broken="rejection.alreadyBroken"
        />
        <div v-if="conflict" class="ngx-notice" role="alert">
          <p><WarningOutlined aria-hidden="true" />{{ t.conflict }}</p>
          <div class="actions">
            <button type="button" class="quiet" @click="loadCurrent">{{ t.loadCurrent }}</button>
            <button
              type="button"
              class="quiet"
              @click="emit('viewFile', form.slug, name ?? form.slug)"
            >
              {{ en.nginx.viewFile }}
            </button>
          </div>
        </div>
        <p v-if="gone" class="ngx-notice" role="alert">
          <WarningOutlined aria-hidden="true" />{{ t.gone }}
        </p>
        <div v-if="modified && !conflict" class="ngx-notice">
          <p><WarningOutlined aria-hidden="true" />{{ t.modified }}</p>
          <div class="actions">
            <button
              type="button"
              class="quiet"
              @click="emit('viewFile', form.slug, name ?? form.slug)"
            >
              {{ en.nginx.viewFile }}
            </button>
          </div>
        </div>
        <p v-if="failure" class="form-error" role="alert">{{ failure }}</p>
        <p v-if="loaded" class="form-warn" role="status">{{ loaded }}</p>
        <p v-if="!form.enabled" class="hint">{{ t.disabledNote }}</p>
      </div>

      <div class="grid">
        <form :id="formId" novalidate @submit.prevent="save">
          <fieldset :disabled="saving">
            <NginxSiteForm
              ref="fields"
              v-model="form"
              :creating="creating"
              :errors="errors"
              :certificates="certificates"
              :certificates-error="certificatesError"
              :selinux="selinux"
              @typing="typing"
              @leave="leave"
            />
          </fieldset>
        </form>
        <NginxPreview
          class="side"
          :text="preview"
          :stale="!checked.spec"
          :file="siteFile(form.slug || t.slugExample)"
        />
      </div>
    </template>

    <template #footer>
      <template v-if="discarding">
        <p class="discard" role="alert">{{ t.discard }}</p>
        <button ref="keepButton" type="button" class="quiet" @click="discarding = false">
          {{ t.keepEditing }}
        </button>
        <button type="button" class="danger" @click="emit('close')">{{ t.discardConfirm }}</button>
      </template>
      <template v-else>
        <button type="button" class="quiet" :disabled="saving" @click="requestClose">
          {{ en.nginx.cancel }}
        </button>
        <button type="submit" :form="formId" :disabled="saving || conflict">
          <span v-if="saving" class="spinner" aria-hidden="true" />
          {{ saving ? t.saving : modified ? t.replace : creating ? t.create : t.save }}
        </button>
      </template>
    </template>
  </AppDialog>
  <ReauthenticateDialog
    :open="verifying"
    :reason="en.nginx.reauth"
    @close="cancelVerify"
    @verified="verified"
  />
</template>

<style scoped>
.notices {
  outline: none;
}
.notices:not(:empty) {
  padding-top: 8px;
}
.notices .actions {
  margin-top: 10px;
}
.notices .actions button {
  min-height: 32px;
  padding: 4px 12px;
  font-size: 12px;
}
.grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}
fieldset {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.side {
  position: sticky;
  top: 0;
  padding-top: 8px;
}
@media (max-width: 480px) {
  .discard {
    flex-basis: 100%;
  }
}
.discard {
  margin: 0;
  margin-inline-end: auto;
  align-self: center;
  font-size: 13px;
  font-weight: 500;
}
@media (max-width: 900px) {
  .grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }
  .side {
    position: static;
    border-top: 1px solid var(--line);
  }
}
</style>
