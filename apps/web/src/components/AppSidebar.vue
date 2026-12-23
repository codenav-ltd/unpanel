<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright (C) 2026 CodeNav Ltd and contributors
-->
<script setup lang="ts">
import {
  AimOutlined,
  AppstoreOutlined,
  BellOutlined,
  CloudServerOutlined,
  CloudDownloadOutlined,
  ClusterOutlined,
  CodeOutlined,
  ContainerOutlined,
  DashboardOutlined,
  DownOutlined,
  FolderOpenOutlined,
  GlobalOutlined,
  LogoutOutlined,
  MenuOutlined,
  PlusOutlined,
  RightOutlined,
  SafetyCertificateOutlined,
  SafetyOutlined,
  ScheduleOutlined,
  SettingOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons-vue";
import { product } from "@unpanel/shared";
import { isNodePage } from "../app/route.ts";
import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch, type Component } from "vue";
import { en } from "../i18n/en.ts";

export type ShellPage =
  | "overview"
  | "dashboard"
  | "host"
  | "docker"
  | "nginx"
  | "services"
  | "files"
  | "terminal"
  | "settings"
  | "certificates"
  | "alerts";

export interface SideNode {
  id: string;
  name: string;
  hostname: string | null;
  status: "pending" | "active" | "disabled";
  online: boolean;
}

const props = withDefaults(
  defineProps<{
    page: ShellPage;
    pending: boolean;
    nodes?: SideNode[];
    nodeId?: string;
    updateVersion?: string;
    automaticUpdate?: boolean;
    canManage: boolean;
  }>(),
  { nodes: () => [], nodeId: "", updateVersion: "", automaticUpdate: false },
);

const emit = defineEmits<{
  signOut: [];
  navigate: [page: ShellPage];
  openNode: [id: string];
  addNode: [];
  menu: [payload: { id: string; x: number; y: number }];
  reviewUpdate: [];
  drawerChange: [open: boolean];
}>();

const sectionLabel = computed(() => {
  if (!isNodePage(props.page)) return en.nav.node;
  const node = props.nodes.find((item) => item.id === props.nodeId);
  return node?.name || node?.hostname || en.shell.localNode;
});

function nodeName(node: SideNode): string {
  return node.name || node.hostname || en.shell.localNode;
}

function nodePresence(node: SideNode): string {
  if (node.status === "disabled") return en.shell.statusDisabled;
  if (node.status === "pending") return en.shell.waitingAgent;
  return node.online ? en.shell.statusOnline : en.shell.statusOffline;
}

function dotState(node: SideNode): "online" | "wait" | "off" | "disabled" {
  if (node.status === "disabled") return "disabled";
  if (node.status === "pending") return "wait";
  return node.online ? "online" : "off";
}

type Item = {
  label: string;
  group: "node" | "global";
  icon: Component;
} & ({ id: ShellPage; enabled: true } | { id: string; enabled: false });

const items: Item[] = [
  {
    id: "dashboard",
    label: en.nav.dashboard,
    group: "node",
    enabled: true,
    icon: DashboardOutlined,
  },
  {
    id: "host",
    label: en.nav.host,
    group: "node",
    enabled: true,
    icon: CloudServerOutlined,
  },
  {
    id: "docker",
    label: en.nav.docker,
    group: "node",
    enabled: true,
    icon: ContainerOutlined,
  },
  {
    id: "pm2",
    label: en.nav.pm2,
    group: "node",
    enabled: false,
    icon: ClusterOutlined,
  },
  {
    id: "nginx",
    label: en.nav.nginx,
    group: "node",
    enabled: false,
    icon: GlobalOutlined,
  },
  {
    id: "services",
    label: en.nav.services,
    group: "node",
    enabled: true,
    icon: UnorderedListOutlined,
  },
  { id: "files", label: en.nav.files, group: "node", enabled: true, icon: FolderOpenOutlined },
  {
    id: "terminal",
    label: en.nav.terminal,
    group: "node",
    enabled: true,
    icon: CodeOutlined,
  },
  {
    id: "firewall",
    label: en.nav.firewall,
    group: "node",
    enabled: false,
    icon: SafetyOutlined,
  },
  {
    id: "cron",
    label: en.nav.cron,
    group: "node",
    enabled: false,
    icon: ScheduleOutlined,
  },
  {
    id: "certificates",
    label: en.nav.certificates,
    group: "global",
    enabled: true,
    icon: SafetyCertificateOutlined,
  },
  {
    id: "alerts",
    label: en.nav.alerts,
    group: "global",
    enabled: true,
    icon: BellOutlined,
  },
  {
    id: "probes",
    label: en.nav.probes,
    group: "global",
    enabled: false,
    icon: AimOutlined,
  },
  {
    id: "backups",
    label: en.nav.backups,
    group: "global",
    enabled: false,
    icon: CloudServerOutlined,
  },
  {
    id: "settings",
    label: en.nav.settings,
    group: "global",
    enabled: true,
    icon: SettingOutlined,
  },
];

