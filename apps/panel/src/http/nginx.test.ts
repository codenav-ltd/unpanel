// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import {
  nginxOperations,
  nginxWrites,
  type MethodDef,
  type NginxChangeResult,
  type NginxOperation,
  type NginxSiteSpec,
} from "@unpanel/protocol";
import type { UserRole } from "@unpanel/shared";
import type { AuditInput } from "../audit/log.ts";
import { HubCallError } from "../hub.ts";
import { registerNginxApi } from "./nginx.ts";

let signedIn: boolean;
let role: UserRole;
let nodeIds: string[] | null;
let locked: boolean;
let elevated: boolean;
let audit: AuditInput[];
let calls: { nodeId: string; method: string; params: unknown }[];
let outcome: (method: string) => unknown;
let app: Hono;

const hash = "a".repeat(64);
const applied: NginxChangeResult = { status: "applied", hash, reloaded: true, warnings: [] };
const rejected: NginxChangeResult = {
  status: "rejected",
  output: "nginx: [emerg] SECRETOUTPUT in /etc/nginx/nginx.conf:3",
  alreadyBroken: false,
};
const results: Record<string, unknown> = {
  "nginx.status": { installed: false },
  "nginx.apply": applied,
  "nginx.remove": { ...applied, hash: null },
  "nginx.reload": { ...applied, hash: null },
};

const spec: NginxSiteSpec = {
  slug: "my-app",
  serverNames: ["example.com", "www.example.com"],
  enabled: true,
  ipv6: true,
  tls: {
    certificate: "/etc/ssl/private-place/fullchain.pem",
    key: "/etc/ssl/private-place/privkey.pem",
    redirectHttp: true,
    hsts: false,
  },
  target: {
    kind: "proxy",
    upstream: "http://10.0.0.7:3000",
    websocket: true,
    preserveHost: true,
    bodyLimitMb: 10,
    readTimeoutSec: 60,
  },
};

beforeEach(() => {
  signedIn = true;
  role = "owner";
  nodeIds = null;
  locked = false;
  elevated = true;
  audit = [];
  calls = [];
  outcome = (method) => results[method] ?? {};
  app = new Hono();
  registerNginxApi(app, {
    user: () => (signedIn ? { id: "u1", username: "alice" } : null),
    access: () => ({ role, nodeIds, locked }),
    elevated: () => elevated,
    audit: { record: (input) => audit.push(input) },
    ip: () => "203.0.113.9",
    call: async <Params, Result>(
      nodeId: string,
      method: MethodDef<Params, Result>,
      params: Params,
    ) => {
      calls.push({ nodeId, method: method.name, params });
      const value = outcome(method.name);
      if (value instanceof Error) throw value;
      return value as Result;
    },
  });
});

