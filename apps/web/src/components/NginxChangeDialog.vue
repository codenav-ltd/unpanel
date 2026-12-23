<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import { computed } from "vue";
import { en } from "../i18n/en.ts";
import type { NginxChangeResult, NginxManagedSite } from "../nginx-protocol.ts";
import { backupFolder, siteName } from "../nginx-view.ts";
import AppDialog from "./AppDialog.vue";
import NginxRejection from "./NginxRejection.vue";

/** A change to a site made from the list: its removal, or enabling or disabling it. */
export interface PendingChange {
  kind: "remove" | "toggle";
  site: NginxManagedSite;
  /** Set once Nginx has refused it. */
  rejection: Extract<NginxChangeResult, { status: "rejected" }> | null;
  error: string;
}

const props = defineProps<{ change: PendingChange | null; busy: boolean }>();
const emit = defineEmits<{ close: []; confirm: []; viewFile: [site: NginxManagedSite] }>();

const t = en.nginx;
const name = computed(() => (props.change ? siteName(props.change.site) : ""));
const removing = computed(() => props.change?.kind === "remove");
const title = computed(() => {
  const change = props.change;
  if (!change) return "";
  if (change.kind === "remove") return t.removeTitle.replace("{site}", name.value);
  if (change.rejection) return t.rejectedTitle.replace("{site}", name.value);
  return (change.site.enabled ? t.toggleTitleDisable : t.toggleTitleEnable).replace(
    "{site}",
    name.value,
  );
});
const confirmText = computed(() => {
  if (removing.value) return t.removeConfirm;
  return props.change?.site.enabled ? t.replaceDisable : t.replaceEnable;
});
</script>

<template>
  <AppDialog :open="!!change" :title="title" narrow @close="!busy && emit('close')">
    <template v-if="change">
      <NginxRejection
        v-if="change.rejection"
        class="rejection"
        :output="change.rejection.output"
        :already-broken="change.rejection.alreadyBroken"
      />
      <template v-else-if="removing">
        <p class="ngx-dialog-lead">
          {{
            t.removeBody.replace(
              "{domains}",
              change.site.spec?.serverNames.join(", ") ?? change.site.slug,
            )
          }}
        </p>
        <p class="ngx-dialog-lead">
          {{ t.removeKeeps.replace("{backup}", backupFolder(change.site.slug)) }}
        </p>
      </template>
      <template v-else>
        <p class="ngx-dialog-lead">{{ t.toggleModified }}</p>
        <button type="button" class="quiet" @click="emit('viewFile', change.site)">
          {{ t.viewFile }}
        </button>
      </template>
      <p v-if="change.error" class="form-error" role="alert">{{ change.error }}</p>
    </template>
    <template #footer>
      <button v-if="change?.rejection" type="button" class="quiet" autofocus @click="emit('close')">
        {{ t.close }}
      </button>
      <template v-else>
        <button type="button" class="quiet" autofocus :disabled="busy" @click="emit('close')">
          {{ t.cancel }}
        </button>
        <button type="button" class="danger" :disabled="busy" @click="emit('confirm')">
          <span v-if="busy" class="spinner" aria-hidden="true" />{{ confirmText }}
        </button>
      </template>
    </template>
  </AppDialog>
</template>

<style scoped>
.rejection {
  margin-top: 8px;
}
</style>