const drawer = ref(false);
const sidebarId = useId();
const menuHandle = ref<HTMLButtonElement | null>(null);
const sidebar = ref<HTMLElement | null>(null);
const mobileQuery = window.matchMedia("(max-width: 768px)");
const mobile = ref(mobileQuery.matches);
function updateMobile(): void {
  mobile.value = mobileQuery.matches;
}
watch(drawer, (open) => {
  if (!mobile.value) return;
  void nextTick(() => {
    if (open) sidebar.value?.querySelector<HTMLButtonElement>("button")?.focus();
    else if (
      !hasOverlay() &&
      (!document.activeElement ||
        document.activeElement === document.body ||
        sidebar.value?.contains(document.activeElement))
    )
      menuHandle.value?.focus();
  });
});
watch([mobile, drawer], ([isMobile, open]) => emit("drawerChange", isMobile && open), {
  immediate: true,
});
const nodesOpen = ref(true);
// Planned modules stay in the list above but are not shown until they exist.
// Journals and access logs can hold secrets, so Services and Nginx are for owners and admins
// only (Q18, Q19).
const nodeItems = computed(() =>
  items.filter(
    (item) =>
      item.enabled &&
      item.group === "node" &&
      (props.canManage || !["nginx", "services"].includes(item.id)),
  ),
);
const globalItems = computed(() =>
  items.filter(
    (item) =>
      item.enabled &&
      item.group === "global" &&
      (props.canManage || !["alerts", "certificates"].includes(item.id)),
  ),
);

function hasOverlay(): boolean {
  return Boolean(
    document.querySelector(
      'dialog[open], [role="dialog"][aria-modal="true"]:not(.sider), .node-menu',
    ),
  );
}

