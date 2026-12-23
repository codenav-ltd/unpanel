<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import { en } from "../i18n/en.ts";
import type { NginxOtherSite } from "../nginx-protocol.ts";

defineProps<{ sites: NginxOtherSite[]; known: boolean }>();

const t = en.nginx;
</script>

<template>
  <section class="other" aria-labelledby="ngx-other-title">
    <h3 id="ngx-other-title">{{ t.otherTitle }}</h3>
    <p v-if="!known" class="hint">{{ t.otherUnknown }}</p>
    <p v-else-if="!sites.length" class="hint">{{ t.otherNone }}</p>
    <template v-else>
      <p class="hint">{{ t.otherHint }}</p>
      <ul>
        <li v-for="site in sites" :key="`${site.file}:${site.line}`">
          <span class="names">{{ site.serverNames.join(", ") || t.noName }}</span>
          <span v-if="site.listen.length" class="listen">{{
            t.listen.replace("{listen}", site.listen.join(", "))
          }}</span>
          <span class="where">{{ site.file }}:{{ site.line }}</span>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.other {
  margin-top: 28px;
}
h3 {
  margin: 0;
  color: var(--text-2);
  font-size: 13px;
  font-weight: 600;
}
.hint {
  margin: 4px 0 0;
  font-size: 12px;
}
ul {
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--line);
}
li {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr) minmax(0, 1.4fr);
  gap: 2px 16px;
  padding: 8px 0;
  border-bottom: 1px solid var(--line);
  color: var(--text-3);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.names {
  color: var(--text-2);
  font-size: 13px;
}
.where {
  font-family: var(--font-mono);
}
@media (max-width: 640px) {
  li {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
