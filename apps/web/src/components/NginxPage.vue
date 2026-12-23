<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import "../theme/nginx.css";
import "../theme/services.css";
import {
  GlobalOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  WarningOutlined,
} from "@ant-design/icons-vue";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { en } from "../i18n/en.ts";
import { nginxClient, nginxProblem, type NginxSites } from "../nginx-client.ts";
import type {
  NginxCertificate,
  NginxManagedSite,
  NginxSiteSpec,
  NginxStatus,
} from "../nginx-protocol.ts";
import { includeLine, siteName, siteUrl, sortSites } from "../nginx-view.ts";
import { useStepUp } from "../step-up.ts";
import NginxChangeDialog, { type PendingChange } from "./NginxChangeDialog.vue";
import NginxFileDialog from "./NginxFileDialog.vue";
import NginxLogsDialog from "./NginxLogsDialog.vue";
import NginxOtherSites from "./NginxOtherSites.vue";
import NginxRejection from "./NginxRejection.vue";
import NginxSiteDialog, { type AppliedChange, type EditorTarget } from "./NginxSiteDialog.vue";
import NginxSiteList, { type SiteAction } from "./NginxSiteList.vue";
import NginxStatusBar from "./NginxStatusBar.vue";
import ReauthenticateDialog from "./ReauthenticateDialog.vue";

const props = defineProps<{ nodeId: string; online: boolean; canManage: boolean }>();

const t = en.nginx;

type Phase = "loading" | "ready" | "missing" | "unavailable" | "forbidden" | "offline" | "error";

const client = computed(() => nginxClient(props.nodeId));
const nodePath = computed(() => `/nodes/${encodeURIComponent(props.nodeId)}`);
const phase = ref<Phase>("loading");
const problem = ref("");
const staleError = ref("");
const refreshing = ref(false);
const status = ref<Extract<NginxStatus, { installed: true }> | null>(null);
const sites = ref<NginxSites>({ managed: [], other: [], otherKnown: true });
const certificates = ref<NginxCertificate[]>([]);
const certificatesError = ref("");

const testing = ref(false);
const reloading = ref(false);
const outputOpen = ref(false);
const busy = reactive(new Set<string>());
const error = ref("");
const note = ref("");
/** What a change left behind that should not vanish on its own. */
const notice = ref<{ text: string; warnings: string[] } | null>(null);
const reloadRejection = ref<PendingChange["rejection"]>(null);

const editor = ref<EditorTarget | null>(null);
const change = ref<PendingChange | null>(null);
const fileSite = ref<{ slug: string; name: string } | null>(null);
const logSite = ref<{ slug: string; name: string } | null>(null);

const list = ref<InstanceType<typeof NginxSiteList> | null>(null);
const newButton = ref<HTMLButtonElement | null>(null);

const { open: verifying, intercept, verified, cancel: cancelVerify } = useStepUp();

let loadId = 0;
let controller = new AbortController();
let noteTimer: ReturnType<typeof setTimeout> | undefined;

const managed = computed(() => sortSites(sites.value.managed));
const takenSlugs = computed(() => sites.value.managed.map((site) => site.slug));
const loadsSites = computed(() => status.value?.loadsSites ?? false);
const hasProxy = computed(() =>
  sites.value.managed.some((site) => site.spec?.target.kind === "proxy"),
);

function say(text: string): void {
  note.value = text;
  if (noteTimer) clearTimeout(noteTimer);
  noteTimer = setTimeout(() => (note.value = ""), 6000);
}

const message = (failure: unknown): string => (failure instanceof Error ? failure.message : "");

/** Reads the node. A silent read keeps what is shown and only reports a failure beside it. */
async function load(silent = false): Promise<void> {
  if (!props.canManage) {
    phase.value = "forbidden";
    return;
  }
  if (!props.online) {
    phase.value = "offline";
    return;
  }
  controller.abort();
  controller = new AbortController();
  const { signal } = controller;
  const mine = ++loadId;
  if (!silent && phase.value !== "ready") phase.value = "loading";
  refreshing.value = true;
  try {
    const next = await client.value.status({ signal });
    if (mine !== loadId) return;
    if (!next.installed) {
      status.value = null;
      phase.value = "missing";
      return;
    }
    // Only the form needs certificates, so a slow scan of them never holds the list back.
    void loadCertificates(signal);
    const found = await client.value.sites({ signal });
    if (mine !== loadId) return;
    status.value = next;
    sites.value = found;
    staleError.value = "";
    phase.value = "ready";
  } catch (failure) {
    if (mine !== loadId || signal.aborted) return;
    const kind = nginxProblem(failure);
    problem.value = message(failure);
    if (kind === "unavailable" || kind === "forbidden" || kind === "offline") phase.value = kind;
    else if (phase.value === "ready") staleError.value = problem.value;
    else phase.value = "error";
  } finally {
    if (mine === loadId) refreshing.value = false;
  }
}