function onKey(event: KeyboardEvent): void {
  if (!mobile.value || !drawer.value || hasOverlay()) return;
  if (event.key === "Escape") {
    event.preventDefault();
    drawer.value = false;
    return;
  }
  if (event.key !== "Tab") return;
  const buttons = [
    ...(sidebar.value?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []),
  ].filter((button) => !button.closest("[inert]") && button.getClientRects().length > 0);
  const first = buttons[0];
  const last = buttons.at(-1);
  if (!first || !last) return;
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !sidebar.value?.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !sidebar.value?.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

onMounted(() => {
  globalThis.addEventListener("keydown", onKey);
  mobileQuery.addEventListener("change", updateMobile);
});

onUnmounted(() => {
  emit("drawerChange", false);
  globalThis.removeEventListener("keydown", onKey);
  mobileQuery.removeEventListener("change", updateMobile);
});

function closeDrawer(): void {
  drawer.value = false;
}

function go(next: ShellPage): void {
  emit("navigate", next);
  drawer.value = false;
}

function pick(id: string): void {
  emit("openNode", id);
  drawer.value = false;
}

function add(): void {
  emit("addNode");
  drawer.value = false;
}

function onMenu(event: MouseEvent, id: string): void {
  emit("menu", { id, x: event.clientX, y: event.clientY });
}

function onItem(item: Item): void {
  if (item.enabled) go(item.id);
}
</script>

<template>
  <button
    v-if="drawer"
    class="drawer-backdrop"
    type="button"
    :aria-label="en.nav.closeMenu"
    @click="closeDrawer"
  />
  <button
    ref="menuHandle"
    class="menu-handle"
    :class="{ 'is-hidden': drawer }"
    type="button"
    :aria-label="en.nav.openMenu"
    :aria-expanded="drawer"
    :aria-controls="sidebarId"
    @click="drawer = true"
  >
    <MenuOutlined aria-hidden="true" />
  </button>
  <aside
    :id="sidebarId"
    ref="sidebar"
    class="sider"
    :class="{ 'drawer-open': drawer }"
    :inert="mobile && !drawer"
    :role="mobile && drawer ? 'dialog' : undefined"
    :aria-modal="mobile && drawer ? true : undefined"
    :aria-label="mobile && drawer ? en.nav.openMenu : undefined"
  >
    <div class="sider-brand">
      <svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
        <path class="brand-mark-u" d="M6 7v12a7 7 0 0 0 7 7h6a7 7 0 0 0 7-7V7" />
        <path class="brand-mark-pulse" d="M10.5 17.5h3l1.8-5 2.6 8 1.8-4.5h2" />
      </svg>
      <span class="brand-text">{{ product.name }}</span>
      <span class="sider-version">{{ product.version }}</span>
    </div>
    <nav class="sider-nav" :aria-label="product.name">
      <button
        class="nav-item"
        type="button"
        :aria-current="page === 'overview' ? 'page' : undefined"
        @click="go('overview')"
      >
        <AppstoreOutlined aria-hidden="true" />
        <span>{{ en.nav.overview }}</span>
      </button>
      <button
        class="nav-group-toggle"
        type="button"
        :aria-expanded="nodesOpen"
        @click="nodesOpen = !nodesOpen"
      >
        <span class="nav-group-label">{{ en.nav.nodes }}</span>
        <DownOutlined
          class="nav-chevron"
          :data-open="nodesOpen ? 'true' : 'false'"
          aria-hidden="true"
        />
      </button>
      <div class="node-fold" :data-open="nodesOpen ? 'true' : 'false'" :inert="!nodesOpen">
        <div class="node-fold-inner">
          <div class="node-list">
            <button
              v-for="node in nodes"
              :key="node.id"
              class="nav-item node-row"
              type="button"
              :aria-current="
                (page === 'dashboard' || page === 'host') && node.id === nodeId ? 'page' : undefined
              "
              :aria-label="`${nodeName(node)}, ${nodePresence(node)}`"
              :title="nodePresence(node)"
              @click="pick(node.id)"
              @contextmenu.prevent="onMenu($event, node.id)"
            >
              <span class="node-dot" :data-state="dotState(node)" aria-hidden="true" />
              <span class="node-row-name">{{ nodeName(node) }}</span>
            </button>
          </div>
          <button
            v-if="canManage"
            class="nav-item node-add"
            type="button"
            aria-haspopup="dialog"
            @click="add"
          >
            <PlusOutlined aria-hidden="true" />
            <span>{{ en.shell.addNode }}</span>
          </button>
        </div>
      </div>
      <p class="nav-group">{{ sectionLabel }}</p>
      <button
        v-for="item in nodeItems"
        :key="item.id"
        class="nav-item"
        type="button"
        :aria-current="page === item.id ? 'page' : undefined"
        @click="onItem(item)"
      >
        <component :is="item.icon" aria-hidden="true" />
        <span>{{ item.label }}</span>
      </button>
      <p class="nav-group">{{ en.nav.global }}</p>
      <button
        v-for="item in globalItems"
        :key="item.id"
        class="nav-item"
        type="button"
        :aria-current="page === item.id ? 'page' : undefined"
        @click="onItem(item)"
      >
        <component :is="item.icon" aria-hidden="true" />
        <span>{{ item.label }}</span>
      </button>
    </nav>
    <div class="sider-utility">
      <Transition name="utility-update">
        <button
          v-if="updateVersion"
          class="sidebar-update"
          type="button"
          @click="emit('reviewUpdate')"
        >
          <CloudDownloadOutlined aria-hidden="true" />
          <span class="sidebar-update-copy">
            <strong>{{ en.updates.availableShort }}</strong>
            <small>
              {{ automaticUpdate ? en.updates.automaticQueued : `v${updateVersion}` }}
            </small>
          </span>
          <RightOutlined class="sidebar-update-arrow" aria-hidden="true" />
        </button>
      </Transition>
      <button
        class="nav-item"
        type="button"
        :disabled="pending"
        :aria-busy="pending"
        @click="emit('signOut')"
      >
        <span v-if="pending" class="spinner" aria-hidden="true" />
        <LogoutOutlined v-else aria-hidden="true" />
        <span>{{ en.shell.signOut }}</span>
      </button>
    </div>
  </aside>
</template>
