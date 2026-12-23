// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { createHash, type KeyObject } from "node:crypto";
import net from "node:net";
import { rootCertificates } from "node:tls";
import { WebSocket, type RawData } from "ws";
import { product } from "@unpanel/shared";
import { ControlUnsupported, controlPanel } from "./control.ts";
import { sampleHost } from "./cpu.ts";
import { SwapRefused, configureSwap } from "./swap.ts";
import { performAgentUpgrade, performUpgrade } from "./upgrade.ts";
import { createHttp01Responder } from "./cert.ts";
import { createDocker, DockerError } from "./docker.ts";
import { createStreamHost, type StreamMethod } from "./stream-host.ts";
import { FilesError, filesPolicy, type createFiles } from "./files.ts";
import { ServiceError, type createService } from "./service.ts";
import { NginxError, type createNginx } from "./nginx.ts";
import { detectWebroot } from "./webroot.ts";
import type { createEndpoints } from "./endpoint.ts";
import {
  dockerMethods,
  dockerOperations,
  fsMethods,
  fsOperations,
  nginxMethods,
  nginxOperations,
  serviceMethods,
  serviceOperations,
} from "@unpanel/protocol";
import {
  agentEndpointUpdate,
  agentUpgrade,
  certHttp01Detect,
  certHttp01Put,
  certHttp01Remove,
  authMessage,
  closeCode,
  decodeTextFrame,
  encodeTextFrame,
  hostSwap,
  panelRestart,
  panelStop,
  panelUpgrade,
  PROTOCOL_VERSION,
  randomNonce,
  signMessage,
  systemInfo,
  metricsCpu,
  verifyMessage,
  welcomeMessage,
  type ErrorCode,
  type HostInfo,
  type TextFrame,
} from "@unpanel/protocol";

const agentMethods = new Set([
  ...dockerOperations.map((operation) => dockerMethods[operation].name),
  systemInfo.name,
  metricsCpu.name,
  panelUpgrade.name,
  agentUpgrade.name,
  agentEndpointUpdate.name,
  panelRestart.name,
  panelStop.name,
  hostSwap.name,
  certHttp01Put.name,
  certHttp01Remove.name,
  certHttp01Detect.name,
]);

function swapCode(error: SwapRefused): ErrorCode {
  if (error.message.startsWith("Choose")) return "E_INVALID_PARAMS";
  if (error.message.includes("already has swap") || error.message.includes("Not enough")) {
    return "E_CONFLICT";
  }
  if (error.message.startsWith("Could not create")) return "E_EXTERNAL";
  return "E_UNSUPPORTED";
}

