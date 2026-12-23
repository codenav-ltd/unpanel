// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { afterEach, describe, expect, it, vi } from "vitest";
import { nginxClient, nginxProblem, NginxRequestError } from "./nginx-client.ts";
import type { NginxSiteSpec } from "./nginx-protocol.ts";
import { needsStepUp } from "./step-up.ts";

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

function answering(data: unknown) {
  const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
    reply(200, { data }),
  );
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

const failing = (status: number, code: string, message = "No.") =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => reply(status, { error: { code, message } })),
  );

const spec: NginxSiteSpec = {
  slug: "app",
  serverNames: ["app.example.com"],
  enabled: true,
  ipv6: true,
  tls: null,
  target: { kind: "static", root: "/var/www/app", spa: false },
};
const hash = "a".repeat(64);

afterEach(() => vi.unstubAllGlobals());

describe("nginxClient", () => {
  it("posts each operation to the node's nginx route with its parameters", async () => {
    const fetcher = answering({});
    const client = nginxClient("nd 1/x");
    await client.status();
    await client.sites();
    await client.read("app");
    await client.certificates();
    await client.logs("app", "error", 200);
    await client.test();
    await client.apply(spec, null);
    await client.apply(spec, hash);
    await client.remove("app", hash);
    await client.reload();

    const calls = fetcher.mock.calls.map(([url, init]) => [url, JSON.parse(String(init.body))]);
    const base = "/api/v1/nodes/nd%201%2Fx/nginx/";
    expect(calls).toEqual([
      [`${base}status`, {}],
      [`${base}sites`, {}],
      [`${base}read`, { slug: "app" }],
      [`${base}certificates`, {}],
      [`${base}logs`, { slug: "app", kind: "error", lines: 200 }],
      [`${base}test`, {}],
      [`${base}apply`, { spec, expectedHash: null }],
      [`${base}apply`, { spec, expectedHash: hash }],
      [`${base}remove`, { slug: "app", expectedHash: hash }],
      [`${base}reload`, {}],
    ]);
    expect(fetcher.mock.calls.every(([, init]) => init.method === "POST")).toBe(true);
  });

  it("returns a rejected change as an answer, with its output", async () => {
    const rejected = { status: "rejected", output: "nginx: [emerg] …", alreadyBroken: false };
    answering(rejected);
    await expect(nginxClient("local").apply(spec, null)).resolves.toEqual(rejected);
  });

  it("keeps the panel's code and sentence, so a sudo request can be replayed", async () => {
    failing(403, "E_SUDO_REQUIRED", "Confirm your identity.");
    const failure = await nginxClient("local")
      .reload()
      .catch((error: unknown) => error);
    expect(needsStepUp(failure)).toBe(true);
    expect((failure as Error).message).toBe("Confirm your identity.");
  });

  it.each([
    [501, "E_CAPABILITY_MISSING", "unavailable"],
    [403, "E_FORBIDDEN", "forbidden"],
    [503, "E_NODE_OFFLINE", "offline"],
    [409, "E_CONFLICT", "conflict"],
    [404, "E_NOT_FOUND", "not-found"],
    [409, "E_BUSY", "busy"],
    [412, "E_PRECONDITION", "other"],
  ])("maps HTTP %i %s to %s", async (status, code, expected) => {
    failing(status, code);
    const failure = await nginxClient("local")
      .status()
      .catch((error: unknown) => error);
    expect(nginxProblem(failure)).toBe(expected);
  });

  it("does not claim nothing changed when a change gets no reply", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("offline"))),
    );
    const client = nginxClient("local");
    const write = await client.remove("app", hash).catch((error: unknown) => error);
    expect(nginxProblem(write)).toBe("network");
    expect((write as NginxRequestError).message).toContain("may already have been applied");
    const read = await client.sites().catch((error: unknown) => error);
    expect((read as NginxRequestError).message).toContain("Could not reach the panel");
  });

  it("passes an abort through instead of reporting it as a failure", async () => {
    const controller = new AbortController();
    controller.abort();
    const aborted = new DOMException("aborted", "AbortError");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(aborted)),
    );
    await expect(nginxClient("local").status({ signal: controller.signal })).rejects.toBe(aborted);
  });
});
