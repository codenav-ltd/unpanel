// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { createPublicKey, type KeyObject } from "node:crypto";
import { join } from "node:path";
import { compareVersions, product } from "@unpanel/shared";
import {
  agentEndpointUpdate,
  certHttp01Detect,
  privateKeyFromPem,
  publicKeyFromPem,
  termOpen,
} from "@unpanel/protocol";
import { WebSocketServer, type WebSocket } from "ws";
import { createAudit } from "./audit/log.ts";
import { createAuth } from "./auth/service.ts";
import { createLoginSecurity } from "./auth/security.ts";
import { exportPanelDb, stageRestore } from "./backup/panel.ts";
import { openPanelData } from "./data/panel-data.ts";
import { createHub, HubCallError } from "./hub.ts";
import { createHistory } from "./metrics/history.ts";
import { agentWsUrl, createEndpointAnnouncer } from "./nodes/endpoint.ts";
import { createNodes } from "./nodes/store.ts";
import { createSettings, seedPublicUrl } from "./settings/store.ts";
import { findUpdate, releaseForVersion, UpdateError } from "./updates/check.ts";
import { createUpdateSecurity } from "./updates/security.ts";
import { readUpdateHistory } from "./updates/history.ts";
import { createApi, sessionTokenFromCookie } from "./http/api.ts";
import { createGateway } from "./http/gateway.ts";
import { terminalStream } from "./http/terminal.ts";
import { handleHttp } from "./http/node.ts";
import { createCertificates } from "./tls/store.ts";
import { createAcmeIssuer } from "./tls/acme.ts";
import { createPanelListener } from "./tls/listener.ts";
import { createAlerts } from "./alerts/service.ts";
import { createContainerWatch } from "./alerts/containers.ts";
import { FORECAST_WINDOW_MINUTES, hoursUntilFull } from "./metrics/forecast.ts";
import { createEmailMethods } from "./email/store.ts";
import { createFactors, digest } from "./auth/factors.ts";
import { createAccess } from "./auth/access.ts";

