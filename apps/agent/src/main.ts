// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { product } from "@unpanel/shared";
import {
  nginxMethods,
  privateKeyFromPem,
  PROTOCOL_VERSION,
  publicKeyFromPem,
  serviceMethods,
  termOpen,
} from "@unpanel/protocol";
import { createEndpoints } from "./endpoint.ts";
import { enrollAgent } from "./enroll.ts";
import { collectHostInfo } from "./host-info.ts";
import { connectAgent } from "./session.ts";
import { fileStreams } from "./file-streams.ts";
import { createFiles, filesPolicy } from "./files.ts";
import { createNginx } from "./nginx.ts";
import { createService, detectSystemd } from "./service.ts";
import { createTerminal } from "./term.ts";

if (process.argv[2] === "enroll") {
  runEnroll().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "enroll failed"}\n`);
    process.exit(1);
  });
} else if (process.argv.includes("--version")) {
  process.stdout.write(`${product.agentBin} ${product.version} (protocol ${PROTOCOL_VERSION})\n`);
} else {
  const socketPath = process.env["UNPANEL_SOCKET"];
  const url = process.env["UNPANEL_AGENT_URL"];
  const agentKeyFile = process.env["UNPANEL_AGENT_KEY"];
  const panelPubFile = process.env["UNPANEL_PANEL_PUB"];
  if ((!socketPath && !url) || !agentKeyFile || !panelPubFile) {
    process.stderr.write(
      "UNPANEL_AGENT_KEY, UNPANEL_PANEL_PUB, and either UNPANEL_SOCKET or UNPANEL_AGENT_URL are required\n",
    );
    process.exit(1);
  }
  const agentKey = privateKeyFromPem(readFileSync(agentKeyFile, "utf8"));
  const panelPublicKey = publicKeyFromPem(readFileSync(panelPubFile, "utf8"));
  const tlsCa = process.env["UNPANEL_TLS_CA"];
  const agentId = process.env["UNPANEL_AGENT_ID"];
  // A remote agent learns new panel addresses at runtime and saves them in its env file.
  const endpoints =
    url && agentId
      ? createEndpoints({
          urls: [
            url,
            ...(process.env["UNPANEL_AGENT_FALLBACK_URLS"] ?? "").split(" ").filter(Boolean),
          ],
          ...(tlsCa ? { tlsCa: readFileSync(tlsCa, "utf8") } : {}),
          envFile: process.env["UNPANEL_AGENT_ENV_FILE"] ?? `${product.paths.agentEtc}/agent.env`,
          tlsCaFile: tlsCa ?? `${product.paths.agentEtc}/panel-tls.pem`,
          agentId,
          panelPublicKey,
        })
      : null;
  const policy = filesPolicy();
  const files = policy.enabled ? createFiles({ policy }) : null;
  // Offered on every Linux machine: whether Nginx is installed is asked per request.
  const nginx =
    process.platform === "linux"
      ? createNginx({
          deny: policy.deny,
          staticRoots: policy.enabled ? policy.allow : [],
        })
      : null;
  void nginx?.recover();
  const connect = (
    terminal: Awaited<ReturnType<typeof createTerminal>>,
    systemd: Awaited<ReturnType<typeof detectSystemd>>,
  ): void => {
    connectAgent({
      ...(socketPath ? { socketPath } : {}),
      ...(endpoints ? { endpoints } : url ? { url } : {}),
      ...(!endpoints && tlsCa ? { tlsCa: readFileSync(tlsCa, "utf8") } : {}),
      agentKey,
      panelPublicKey,
      ...(agentId ? { agentId } : {}),
      hostInfo: collectHostInfo,
      streams: new Map([
        ...(terminal ? ([[termOpen.name, terminal.method]] as const) : []),
        ...(files ? fileStreams(files.guard) : []),
      ]),
      files,
      service: systemd ? createService() : null,
      nginx,
      capabilities: [
        ...(terminal ? [{ name: termOpen.capability, meta: { users: terminal.users } }] : []),
        ...(files ? [{ name: "fs", meta: policy.allow ? { allow: policy.allow } : {} }] : []),
        ...(nginx ? [{ name: nginxMethods.status.capability }] : []),
        ...(systemd
          ? [
              {
                name: serviceMethods.list.capability,
                meta: systemd.version === null ? {} : { version: systemd.version },
              },
            ]
          : []),
      ],
    });
    process.stdout.write(
      `${product.name} agent connecting${terminal ? "" : " (terminal unavailable on this machine)"}\n`,
    );
  };
  // The terminal loads node-pty first; without it the agent connects without terminals. Services are
  // offered only where systemd runs (not on macOS or in a container without it).
  void Promise.all([createTerminal(), detectSystemd()]).then(([terminal, systemd]) =>
    connect(terminal, systemd),
  );
}

async function runEnroll(): Promise<void> {
  const panel = flag("--panel");
  const token = flag("--token");
  const keyPath = flag("--key");
  const panelPubPath = flag("--panel-pub");
  if (!panel || !token || !keyPath || !panelPubPath) {
    process.stderr.write(
      `usage: ${product.agentBin} enroll --panel <url> --token <token> --key <file> --panel-pub <file>\n`,
    );
    process.exit(1);
  }
  const privateKey = loadOrCreateKey(keyPath);
  const exported = createPublicKey(privateKey).export({ type: "spki", format: "pem" });
  const pubPem = typeof exported === "string" ? exported : exported.toString();
  const caPath = flag("--tls-ca");
  const enrolled = await enrollAgent({
    panelUrl: panel,
    token,
    publicKeyPem: pubPem,
    ...(caPath ? { tlsCa: readFileSync(caPath, "utf8") } : {}),
  });
  writeFileSync(panelPubPath, enrolled.panelPublicKey);
  process.stdout.write(`${enrolled.agentId}\n`);
  if (enrolled.wsUrl) {
    process.stdout.write(
      `UNPANEL_AGENT_URL=${enrolled.wsUrl} UNPANEL_AGENT_ID=${enrolled.agentId} UNPANEL_AGENT_KEY=${keyPath} UNPANEL_PANEL_PUB=${panelPubPath} ${product.agentBin}\n`,
    );
  }
}

function loadOrCreateKey(keyPath: string): KeyObject {
  if (existsSync(keyPath)) return privateKeyFromPem(readFileSync(keyPath, "utf8"));
  const { privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  return privateKey;
}

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}