/** A node whose certificates cannot be listed can still be managed with typed paths. */
async function loadCertificates(signal: AbortSignal): Promise<void> {
  try {
    certificates.value = (await client.value.certificates({ signal })).certificates;
    certificatesError.value = "";
  } catch (failure) {
    if (!signal.aborted) certificatesError.value = message(failure);
  }
}

/* ---- Test and reload -------------------------------------------------------------------- */

async function test(): Promise<void> {
  if (testing.value) return;
  testing.value = true;
  error.value = "";
  try {
    const result = await client.value.test();
    if (status.value) status.value = { ...status.value, test: result };
    if (!result.ok) outputOpen.value = true;
    say(result.ok ? t.testPassed : t.testFailed);
    // Other sites can only be listed while the test passes.
    if (result.ok !== sites.value.otherKnown) void load(true);
  } catch (failure) {
    error.value = message(failure);
  } finally {
    testing.value = false;
  }
}

async function reload(): Promise<void> {
  if (reloading.value) return;
  reloading.value = true;
  error.value = "";
  reloadRejection.value = null;
  notice.value = null;
  try {
    const result = await client.value.reload();
    if (result.status === "rejected") reloadRejection.value = result;
    else report(result, t.reloaded, t.reloadedStopped);
    void load(true);
  } catch (failure) {
    if (intercept(failure, reload)) return;
    error.value = message(failure);
  } finally {
    reloading.value = false;
  }
}

/* ---- Changes ---------------------------------------------------------------------------- */

/** A passing change is a toast; anything left to know or do stays until dismissed. */
function report(result: AppliedChange, done: string, stopped: string): void {
  if (result.stillFailing !== undefined) {
    notice.value = { text: `${done} ${t.stillFailing}`, warnings: [] };
    outputOpen.value = true;
    return;
  }
  const text = result.reloaded ? done : stopped;
  if (result.reloaded && !result.warnings.length) say(text);
  else notice.value = { text, warnings: result.warnings };
}

async function runChange(kind: PendingChange["kind"], site: NginxManagedSite): Promise<void> {
  const spec = site.spec;
  // A site Unpanel cannot read has nothing to write back; it can only be removed.
  if (busy.has(site.slug) || (kind === "toggle" && !spec)) return;
  const name = siteName(site);
  busy.add(site.slug);
  error.value = "";
  notice.value = null;
  reloadRejection.value = null;
  if (change.value) change.value = { ...change.value, error: "" };
  try {
    const result =
      kind === "toggle" && spec
        ? await client.value.apply({ ...spec, enabled: !site.enabled }, site.hash)
        : await client.value.remove(site.slug, site.hash);
    if (result.status === "rejected") {
      change.value = { kind, site, rejection: result, error: "" };
    } else {
      change.value = null;
      if (kind === "remove") {
        report(result, t.removed.replace("{site}", name), t.removedStopped.replace("{site}", name));
      } else {
        const done = site.enabled ? t.disabledDone : t.enabledDone;
        report(result, done.replace("{site}", name), t.savedStopped.replace("{site}", name));
      }
    }
    await load(true);
    // The row that opened the dialog is gone, so focus would otherwise fall to the page.
    if (kind === "remove" && result.status === "applied") {
      await nextTick();
      if (managed.value.length) list.value?.focus();
      else newButton.value?.focus();
    }
  } catch (failure) {
    if (intercept(failure, () => runChange(kind, site))) return;
    const problemKind = nginxProblem(failure);
    if (problemKind === "conflict" || problemKind === "not-found") {
      change.value = null;
      error.value = problemKind === "conflict" ? t.changedSince.replace("{site}", name) : t.gone;
      void load(true);
    } else if (change.value) change.value = { ...change.value, error: message(failure) };
    else error.value = message(failure);
  } finally {
    busy.delete(site.slug);
  }
}

const viewFile = (site: NginxManagedSite): void => {
  fileSite.value = { slug: site.slug, name: siteName(site) };
};