export async function startPanel(options: {
  panelKey: KeyObject;
  agentPublicKey: KeyObject;
  dataDir: string;
  host?: string;
  port?: number;
  socketPath?: string;
  secureCookie?: boolean;
  webRoot?: string;
  publicUrl?: string;
  tlsDefault?: boolean;
}): Promise<{
  port: number;
  setupToken: string | null;
  publicUrl: string;
  close: () => Promise<void>;
}> {
  const data = openPanelData(options.dataDir);
  const access = createAccess(data.db);
  const settings = createSettings(data.db, Date.now, (value) => factors.assertPublicUrl(value));
  const email = createEmailMethods({ db: data.db, masterKey: data.masterKey });
  const factors = createFactors({
    db: data.db,
    masterKey: data.masterKey,
    email,
    publicUrl: () => settings.view().publicUrl,
  });
  seedPublicUrl(settings, options.publicUrl);
  const security = createLoginSecurity({ db: data.db, masterKey: data.masterKey });
  const auth = await createAuth({
    access,
    db: data.db,
    masterKey: data.masterKey,
    setupToken: data.readSetupToken,
    clearSetupToken: data.clearSetupToken,
    security,
    factors,
  });
  const history = createHistory(
    data.db,
    () => settings.view().ops.historyDays * 24 * 60 * 60 * 1000,
  );
  if (options.webRoot && !existsSync(join(options.webRoot, "index.html"))) {
    throw new Error(`The web build is missing index.html (${options.webRoot}).`);
  }
  const nodes = createNodes(data.db);
  const legacy = settings.view().node;
  nodes.ensureLocal({
    agentPk: publicPem(options.agentPublicKey),
    name: legacy.name,
    tags: legacy.tags,
    maintenance: legacy.maintenance,
  });
  const audit = createAudit(data.db);
  const sampledAt = new Map<string, number>();
  // Bound once the announcer exists; it needs the hub and the certificates.
  let syncEndpoint: (nodeId: string) => void = () => undefined;
  const hub = createHub({
    panelKey: options.panelKey,
    agentKey: (agentId) =>
      agentId === "local" ? options.agentPublicKey : nodes.publicKey(agentId),
    nodeState: (agentId) => {
      const state = nodes.state(agentId);
      if (state === "unknown" && agentId === "local") return "active";
      return state;
    },
    panelVersion: product.version,
    record: (nodeId, sample, at) => {
      history.record(nodeId, at, sample);
      sampledAt.set(nodeId, at);
    },
    history: (nodeId, at, minutes) => history.series(nodeId, at, minutes),
    onPresence: (event, agentId) => {
      audit.record({
        action: `node.${event}`,
        result: event === "offline" ? "error" : "ok",
        nodeId: agentId,
      });
      if (event !== "offline") syncEndpoint(agentId);
    },
  });
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 28517;
  let actualPort = port;
  /** WebSockets accepted on the plain-HTTP listener; closed when HTTPS is activated. */
  const plainSockets: PlainSockets = { browsers: new Set(), agents: new Set() };
  const certificates = createCertificates({
    db: data.db,
    masterKey: data.masterKey,
    settings,
    port: () => actualPort,
    apply: (material) => listener.apply(material, host),
    issue: createAcmeIssuer({
      put: (params) => hub.http01(params),
      remove: (token) => hub.http01({ token }),
    }),
    detect: (domain, webroot) =>
      hub.call("local", certHttp01Detect, { domain, ...(webroot ? { webroot } : {}) }),
    record: (action, result, detail) => {
      audit.record({ action, result, params: { detail } });
      if (action === "certificate.activate" && result === "ok") {
        // Already-open ws:// sessions must also migrate to verified WSS. The
        // local agent uses the separate IPC server and stays connected.
        // Browser streams opened over plain HTTP close now, rather than continue unencrypted.
        for (const client of plainSockets.browsers) client.terminate();
        // Remote agents first learn the HTTPS address and certificate over the connection
        // they still have, then reconnect to it.
        void endpoints.announceAll().finally(() => {
          for (const client of plainSockets.agents) client.terminate();
        });
      }
    },
  });
  const endpoints = createEndpointAnnouncer({
    nodes: () => nodes.list(),
    endpointUrls: (nodeId) => hub.endpointUrls(nodeId),
    online: (nodeId) => hub.online(nodeId),
    send: (nodeId, target) =>
      hub.call(nodeId, agentEndpointUpdate, {
        urls: [target.url],
        ...(target.tlsCa ? { tlsCa: target.tlsCa } : {}),
      }),
    target: () => {
      const publicUrl = settings.view().publicUrl;
      if (!publicUrl) return null;
      const active = certificates.view().certificates.find((cert) => cert.active);
      const tlsCa =
        publicUrl.startsWith("https:") && active?.selfSigned
          ? certificates.publicCertificate()?.trim()
          : null;
      return { url: agentWsUrl(publicUrl), ...(tlsCa ? { tlsCa } : {}) };
    },
    record: (report, target) =>
      audit.record({
        action: "node.endpoint",
        result: report.outcome === "failed" ? "error" : "ok",
        nodeId: report.nodeId,
        params: {
          url: target.url,
          outcome: report.outcome,
          ...(report.detail ? { detail: report.detail } : {}),
        },
      }),
  });
  syncEndpoint = (nodeId) => endpoints.sync(nodeId);
  const secureCookie = (): boolean =>
    certificates.view().activeId !== null || (options.secureCookie ?? false);
  const containers = createContainerWatch({
    list: (nodeId) => hub.docker(nodeId, "containers", {}),
  });
  // Six hours of minute rows per node; refitting once a minute is plenty for an hours-ahead answer.
  const forecasts = new Map<string, { at: number; hours: number | null }>();
  const diskForecast = (nodeId: string): number | null => {
    const cached = forecasts.get(nodeId);
    if (cached && Date.now() - cached.at < 60_000) return cached.hours;
    const hours = hoursUntilFull(history.series(nodeId, Date.now(), FORECAST_WINDOW_MINUTES).disk);
    forecasts.set(nodeId, { at: Date.now(), hours });
    return hours;
  };
  const alerts = createAlerts({
    containers,
    diskForecast,
    email,
    db: data.db,
    masterKey: data.masterKey,
    nodes: () => nodes.list(),
    live: () => hub.live(),
    sampledAt: (id) => sampledAt.get(id) ?? 0,
    certificates: () => certificates.view().certificates,
    publicUrl: () => settings.view().publicUrl,
  });
  let armUpdateWatch = (): void => undefined;
  const updates = createUpdateSecurity({
    db: data.db,
    current: product.version,
    sourceUrl: product.sourceUrl,
    check: () =>
      findUpdate({
        current: product.version,
        manifestUrl: product.updatesUrl,
        sourceUrl: product.sourceUrl,
      }),
    apply: async (release) => {
      const result = await hub.upgrade("local", {
        version: release.version,
        fromVersion: product.version,
        operation:
          compareVersions(release.version, product.version) === -1 ? "downgrade" : "update",
        url: release.url,
        sha256: release.sha256,
      });
      return { accepted: true, version: result.version };
    },
    maintenance: () => nodes.get("local")?.maintenance === true,
    notify: (advisory, installAt) =>
      alerts.channels.notify(
        {
          title: `Unpanel · ${advisory.severity} security update`,
          text: `${advisory.id}: ${advisory.title}\nInstalled: ${product.version}\nFixed in: ${advisory.fixedVersion}${advisory.mitigation ? "\n" + advisory.mitigation : ""}${advisory.url ? "\n" + advisory.url : ""}${installAt ? "\nAutomatic installation is eligible after " + new Date(installAt).toISOString() + "; manual-review and maintenance holds still apply." : "\nOpen Settings → Updates to review and install the fix."}`,
          key: `security:${product.version}:${advisory.id}:${Math.floor(Date.now() / 86400000)}`,
        },
        advisory.severity === "critical" ? "critical" : "warning",
        [],
      ),
    record: (action, result, detail) => audit.record({ action, result, params: { detail } }),
  });
  const app = createApi({
    updateSecurity: updates,
    access,
    factors,
    email,
    auth,
    audit,
    snapshot: (nodeId) => hub.observe(nodeId),
    live: () => hub.live(),
    control: (nodeId, action) => hub.control(nodeId, action),
    configureSwap: (nodeId, sizeGib) => hub.configureSwap(nodeId, sizeGib),
    docker: async (nodeId, operation, params) => {
      const result = await hub.docker(nodeId, operation, params);
      // Stopping from here is deliberate; container alerts should not report it.
      if ((operation === "stop" || operation === "pause") && typeof params["id"] === "string")
        containers.stopped(nodeId, params["id"]);
      if (["start", "restart", "unpause", "recreate", "remove"].includes(operation))
        containers.changed(nodeId);
      return result;
    },
    files: {
      call: (nodeId, method, params) => hub.call(nodeId, method, params),
      openStream: (nodeId, request, callbacks) => hub.openStream(nodeId, request, callbacks),
    },
    services: { call: (nodeId, method, params) => hub.call(nodeId, method, params) },
    nginx: { call: (nodeId, method, params) => hub.call(nodeId, method, params) },
    disconnect: (nodeId, code) => hub.disconnect(nodeId, code),
    exportDb: (dest) => exportPanelDb(data.db, dest),
    stageRestore: (bytes) => stageRestore(options.dataDir, bytes),
    settings,
    security,
    catalog: nodes,
    panelPublicKeyPem: publicPem(options.panelKey),
    history: (nodeId, minutes) => history.series(nodeId, Date.now(), minutes),
    secureCookie,
    certificates,
    alerts,
    checkUpdate: () => updates.check(),
    updateHistory: () => readUpdateHistory(options.dataDir),
    applyUpdate: (version) => updates.install(version),
    announceEndpoint: () => endpoints.announceAll(),
    applyAgentUpdate: async (nodeId) => {
      if (nodeId === "local") {
        throw new UpdateError("E_CONFLICT", "The local agent is updated together with the panel.");
      }
      const node = hub.live().find((item) => item.id === nodeId);
      if (!node?.online) {
        throw new HubCallError(
          "E_NODE_OFFLINE",
          "The node is offline, so its agent update was not sent. Bring it online and try again.",
        );
      }
      if (!node.arch) {
        throw new UpdateError(
          "E_CONFLICT",
          "The node has not reported its architecture yet. Wait for its host details and try again.",
        );
      }
      const release = await releaseForVersion({
        version: product.version,
        arch: node.arch,
        manifestUrl: product.updatesUrl,
        sourceUrl: product.sourceUrl,
      });
      const result = await hub.upgradeAgent(nodeId, {
        version: release.version,
        url: release.url,
        sha256: release.sha256,
      });
      return { accepted: true as const, version: result.version };
    },
    onSettings: () => armUpdateWatch(),
  });
  const onRequest = handleHttp(app, options.webRoot, {
    authorizeBackup: (cookie) => {
      const user = auth.sessionUser(sessionTokenFromCookie(cookie, secureCookie()));
      return Boolean(user && access.get(user.id).role === "owner");
    },
  });

  const listener = createPanelListener({
    request: onRequest,
    redirectOrigin: () => (certificates.view().activeId ? settings.view().publicUrl : null),
    material: certificates.activeMaterial(),
  });
  const agentSockets = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 1024 * 1024,
  });
  agentSockets.on("connection", (socket) => hub.attach(socket));
  const gateway = createGateway({
    sessionUser: (token) => auth.sessionUser(token),
    tokenFromCookie: (cookie) => sessionTokenFromCookie(cookie, secureCookie()),
    publicOrigin: () => settings.view().publicUrl,
    methods: new Map([
      [
        termOpen.name,
        terminalStream({
          access: (userId) => access.get(userId),
          elevated: (userId, token) => factors.view(userId, digest(token)).elevated,
          audit,
        }),
      ],
    ]),
    openStream: (nodeId, request, callbacks) => hub.openStream(nodeId, request, callbacks),
  });
  routeUpgrades(listener.http, agentSockets, gateway, plainSockets);
  routeUpgrades(listener.https, agentSockets, gateway, null);
  await new Promise<void>((resolve, reject) => {
    listener.server.once("error", reject);
    listener.server.listen(port, host, () => {
      listener.server.off("error", reject);
      resolve();
    });
  });
  const address = listener.server.address();
  actualPort = typeof address === "object" && address ? address.port : port;
  if (options.tlsDefault && !certificates.view().activeId) {
    try {
      const base = new URL(settings.view().publicUrl || `https://127.0.0.1:${actualPort}`);
      base.protocol = "https:";
      const generated = await certificates.generate(base.hostname);
      const certificate = generated.certificates[0];
      if (!certificate) throw new Error("The default HTTPS certificate could not be generated.");
      await certificates.activate(certificate.id, base.origin, "install");
    } catch (error) {
      hub.close();
      gateway.close();
      agentSockets.close();
      await listener.close();
      auth.close();
      data.db.close();
      throw error;
    }
  }

  let ipc: Server | undefined;
  if (options.socketPath) {
    if (process.platform !== "win32") {
      try {
        unlinkSync(options.socketPath);
      } catch {
        // The previous socket file is already gone.
      }
    }
    ipc = createServer(onRequest);
    // The local agent connects over this socket; browsers never do.
    routeUpgrades(ipc, agentSockets, null, null);
    await listen(ipc, options.socketPath);
  }

  const renewalTimer = setInterval(() => certificates.checkRenewals(), 60 * 60_000);
  renewalTimer.unref();
  certificates.checkRenewals();
  // Monitoring must continue with every browser closed. live() requests fresh
  // samples; evaluation refuses stale readings and never substitutes zero.
  const alertTimer = setInterval(() => {
    try {
      alerts.engine.tick();
    } catch {
      audit.record({
        action: "alert.evaluate",
        result: "error",
        params: {
          detail:
            "Alert evaluation failed. Check the database and restart the panel if this persists.",
        },
      });
    }
  }, 15_000);
  const deliveryTimer = setInterval(() => {
    void alerts.channels.flush().catch(() =>
      audit.record({
        action: "alert.deliver",
        result: "error",
        params: { detail: "The notification queue could not be processed." },
      }),
    );
  }, 1000);
  alertTimer.unref();
  deliveryTimer.unref();

  let updateTimer: ReturnType<typeof setInterval> | undefined;
  armUpdateWatch = (): void => {
    if (updateTimer) clearInterval(updateTimer);
    updateTimer = undefined;
    const configured = settings.view().ops.updateHours;
    const hours =
      updates.policy().criticalAction === "install_after_deadline"
        ? Math.min(configured || 1, 1)
        : configured;
    if (hours <= 0) return;
    updateTimer = setInterval(
      () => {
        void runAutoUpdate();
      },
      hours * 60 * 60 * 1000,
    );
    updateTimer.unref();
  };
  const runAutoUpdate = async (): Promise<void> => {
    if (!auth.initialized()) return;
    try {
      await updates.automatic(settings.view().ops.autoUpdate);
    } catch {
      audit.record({
        action: "update.check",
        result: "error",
        params: { detail: "The background update check failed. Open Settings → Updates." },
      });
    }
  };
  armUpdateWatch();
  // After an update the browser reloads straight into Settings → Updates; have its answer ready.
  if (auth.initialized()) void updates.check();
  const startupUpdate = setTimeout(() => {
    if (
      settings.view().ops.updateHours > 0 ||
      updates.policy().criticalAction === "install_after_deadline"
    )
      void runAutoUpdate();
  }, 5000);
  startupUpdate.unref();

  return {
    port: actualPort,
    setupToken: data.readSetupToken(),
    publicUrl: settings.view().publicUrl,
    async close() {
      updates.close();
      clearTimeout(startupUpdate);
      if (updateTimer) clearInterval(updateTimer);
      clearInterval(renewalTimer);
      clearInterval(alertTimer);
      clearInterval(deliveryTimer);
      await alerts.close();
      hub.close();
      gateway.close();
      for (const client of agentSockets.clients) client.terminate();
      agentSockets.close();
      await listener.close();
      if (ipc) await closeServer(ipc);
      auth.close();
    },
  };
}

