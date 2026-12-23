// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import {
  decodeTextFrame,
  encodeTextFrame,
  PROTOCOL_VERSION,
  signMessage,
  welcomeMessage,
  type TextFrame,
} from "@unpanel/protocol";
import { WebSocketServer } from "ws";
import { expect, it } from "vitest";
import { collectHostInfo } from "./host-info.ts";
import { createNginx } from "./nginx.ts";
import { connectAgent } from "./session.ts";

type Reply = Extract<TextFrame, { t: "res" }>;

/** Connects a real agent session to a scripted panel, sends the requests, and returns the replies. */
async function ask(
  nginx: ReturnType<typeof createNginx> | null,
  requests: { m: string; p: unknown }[],
): Promise<Reply[]> {
  const panelKey = generateKeyPairSync("ed25519");
  const server = createServer();
  const wss = new WebSocketServer({ server });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  const replies = new Promise<Reply[]>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The agent did not answer")), 3000);
    const got: Reply[] = [];
    wss.once("connection", (socket) => {
      socket.on("message", (data) => {
        const frame = decodeTextFrame(String(data));
        if (frame.t === "hello") {
          socket.send(
            encodeTextFrame({
              t: "welcome",
              proto: PROTOCOL_VERSION,
              panelVer: "test",
              nonceM: "panel-nonce",
              sigM: signMessage(
                welcomeMessage(frame.agentId, frame.nonceA, "panel-nonce"),
                panelKey.privateKey,
              ),
            }),
          );
        }
        if (frame.t === "auth") {
          requests.forEach((request, index) =>
            socket.send(encodeTextFrame({ t: "req", id: index + 1, m: request.m, p: request.p })),
          );
        }
        if (frame.t === "res") {
          got.push(frame);
          if (got.length === requests.length) {
            clearTimeout(timer);
            resolve(got.toSorted((a, b) => Number(a.id) - Number(b.id)));
          }
        }
      });
    });
  });
  const agent = connectAgent({
    url: `ws://127.0.0.1:${address.port}`,
    agentKey: generateKeyPairSync("ed25519").privateKey,
    panelPublicKey: panelKey.publicKey,
    hostInfo: collectHostInfo,
    nginx,
  });
  try {
    return await replies;
  } finally {
    agent.stop();
    for (const client of wss.clients) client.terminate();
    wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

it("answers nginx.* requests once each, with protocol error codes", async () => {
  const replies = await ask(createNginx({ binaryDirs: [] }), [
    { m: "nginx.status", p: {} },
    { m: "nginx.sites", p: {} },
    { m: "nginx.read", p: { slug: "../x" } },
  ]);
  expect(replies).toMatchObject([
    { ok: true, r: { installed: false } },
    { ok: false, e: { code: "E_CAPABILITY_MISSING" } },
    { ok: false, e: { code: "E_INVALID_PARAMS" } },
  ]);
});

it("replies E_CAPABILITY_MISSING on a machine that is not Linux", async () => {
  const replies = await ask(null, [{ m: "nginx.status", p: {} }]);
  expect(replies[0]).toMatchObject({ ok: false, e: { code: "E_CAPABILITY_MISSING" } });
});