function onAction(action: SiteAction, site: NginxManagedSite): void {
  switch (action) {
    case "edit":
      openEditor(site);
      return;
    case "file":
      viewFile(site);
      return;
    case "logs":
      logSite.value = { slug: site.slug, name: siteName(site) };
      return;
    case "open": {
      const url = site.spec && siteUrl(site.spec);
      if (url) window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    case "remove":
      change.value = { kind: "remove", site, rejection: null, error: "" };
      return;
    case "toggle":
      // Writing the file again would drop hand edits, so say so first.
      if (site.modified) change.value = { kind: "toggle", site, rejection: null, error: "" };
      else void runChange("toggle", site);
  }
}

function openEditor(site: NginxManagedSite | null): void {
  notice.value = null;
  editor.value = { site };
  void loadCertificates(controller.signal);
}

async function onSaved(result: AppliedChange, spec: NginxSiteSpec): Promise<void> {
  const name = spec.serverNames[0] ?? spec.slug;
  editor.value = null;
  report(result, t.saved.replace("{site}", name), t.savedStopped.replace("{site}", name));
  await load(true);
  await nextTick();
  // The button in the empty state is gone once there is a site to show.
  if (document.activeElement === document.body) list.value?.focus();
}

/* ---- Lifecycle -------------------------------------------------------------------------- */

watch(
  () => [props.online, props.canManage],
  () => void load(),
);
onMounted(() => void load());
onBeforeUnmount(() => {
  loadId++;
  controller.abort();
  if (noteTimer) clearTimeout(noteTimer);
  cancelVerify();
});
</script>

<template>
  <section class="ngx-page">
    <header class="page-head">
      <div>
        <h2>{{ t.title }}</h2>
        <p class="hint">{{ t.hint }}</p>
      </div>
      <div v-if="phase === 'ready'" class="head-actions">
        <button type="button" class="quiet" :disabled="refreshing" @click="load(true)">
          <span v-if="refreshing" class="spinner" aria-hidden="true" /><ReloadOutlined
            v-else
            aria-hidden="true"
          />{{ t.refresh }}
        </button>
        <button
          ref="newButton"
          type="button"
          class="svc-btn"
          :aria-disabled="!loadsSites"
          :title="loadsSites ? undefined : t.includeTitle"
          @click="loadsSites && openEditor(null)"
        >
          <PlusOutlined aria-hidden="true" />{{ t.newSite }}
        </button>
      </div>
    </header>

    <!-- Whole-page states -->
    <div v-if="phase === 'forbidden'" class="ngx-empty">
      <LockOutlined aria-hidden="true" />
      <p>{{ t.forbidden }}</p>
    </div>
    <div v-else-if="phase === 'offline'" class="ngx-empty">
      <GlobalOutlined aria-hidden="true" />
      <p>{{ t.offline }}</p>
    </div>
    <div v-else-if="phase === 'unavailable'" class="ngx-empty">
      <GlobalOutlined aria-hidden="true" />
      <h3>{{ t.unavailableTitle }}</h3>
      <p class="hint">{{ t.unavailable }}</p>
      <p v-if="problem" class="reason">{{ problem }}</p>
      <div class="actions">
        <a class="ngx-link-button" href="/settings/updates">{{ t.openUpdates }}</a>
        <button type="button" class="quiet" :disabled="refreshing" @click="load()">
          {{ t.checkAgain }}
        </button>
      </div>
    </div>
    <div v-else-if="phase === 'missing'" class="ngx-empty">
      <GlobalOutlined aria-hidden="true" />
      <h3>{{ t.missingTitle }}</h3>
      <p class="hint">{{ t.missing }}</p>
      <div class="actions">
        <a class="ngx-link-button" :href="`${nodePath}/terminal`">{{ t.openTerminal }}</a>
        <button type="button" class="quiet" :disabled="refreshing" @click="load()">
          <span v-if="refreshing" class="spinner" aria-hidden="true" />{{ t.checkAgain }}
        </button>
      </div>
    </div>
    <div v-else-if="phase === 'error'" class="ngx-empty" role="alert">
      <WarningOutlined aria-hidden="true" />
      <h3>{{ t.loadFailedTitle }}</h3>
      <p class="hint">{{ problem }}</p>
      <div class="actions">
        <button type="button" class="quiet" :disabled="refreshing" @click="load()">
          {{ t.retry }}
        </button>
      </div>
    </div>
    <div v-else-if="phase === 'loading'" class="skeleton" aria-busy="true" :aria-label="t.loading">
      <div v-for="n in 4" :key="n" class="skeleton-row">
        <span class="skeleton-line" :style="{ width: `${[56, 34, 42, 30][n - 1]}%` }" />
        <span v-if="n > 1" class="skeleton-line" style="width: 62%; height: 10px" />
      </div>
    </div>

    <template v-else-if="status">
      <p v-if="staleError" class="form-warn" role="status">{{ t.staleError }} {{ staleError }}</p>
      <NginxStatusBar
        v-model:output-open="outputOpen"
        :status="status"
        :testing="testing"
        :reloading="reloading"
        @test="test"
        @reload="reload"
      />

      <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      <NginxRejection
        v-if="reloadRejection"
        :lead="t.reloadRejected"
        :output="reloadRejection.output"
        :already-broken="reloadRejection.alreadyBroken"
      />
      <div v-if="notice" class="ngx-notice" role="status">
        <p><WarningOutlined v-if="notice.warnings.length" aria-hidden="true" />{{ notice.text }}</p>
        <template v-if="notice.warnings.length">
          <p>{{ t.warnings }}</p>
          <pre class="ngx-pre" data-wrap>{{ notice.warnings.join("\n") }}</pre>
        </template>
        <p>
          <button type="button" class="link-button" @click="notice = null">{{ t.dismiss }}</button>
        </p>
      </div>
      <p v-if="!status.test.ok" class="ngx-notice" data-tone="danger">
        <WarningOutlined aria-hidden="true" />{{ t.brokenHint }}
      </p>
      <p v-if="!status.running" class="ngx-notice">
        <WarningOutlined aria-hidden="true" />{{ t.stoppedHint }}
        <a :href="`${nodePath}/services`">{{ t.startInServices }}</a>
      </p>
      <div v-if="!status.loadsSites" class="ngx-notice">
        <strong><WarningOutlined aria-hidden="true" />{{ t.includeTitle }}</strong>
        <p>{{ t.include.replace("{conf}", status.confPath) }}</p>
        <code class="ngx-command">{{ includeLine(status.siteDir) }}</code>
        <p>
          <button type="button" class="link-button" :disabled="refreshing" @click="load(true)">
            {{ t.checkAgain }}
          </button>
        </p>
      </div>

      <div v-if="!managed.length" class="ngx-empty">
        <GlobalOutlined aria-hidden="true" />
        <h3>{{ t.emptyTitle }}</h3>
        <p class="hint">{{ t.empty }}</p>
        <div v-if="status.loadsSites" class="actions">
          <button type="button" class="quiet" @click="openEditor(null)">
            <PlusOutlined aria-hidden="true" />{{ t.newSite }}
          </button>
        </div>
      </div>
      <template v-else>
        <NginxSiteList
          ref="list"
          :sites="managed"
          :busy="busy"
          :can-save="status.loadsSites"
          @action="onAction"
        />
        <div v-if="status.selinux && hasProxy" class="selinux">
          <p class="hint">{{ t.selinuxHint }}</p>
          <code class="ngx-command">{{ t.selinuxCommand }}</code>
        </div>
      </template>

      <NginxOtherSites :sites="sites.other" :known="sites.otherKnown" />
    </template>

    <Transition name="ngx-toast">
      <p v-if="note" class="toast" role="status">{{ note }}</p>
    </Transition>

    <NginxSiteDialog
      :target="editor"
      :client="client"
      :version="status?.version ?? ''"
      :ipv6="status?.ipv6 ?? false"
      :selinux="status?.selinux ?? false"
      :certificates="certificates"
      :certificates-error="certificatesError"
      :taken-slugs="takenSlugs"
      @close="editor = null"
      @saved="onSaved"
      @stale="load(true)"
      @view-file="(slug, name) => (fileSite = { slug, name })"
    />
    <NginxChangeDialog
      :change="change"
      :busy="change !== null && busy.has(change.site.slug)"
      @close="change = null"
      @confirm="change && runChange(change.kind, change.site)"
      @view-file="viewFile"
    />
    <NginxFileDialog :site="fileSite" :client="client" @close="fileSite = null" />
    <NginxLogsDialog :site="logSite" :client="client" @close="logSite = null" />
    <ReauthenticateDialog
      :open="verifying"
      :reason="t.reauth"
      @close="cancelVerify"
      @verified="verified"
    />
  </section>
</template>

<style scoped>
.ngx-page {
  min-width: 0;
}
.head-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.ngx-page > .form-error,
.ngx-page > .form-warn {
  margin: 0 0 12px;
}
.selinux {
  margin-top: 8px;
}
.selinux .hint {
  font-size: 12px;
}
.reason {
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-hover);
  color: var(--text-2);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.skeleton {
  display: grid;
  gap: 1px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--line);
}
.skeleton-row {
  display: grid;
  gap: 8px;
  padding: 14px 12px;
  background: var(--surface);
}
/* Floats over the page so a confirmation never pushes the list down while it is being read. */
.toast {
  position: fixed;
  inset-inline: 16px;
  bottom: 20px;
  z-index: 30;
  width: fit-content;
  max-width: min(560px, calc(100vw - 32px));
  margin: 0 auto;
  padding: 10px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  box-shadow: var(--shadow-popover);
  color: var(--text);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.ngx-toast-enter-active,
.ngx-toast-leave-active {
  transition:
    opacity var(--dur) var(--ease-out),
    transform var(--dur) var(--ease-out);
}
.ngx-toast-enter-from,
.ngx-toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
@media (max-width: 640px) {
  .head-actions {
    width: 100%;
  }
  .head-actions button {
    flex: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ngx-toast-enter-active,
  .ngx-toast-leave-active {
    transition: none;
  }
}
</style>