const post = (operation: string, body?: unknown, node = "n1"): Promise<Response> =>
  Promise.resolve(
    app.request(`/api/v1/nodes/${node}/nginx/${operation}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

const errorOf = async (response: Response): Promise<{ code: string; message: string }> =>
  ((await response.json()) as { error: { code: string; message: string } }).error;

/** One valid request for each operation. */
const requests: [NginxOperation, unknown][] = [
  ["status", {}],
  ["sites", {}],
  ["read", { slug: "my-app" }],
  ["certificates", {}],
  ["logs", { slug: "my-app", kind: "access" }],
  ["test", {}],
  ["apply", { spec, expectedHash: null }],
  ["remove", { slug: "my-app", expectedHash: hash }],
  ["reload", {}],
];

const details = (): unknown[] => audit.map((entry) => entry.params?.["detail"]);

describe("nginx API", () => {
  it("covers every Nginx operation", () => {
    expect(requests.map(([operation]) => operation).sort()).toEqual([...nginxOperations].sort());
  });

  it("answers anonymous requests with 401", async () => {
    signedIn = false;
    for (const [operation, body] of requests) {
      const response = await post(operation, body);
      expect(response.status).toBe(401);
      expect((await errorOf(response)).code).toBe("E_UNAUTHENTICATED");
    }
    expect(calls).toEqual([]);
    expect(audit).toEqual([]);
  });

  it("is for owners and admins only", async () => {
    for (const denied of ["operator", "viewer"] as const) {
      role = denied;
      for (const [operation, body] of requests) {
        const response = await post(operation, body);
        expect(response.status).toBe(403);
        expect((await errorOf(response)).code).toBe("E_FORBIDDEN");
      }
    }
    locked = true;
    expect((await post("status")).status).toBe(403);
    expect(calls).toEqual([]);
    expect(audit).toEqual([]);

    locked = false;
    for (const allowed of ["owner", "admin"] as const) {
      role = allowed;
      for (const [operation, body] of requests) {
        expect((await post(operation, body)).status).toBe(200);
      }
    }
  });

  it("refuses nodes the user cannot see", async () => {
    role = "admin";
    nodeIds = ["n2"];
    const response = await post("status", {}, "n1");
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe("E_FORBIDDEN");
    expect((await post("status", {}, "n2")).status).toBe(200);
    expect(calls.map((call) => call.nodeId)).toEqual(["n2"]);
  });

  it("needs a sudo session for every change but for no read", async () => {
    elevated = false;
    for (const [operation, body] of requests) {
      const response = await post(operation, body);
      if (nginxWrites.includes(operation)) {
        expect(response.status).toBe(403);
        expect(await errorOf(response)).toEqual({
          code: "E_SUDO_REQUIRED",
          message: "Confirm your identity before changing Nginx.",
        });
      } else expect(response.status).toBe(200);
    }
    expect(calls.map((call) => call.method)).toEqual(
      requests
        .filter(([operation]) => !nginxWrites.includes(operation))
        .map(([operation]) => `nginx.${operation}`),
    );
    expect(audit).toEqual([]);
  });

  it("passes the agent's result through for reads and audits none of them", async () => {
    const response = await post("status");
    expect(await response.json()).toEqual({ data: { installed: false } });
    await post("logs", { slug: "my-app", kind: "error" });
    expect(calls).toEqual([
      { nodeId: "n1", method: "nginx.status", params: {} },
      { nodeId: "n1", method: "nginx.logs", params: { slug: "my-app", kind: "error", lines: 200 } },
    ]);
    outcome = () => new HubCallError("E_TIMEOUT", "The agent did not answer in time.");
    expect((await post("test")).status).toBe(504);
    expect(audit).toEqual([]);
  });

  it("rejects invalid parameters with the schema's message before the agent hears of them", async () => {
    const bad: [string, unknown][] = [
      ["status", { page: 2 }],
      ["read", { slug: "../nginx" }],
      ["logs", { slug: "my-app", kind: "access", lines: 5000 }],
      ["logs", { slug: "my-app", kind: "debug" }],
      ["apply", { spec }],
      ["apply", { spec: { ...spec, serverNames: [] }, expectedHash: null }],
      ["apply", { spec, expectedHash: "abc" }],
      ["remove", { slug: "my-app", expectedHash: null }],
      ["reload", [1]],
    ];
    for (const [operation, body] of bad) {
      const response = await post(operation, body);
      expect(response.status).toBe(400);
      expect((await errorOf(response)).code).toBe("E_INVALID_PARAMS");
    }
    const worded = await post("read", { slug: "My App" });
    expect((await errorOf(worded)).message).toBe(
      "Use lowercase letters, numbers and hyphens, starting and ending with a letter or number.",
    );
    expect(calls).toEqual([]);
    expect(audit).toEqual([]);
  });

  it("writes an audit record for each successful change", async () => {
    await post("apply", { spec, expectedHash: null });
    await post("remove", { slug: "my-app", expectedHash: hash });
    await post("reload");
    expect(audit).toEqual([
      {
        action: "nginx.apply",
        result: "ok",
        actorKind: "user",
        actorId: "alice",
        nodeId: "n1",
        target: "my-app",
        ip: "203.0.113.9",
        params: {
          domain: "example.com",
          targetKind: "proxy",
          detail: "Created site my-app for example.com.",
        },
      },
      expect.objectContaining({
        action: "nginx.remove",
        result: "ok",
        target: "my-app",
        params: { detail: "Removed site my-app." },
      }),
      expect.objectContaining({
        action: "nginx.reload",
        result: "ok",
        target: null,
        params: { detail: "Reloaded Nginx." },
      }),
    ]);
  });

  it("tells saving apart from creating and notes a disabled site", async () => {
    await post("apply", { spec, expectedHash: hash });
    await post("apply", { spec: { ...spec, enabled: false }, expectedHash: hash });
    await post("apply", { spec: { ...spec, enabled: false }, expectedHash: null });
    expect(details()).toEqual([
      "Saved site my-app for example.com.",
      "Saved site my-app for example.com. It is disabled, so Nginx does not serve it.",
      "Created site my-app for example.com. It is disabled, so Nginx does not serve it.",
    ]);
  });

  it("does not claim a reload when Nginx is not running", async () => {
    outcome = () => ({ ...applied, reloaded: false });
    await post("apply", { spec, expectedHash: hash });
    await post("apply", { spec: { ...spec, enabled: false }, expectedHash: hash });
    await post("reload");
    expect(details()).toEqual([
      "Saved site my-app for example.com. Nginx is not running, so this takes effect when it starts.",
      "Saved site my-app for example.com. It is disabled, so Nginx does not serve it.",
      "Nginx is not running, so it was not reloaded.",
    ]);
  });

  it("says when a site was taken out of use but the configuration still fails", async () => {
    outcome = () => ({ ...applied, reloaded: false, stillFailing: "nginx: [emerg] secret path" });
    await post("remove", { slug: "my-app", expectedHash: hash });
    expect(details()).toEqual([
      "Removed site my-app. The configuration still fails its test for another reason, so Nginx was not reloaded.",
    ]);
  });

  it("answers a rejected change with 200 and audits it as an error", async () => {
    outcome = () => rejected;
    for (const [operation, body] of requests.filter(([name]) => nginxWrites.includes(name))) {
      const response = await post(operation, body);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: rejected });
    }
    for (const entry of audit) {
      expect(entry).toMatchObject({ result: "error", errorCode: "E_PRECONDITION" });
    }
    expect(details()).toEqual([
      "Could not create site my-app for example.com. Nginx refused it and the previous configuration is back in place.",
      "Could not remove site my-app. Nginx refused it and the previous configuration is back in place.",
      "Could not reload Nginx. It refused the configuration; no files were changed.",
    ]);
  });

  it("never records certificate paths, targets or Nginx output", async () => {
    await post("apply", { spec, expectedHash: null });
    outcome = () => rejected;
    await post("apply", { spec, expectedHash: hash });
    const recorded = JSON.stringify(audit);
    for (const secret of ["private-place", "10.0.0.7", "SECRETOUTPUT"]) {
      expect(recorded).not.toContain(secret);
    }
  });

  it("passes agent errors through and audits the failure", async () => {
    outcome = () => new HubCallError("E_CONFLICT", "The site changed. Reload it and retry.");
    const response = await post("apply", { spec, expectedHash: hash });
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toEqual({
      code: "E_CONFLICT",
      message: "The site changed. Reload it and retry.",
    });
    outcome = () => new HubCallError("E_NODE_OFFLINE", "The node is offline.");
    expect((await post("remove", { slug: "my-app", expectedHash: hash })).status).toBe(503);
    expect((await post("reload")).status).toBe(503);
    expect(audit[0]).toMatchObject({
      action: "nginx.apply",
      result: "error",
      errorCode: "E_CONFLICT",
      target: "my-app",
    });
    expect(details()).toEqual([
      "Could not save site my-app for example.com.",
      "Could not remove site my-app.",
      "Could not reload Nginx.",
    ]);
  });

  it("explains a missing capability unless the agent gave a reason about Nginx", async () => {
    for (const generic of [
      "This node's agent does not support this yet. Update the agent and retry.",
      "The agent refused the request and did not say why.",
    ]) {
      outcome = () => new HubCallError("E_CAPABILITY_MISSING", generic);
      const response = await post("status");
      expect(response.status).toBe(409);
      expect((await errorOf(response)).message).toBe(
        "Nginx is not installed on this node, or its agent is too old to manage sites. Install Nginx or update the agent, then retry.",
      );
    }
    outcome = () =>
      new HubCallError("E_CAPABILITY_MISSING", "Nginx is not installed on this machine.");
    const response = await post("reload");
    expect((await errorOf(response)).message).toBe("Nginx is not installed on this machine.");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ result: "error", errorCode: "E_CAPABILITY_MISSING" });
  });

  it("hides unexpected failures behind a plain sentence", async () => {
    outcome = () => new Error("secret line /home/alice/.ssh");
    const response = await post("reload");
    expect(response.status).toBe(500);
    const error = await errorOf(response);
    expect(error).toEqual({ code: "E_INTERNAL", message: "The Nginx request failed. Open Logs." });
    expect(JSON.stringify(audit)).not.toContain("secret line");
  });
});
