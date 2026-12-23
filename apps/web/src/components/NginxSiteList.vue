<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import { EditOutlined, LockOutlined } from "@ant-design/icons-vue";
import { ref } from "vue";
import { en } from "../i18n/en.ts";
import type { NginxManagedSite } from "../nginx-protocol.ts";
import { destination, siteName, siteUrl } from "../nginx-view.ts";
import ActionMenu from "./ActionMenu.vue";

export type SiteAction = "edit" | "toggle" | "open" | "logs" | "file" | "remove";

const props = defineProps<{
  sites: NginxManagedSite[];
  /** Slugs with a change running. */
  busy: ReadonlySet<string>;
  /** False when Nginx does not load site files, so sites cannot be edited or enabled. */
  canSave: boolean;
}>();
const emit = defineEmits<{ action: [action: SiteAction, site: NginxManagedSite] }>();

const t = en.nginx;
const heading = ref<HTMLElement | null>(null);
defineExpose({ focus: () => heading.value?.focus() });

const editable = (site: NginxManagedSite): boolean => props.canSave && site.spec !== null;

function menuFor(site: NginxManagedSite) {
  const spec = site.spec;
  return [
    // Switching a site off is possible even while Nginx does not load the folder.
    ...(editable(site) || (site.spec && site.enabled)
      ? [{ id: "toggle", label: site.enabled ? t.disable : t.enable }]
      : []),
    ...(spec && site.enabled && siteUrl(spec) ? [{ id: "open", label: t.open }] : []),
    ...(spec ? [{ id: "logs", label: t.logs }] : []),
    { id: "file", label: t.viewFile },
    { id: "remove", label: t.remove, danger: true, separator: true },
  ];
}

const primary = (site: NginxManagedSite): SiteAction => (editable(site) ? "edit" : "file");
</script>

<template>
  <section aria-labelledby="ngx-sites-title">
    <h3 id="ngx-sites-title" ref="heading" class="title" tabindex="-1">
      {{ t.managedTitle }} <span class="count">{{ sites.length }}</span>
    </h3>
    <div class="wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">{{ t.colSite }}</th>
            <th scope="col">{{ t.colGoes }}</th>
            <th scope="col">{{ t.colProtocol }}</th>
            <th scope="col">{{ t.colState }}</th>
            <th scope="col">
              <span class="sr-only">{{ t.colActions }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="site in sites" :key="site.slug">
            <td class="site">
              <div class="names">
                <button
                  type="button"
                  class="name"
                  :aria-label="
                    (editable(site) ? t.editSite : t.viewFileOf).replace('{site}', siteName(site))
                  "
                  @click="emit('action', primary(site), site)"
                >
                  {{ siteName(site) }}
                </button>
                <span
                  v-if="site.spec && site.spec.serverNames.length > 1"
                  class="more"
                  :title="site.spec.serverNames.slice(1).join('\n')"
                >
                  {{ t.moreDomains.replace("{count}", String(site.spec.serverNames.length - 1)) }}
                  <span class="sr-only">: {{ site.spec.serverNames.slice(1).join(", ") }}</span>
                </span>
                <span v-if="site.modified" class="svc-flag" :title="t.modifiedHint">
                  <EditOutlined aria-hidden="true" />{{ t.modified }}
                </span>
                <span v-if="!site.spec" class="svc-flag">
                  <LockOutlined aria-hidden="true" />{{ t.unreadableShort }}
                </span>
              </div>
              <small v-if="!site.spec">{{ t.unreadable }}</small>
            </td>
            <td class="goes">
              <template v-if="site.spec">
                <span class="kind">{{ destination(site.spec.target).label }}</span>
                <span class="value">{{ destination(site.spec.target).value }}</span>
              </template>
              <span v-else class="value">{{ site.file }}</span>
            </td>
            <td class="protocol">
              <template v-if="site.spec">
                <LockOutlined v-if="site.spec.tls" aria-hidden="true" />
                {{ site.spec.tls ? t.https : t.http }}
              </template>
              <template v-else>—</template>
            </td>
            <td class="state">
              <span class="svc-state" :data-tone="site.enabled ? 'ok' : 'off'">
                <i aria-hidden="true" />{{ site.enabled ? t.enabled : t.disabled }}
              </span>
            </td>
            <td class="act">
              <div class="row-actions">
                <span
                  v-if="busy.has(site.slug)"
                  class="spinner"
                  role="status"
                  :aria-label="t.working.replace('{site}', siteName(site))"
                />
                <button
                  type="button"
                  class="quiet quick"
                  :aria-label="
                    (editable(site) ? t.editSite : t.viewFileOf).replace('{site}', siteName(site))
                  "
                  @click="emit('action', primary(site), site)"
                >
                  {{ editable(site) ? t.edit : t.viewFile }}
                </button>
                <ActionMenu
                  :name="siteName(site)"
                  :disabled="false"
                  :actions="menuFor(site)"
                  @action="emit('action', $event as SiteAction, site)"
                />
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.title {
  margin: 0 0 8px;
  font-size: 14px;
  font-weight: 600;
}
.title:focus {
  outline: none;
}
.title:focus-visible {
  box-shadow: var(--focus-ring);
}
.count {
  color: var(--text-3);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.wrap {
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}
th,
td {
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
  vertical-align: middle;
  text-align: start;
}
th {
  color: var(--text-3);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}
th:nth-child(1) {
  width: 36%;
}
th:nth-child(3) {
  width: 92px;
}
th:nth-child(4) {
  width: 108px;
}
th:nth-child(5) {
  width: 160px;
}
tbody tr:last-child td {
  border-bottom: 0;
}
tbody tr {
  transition: background var(--transition);
}
tbody tr:hover {
  background: var(--bg-hover);
}
.names {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
}
button.name {
  min-height: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--primary);
  font-size: 14px;
  font-weight: 600;
  text-align: start;
  overflow-wrap: anywhere;
}
button.name:hover:not(:disabled) {
  background: transparent;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.more {
  color: var(--text-3);
  font-size: 12px;
  white-space: nowrap;
}
.site small {
  display: block;
  margin-top: 4px;
  color: var(--text-3);
  font-size: 12px;
}
.kind {
  display: block;
  color: var(--text-3);
  font-size: 11px;
}
.value {
  display: block;
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.protocol {
  color: var(--text-2);
  font-size: 13px;
  white-space: nowrap;
}
.row-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  white-space: nowrap;
}
.quick {
  min-height: 32px;
  padding: 4px 12px;
  font-size: 12px;
}
@media (max-width: 900px) {
  thead {
    display: none;
  }
  table,
  tbody {
    display: block;
  }
  tr {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: "site act" "goes goes" "protocol state";
    align-items: center;
    padding: 6px 0;
    border-bottom: 1px solid var(--line);
  }
  tbody tr:last-child {
    border-bottom: 0;
  }
  td {
    padding: 4px 12px;
    border-bottom: 0;
  }
  .site {
    grid-area: site;
  }
  .act {
    grid-area: act;
  }
  .goes {
    grid-area: goes;
  }
  .protocol {
    grid-area: protocol;
  }
  .state {
    grid-area: state;
    justify-self: end;
  }
  .quick {
    min-height: 40px;
  }
}
</style>