export function connectAgent(options: {
  socketPath?: string;
  /** `ws://` or `wss://` URL of the panel's `/_agent/ws`. Used by remote nodes. */
  url?: string;
  tlsCa?: string;
  /** A remote agent's saved panel addresses, tried in order; replaces `url` and `tlsCa`. */
  endpoints?: ReturnType<typeof createEndpoints>;
  agentKey: KeyObject;
  panelPublicKey: KeyObject;
  agentId?: string;
  hostInfo?: () => HostInfo;
  /** Stream methods this agent serves, keyed by method name. */
  streams?: ReadonlyMap<string, StreamMethod>;
  /** File methods, when this node allows files. */
  files?: ReturnType<typeof createFiles> | null;
  /** Service methods, when this node runs systemd. */
  service?: ReturnType<typeof createService> | null;
  /** Nginx site methods, on Linux. */
  nginx?: ReturnType<typeof createNginx> | null;
  /** Capabilities reported in addition to the built-in ones, e.g. `term` when it loaded. */
  capabilities?: { name: string; meta?: Record<string, unknown> }[];
}): { stop: () => void } {
  const agentId = options.agentId ?? "local";
  const deny = filesPolicy().deny;
  const challenges = createHttp01Responder({ deny });
  const docker = createDocker();
  const hostInfo =
    options.hostInfo ??
    (() => {
      throw new Error("host info is unavailable");
    });
  let stopped = false;
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nonceA = "";
  /** Index into the address list; advances when a connection fails before the panel is verified. */
  let dial = 0;
  let streams: ReturnType<typeof createStreamHost> | undefined;

  const connect = (): void => {
    if (stopped) return;
    let panelVerified = false;
    nonceA = randomNonce();
    const urls = options.endpoints?.urls() ?? (options.url ? [options.url] : []);
    const url = urls[dial % Math.max(1, urls.length)];
    const tlsCa = options.endpoints ? options.endpoints.tlsCa() : options.tlsCa;
    socket = url
      ? new WebSocket(url, {
          perMessageDeflate: false,
          ...(tlsCa ? { ca: [...rootCertificates, tlsCa] } : {}),
        })
      : new WebSocket("ws://127.0.0.1/_agent/ws", {
          perMessageDeflate: false,
          createConnection: () => net.connect(options.socketPath ?? ""),
        });
    const current = socket;
    streams = createStreamHost({
      methods: options.streams ?? new Map(),
      send: (frame) => {
        if (current.readyState === WebSocket.OPEN) current.send(encodeTextFrame(frame));
      },
      sendBinary: (bytes) => {
        if (current.readyState === WebSocket.OPEN) current.send(bytes, { binary: true });
      },
      buffered: () => current.bufferedAmount,
    });
    const host = streams;
    socket.on("open", () => {
      socket?.send(
        encodeTextFrame({
          t: "hello",
          agentId,
          proto: PROTOCOL_VERSION,
          agentVer: product.version,
          nonceA,
          ts: Math.floor(Date.now() / 1000),
        }),
      );
    });
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        if (panelVerified) host.handleBinary(toBytes(data));
        return;
      }
      let frame: TextFrame;
      try {
        frame = decodeTextFrame(String(data));
      } catch {
        socket?.close(closeCode.malformed);
        return;
      }
      if (frame.t === "welcome") {
        const valid = verifyMessage(
          welcomeMessage(agentId, nonceA, frame.nonceM),
          frame.sigM,
          options.panelPublicKey,
        );
        if (!valid) {
          socket?.close(closeCode.authFailed);
          return;
        }
        panelVerified = true;
        const host = hostInfo();
        socket?.send(
          encodeTextFrame({
            t: "auth",
            sigA: signMessage(authMessage(agentId, frame.nonceM, nonceA), options.agentKey),
            caps: [
              { name: "docker", version: product.version, meta: { availability: "on-demand" } },
              { name: "cert", version: product.version },
              { name: "system", version: product.version },
              {
                name: "control",
                version: product.version,
                meta: { agentUpgrade: true },
              },
              ...(options.endpoints
                ? [{ name: "endpoint", meta: { urls: [...options.endpoints.urls()] } }]
                : []),
              ...(options.capabilities ?? []).map((capability) => ({
                ...capability,
                version: product.version,
              })),
            ],
            policyDigest: createHash("sha256").update("").digest("base64url"),
            host,
          }),
        );
        return;
      }
      if ((frame.t === "req" || frame.t === "sopen") && !panelVerified) {
        socket?.close(closeCode.authFailed);
        return;
      }
      if (panelVerified && host.handleText(frame)) return;
      if (frame.t === "req" && frame.m === systemInfo.name) {
        try {
          const info = systemInfo.result.parse(hostInfo());
          socket?.send(encodeTextFrame({ t: "res", id: frame.id, ok: true, r: info }));
        } catch (error) {
          socket?.send(
            encodeTextFrame({
              t: "res",
              id: frame.id,
              ok: false,
              e: {
                code: "E_INTERNAL",
                msg: error instanceof Error ? error.message : "system.info failed",
              },
            }),
          );
        }
      }
      if (frame.t === "req" && frame.m === metricsCpu.name) {
        socket?.send(
          encodeTextFrame({
            t: "res",
            id: frame.id,
            ok: true,
            r: sampleHost(),
          }),
        );
      }
      if (frame.t === "req" && frame.m === panelUpgrade.name) {
        void performUpgrade(frame.p)
          .then((result) => {
            socket?.send(encodeTextFrame({ t: "res", id: frame.id, ok: true, r: result }));
          })
          .catch((error: unknown) => {
            socket?.send(
              encodeTextFrame({
                t: "res",
                id: frame.id,
                ok: false,
                e: {
                  code: error instanceof ControlUnsupported ? "E_UNSUPPORTED" : "E_INTERNAL",
                  msg: error instanceof Error ? error.message : "update failed",
                },
              }),
            );
          });
      }
      if (frame.t === "req" && frame.m === agentUpgrade.name) {
        void performAgentUpgrade(frame.p, { agentId })
          .then((result) => {
            socket?.send(encodeTextFrame({ t: "res", id: frame.id, ok: true, r: result }));
          })
          .catch((error: unknown) => {
            socket?.send(
              encodeTextFrame({
                t: "res",
                id: frame.id,
                ok: false,
                e: {
                  code: error instanceof ControlUnsupported ? "E_UNSUPPORTED" : "E_INTERNAL",
                  msg: error instanceof Error ? error.message : "agent update failed",
                },
              }),
            );
          });
      }
      if (frame.t === "req" && frame.m === agentEndpointUpdate.name) {
        const parsed = agentEndpointUpdate.params.safeParse(frame.p);
        const endpoints = options.endpoints;
        const replySocket = socket;
        const reply = (result: Extract<TextFrame, { t: "res" }>): void => {
          if (replySocket?.readyState === WebSocket.OPEN) replySocket.send(encodeTextFrame(result));
        };
        if (!endpoints)
          reply({
            t: "res",
            id: frame.id,
            ok: false,
            e: { code: "E_UNSUPPORTED", msg: "This agent connects over the local socket." },
          });
        else if (!parsed.success)
          reply({
            t: "res",
            id: frame.id,
            ok: false,
            e: {
              code: "E_INVALID_PARAMS",
              msg: "The panel address was not valid. Nothing was saved.",
            },
          });
        else
          void endpoints
            .update(parsed.data)
            .then((r) => reply({ t: "res", id: frame.id, ok: true, r }))
            .catch((error: unknown) =>
              reply({
                t: "res",
                id: frame.id,
                ok: false,
                e: {
                  code: "E_INTERNAL",
                  msg: `Could not save the panel address on this server: ${error instanceof Error ? error.message : "write failed"}`,
                },
              }),
            );
      }
      if (frame.t === "req" && frame.m === hostSwap.name) {
        const parsed = hostSwap.params.safeParse(frame.p);
        if (!parsed.success) {
          socket?.send(
            encodeTextFrame({
              t: "res",
              id: frame.id,
              ok: false,
              e: {
                code: "E_INVALID_PARAMS",
                msg: "Choose 1, 2, 4, or 8 GiB. Nothing was changed.",
              },
            }),
          );
        } else {
          void configureSwap(parsed.data.sizeGib)
            .then((result) => {
              socket?.send(encodeTextFrame({ t: "res", id: frame.id, ok: true, r: result }));
            })
            .catch((error: unknown) => {
              socket?.send(
                encodeTextFrame({
                  t: "res",
                  id: frame.id,
                  ok: false,
                  e: {
                    code: error instanceof SwapRefused ? swapCode(error) : "E_INTERNAL",
                    msg: error instanceof Error ? error.message : "swap failed",
                  },
                }),
              );
            });
        }
      }
      const fileOperation =
        frame.t === "req" && options.files
          ? fsOperations.find((value) => fsMethods[value].name === frame.m)
          : undefined;
      if (frame.t === "req" && fileOperation && options.files) {
        const replySocket = socket;
        const reply = (result: Extract<TextFrame, { t: "res" }>): void => {
          if (replySocket?.readyState === WebSocket.OPEN) replySocket.send(encodeTextFrame(result));
        };
        void options.files
          .run(fileOperation, frame.p)
          .then((r) => reply({ t: "res", id: frame.id, ok: true, r }))
          .catch((error: unknown) =>
            reply({
              t: "res",
              id: frame.id,
              ok: false,
              e: {
                code: error instanceof FilesError ? error.code : "E_INTERNAL",
                msg: error instanceof Error ? error.message : "The file operation failed.",
              },
            }),
          );
        return;
      }
      const serviceOperation =
        frame.t === "req"
          ? serviceOperations.find((value) => serviceMethods[value].name === frame.m)
          : undefined;
      if (frame.t === "req" && serviceOperation) {
        answer(
          socket,
          frame.id,
          options.service
            ? options.service.run(serviceOperation, frame.p)
            : Promise.reject(
                new ServiceError("E_CAPABILITY_MISSING", "systemd is not running on this machine."),
              ),
          "The service request failed.",
        );
        return;
      }
      const nginxOperation =
        frame.t === "req"
          ? nginxOperations.find((value) => nginxMethods[value].name === frame.m)
          : undefined;
      if (frame.t === "req" && nginxOperation) {
        answer(
          socket,
          frame.id,
          options.nginx
            ? options.nginx.run(nginxOperation, frame.p)
            : Promise.reject(
                new NginxError(
                  "E_CAPABILITY_MISSING",
                  "Nginx sites are managed on Linux servers only.",
                ),
              ),
          "The Nginx request failed.",
        );
        return;
      }
      if (frame.t === "req" && !agentMethods.has(frame.m)) {
        socket?.send(
          encodeTextFrame({
            t: "res",
            id: frame.id,
            ok: false,
            e: {
              code: "E_UNSUPPORTED",
              msg: `This agent does not handle ${frame.m}. Update the agent on this machine. Nothing was changed.`,
            },
          }),
        );
      }
      if (frame.t === "req") {
        const operation = dockerOperations.find((value) => dockerMethods[value].name === frame.m);
        if (operation) {
          const replySocket = socket;
          const reply = (result: Extract<TextFrame, { t: "res" }>): void => {
            if (replySocket?.readyState === WebSocket.OPEN)
              replySocket.send(encodeTextFrame(result));
          };
          void docker
            .run(operation, frame.p)
            .then((r) => reply({ t: "res", id: frame.id, ok: true, r }))
            .catch((error: unknown) =>
              reply({
                t: "res",
                id: frame.id,
                ok: false,
                e: {
                  code: error instanceof DockerError ? error.code : "E_EXTERNAL",
                  msg: error instanceof Error ? error.message : "Docker request failed.",
                },
              }),
            );
        }
      }
      if (
        frame.t === "req" &&
        (frame.m === certHttp01Put.name ||
          frame.m === certHttp01Remove.name ||
          frame.m === certHttp01Detect.name)
      ) {
        const detect = (): Promise<unknown> => {
          const parsed = certHttp01Detect.params.safeParse(frame.p);
          if (!parsed.success)
            return Promise.reject(new Error("Invalid web root check parameters."));
          return detectWebroot(parsed.data.domain, {
            deny,
            ...(parsed.data.webroot ? { webroot: parsed.data.webroot } : {}),
          });
        };
        const work =
          agentId !== "local"
            ? Promise.reject(
                new Error("Panel HTTP-01 validation is only supported by the local agent."),
              )
            : frame.m === certHttp01Put.name
              ? challenges.put(frame.p)
              : frame.m === certHttp01Detect.name
                ? detect()
                : challenges.remove(frame.p);
        void work
          .then((r) => socket?.send(encodeTextFrame({ t: "res", id: frame.id, ok: true, r })))
          .catch((error: unknown) =>
            socket?.send(
              encodeTextFrame({
                t: "res",
                id: frame.id,
                ok: false,
                e: {
                  code: "E_EXTERNAL",
                  msg: error instanceof Error ? error.message : "HTTP-01 validation failed.",
                },
              }),
            ),
          );
      }
      if (frame.t === "req" && (frame.m === panelRestart.name || frame.m === panelStop.name)) {
        const action = frame.m === panelRestart.name ? "restart" : "stop";
        try {
          socket?.send(
            encodeTextFrame({ t: "res", id: frame.id, ok: true, r: controlPanel(action) }),
          );
        } catch (error) {
          socket?.send(
            encodeTextFrame({
              t: "res",
              id: frame.id,
              ok: false,
              e: {
                code: error instanceof ControlUnsupported ? "E_UNSUPPORTED" : "E_INTERNAL",
                msg: error instanceof Error ? error.message : `${action} failed`,
              },
            }),
          );
        }
      }
    });
    socket.on("close", (code) => {
      host.closeAll();
      if (stopped || code === closeCode.replaced || code === closeCode.incompatible) return;
      // Before the panel is verified this address failed, so try the next one. After a
      // working session ends, start again from the newest address.
      dial = panelVerified ? 0 : dial + 1;
      // A disabled or removed node backs off for an hour instead of reconnecting immediately.
      const delay = code === closeCode.disabled ? 60 * 60 * 1000 : 1000;
      timer = setTimeout(connect, delay);
    });
    socket.on("error", () => {
      socket?.close();
    });
  };

  connect();
  return {
    stop() {
      challenges.close();
      stopped = true;
      streams?.closeAll();
      if (timer) clearTimeout(timer);
      socket?.close();
    },
  };
}

/** Replies to one request with a module's result, or with its error and protocol code. */
function answer(
  socket: WebSocket | undefined,
  id: Extract<TextFrame, { t: "req" }>["id"],
  work: Promise<unknown>,
  fallback: string,
): void {
  const reply = (result: Extract<TextFrame, { t: "res" }>): void => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(encodeTextFrame(result));
  };
  void work
    .then((r) => reply({ t: "res", id, ok: true, r }))
    .catch((error: unknown) =>
      reply({
        t: "res",
        id,
        ok: false,
        e: {
          code:
            error instanceof ServiceError || error instanceof NginxError
              ? error.code
              : "E_EXTERNAL",
          msg: error instanceof Error ? error.message : fallback,
        },
      }),
    );
}

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data);
  return data instanceof ArrayBuffer ? new Uint8Array(data) : data;
}