interface PlainSockets {
  browsers: Set<WebSocket>;
  agents: Set<WebSocket>;
}

/** One upgrade listener per server: ws servers sharing a server with `path` refuse each other's paths. */
function routeUpgrades(
  server: Server,
  agentSockets: WebSocketServer,
  gateway: ReturnType<typeof createGateway> | null,
  plain: PlainSockets | null,
): void {
  const track =
    (kind: keyof PlainSockets) =>
    (ws: WebSocket): void => {
      if (!plain) return;
      plain[kind].add(ws);
      ws.once("close", () => plain[kind].delete(ws));
    };
  server.on("upgrade", (req, socket, head) => {
    // The TLS listener may already have refused a plain-HTTP upgrade.
    if (socket.destroyed) return;
    if (new URL(req.url ?? "/", "http://panel").pathname === "/_agent/ws") {
      agentSockets.handleUpgrade(req, socket, head, (ws) => {
        track("agents")(ws);
        agentSockets.emit("connection", ws, req);
      });
      return;
    }
    if (gateway?.handleUpgrade(req, socket, head, track("browsers"))) return;
    socket.end("HTTP/1.1 404 Not Found\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
  });
}

function listen(server: Server, portOrPath: number | string, host?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    const done = (): void => {
      server.off("error", reject);
      resolve();
    };
    if (typeof portOrPath === "string") server.listen(portOrPath, done);
    else server.listen(portOrPath, host, done);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function publicPem(key: KeyObject): string {
  const publicKey = key.type === "private" ? createPublicKey(key) : key;
  const exported = publicKey.export({ type: "spki", format: "pem" });
  return typeof exported === "string" ? exported : exported.toString();
}

function readPem(envName: string): string {
  const file = process.env[envName];
  if (!file) throw new Error(`${envName} is not set`);
  return readFileSync(file, "utf8");
}

export function bootFromEnv(): void {
  const port = Number(process.env["UNPANEL_PORT"] ?? 28517);
  const host = process.env["UNPANEL_HOST"] ?? "127.0.0.1";
  const dataDir = process.env["UNPANEL_DATA_DIR"];
  const webRoot = process.env["UNPANEL_WEB_DIST"];
  const publicUrl = process.env["UNPANEL_PUBLIC_URL"];
  if (!dataDir) throw new Error("UNPANEL_DATA_DIR is not set");
  startPanel({
    panelKey: privateKeyFromPem(readPem("UNPANEL_PANEL_KEY")),
    agentPublicKey: publicKeyFromPem(readPem("UNPANEL_AGENT_PUB")),
    dataDir,
    host,
    port,
    secureCookie: process.env["UNPANEL_SECURE_COOKIE"] === "1",
    tlsDefault: process.env["UNPANEL_TLS_DEFAULT"] === "1",
    ...(process.env["UNPANEL_SOCKET"] ? { socketPath: process.env["UNPANEL_SOCKET"] } : {}),
    ...(webRoot ? { webRoot } : {}),
    ...(publicUrl ? { publicUrl } : {}),
  })
    .then(({ port: actual, setupToken, publicUrl: actualUrl }) => {
      process.stdout.write(`${product.name} panel listening on ${host}:${actual}\n`);
      if (setupToken) {
        const base = actualUrl || `http://127.0.0.1:${actual}`;
        process.stdout.write(`Setup: ${base}/?token=${setupToken}\n`);
      }
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : "panel failed"}\n`);
      process.exit(1);
    });
}

const isEntry = /(?:^|[\\/])server\.(?:ts|js|mjs)$/.test(process.argv[1] ?? "");

if (isEntry) bootFromEnv();
