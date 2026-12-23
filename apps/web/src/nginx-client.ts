// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { readProblem, replyNotReceived } from "./http-error.ts";
import {
  nginxWrites,
  type NginxCertificate,
  type NginxChangeResult,
  type NginxManagedSite,
  type NginxOperation,
  type NginxOtherSite,
  type NginxSiteSpec,
  type NginxStatus,
  type NginxTestResult,
} from "./nginx-protocol.ts";

export interface NginxSites {
  managed: NginxManagedSite[];
  other: NginxOtherSite[];
  otherKnown: boolean;
}

export type NginxLogKind = "access" | "error";

export class NginxRequestError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/** How the page should present a failure: a whole-page state, or a message beside the action. */
export type NginxProblem =
  "unavailable" | "forbidden" | "offline" | "conflict" | "not-found" | "busy" | "network" | "other";

export function nginxProblem(error: unknown): NginxProblem {
  if (!(error instanceof NginxRequestError)) return "other";
  switch (error.code) {
    // An agent from before Nginx sites. A node without Nginx says so in `status` instead.
    case "E_CAPABILITY_MISSING":
    case "E_UNSUPPORTED":
      return "unavailable";
    case "E_FORBIDDEN":
      return "forbidden";
    case "E_NODE_OFFLINE":
      return "offline";
    // The file changed since it was read, or a new site's name is taken.
    case "E_CONFLICT":
      return "conflict";
    case "E_NOT_FOUND":
      return "not-found";
    case "E_BUSY":
      return "busy";
    case "E_NETWORK":
      return "network";
    default:
      return "other";
  }
}

/** Above the panel's own limits, so that its explanation arrives first. */
const WRITE_TIMEOUT_MS = 120_000;
const READ_TIMEOUT_MS = 40_000;

export interface CallOptions {
  signal?: AbortSignal;
}

/** Requests to `/api/v1/nodes/:id/nginx/*` for one node. */
export function nginxClient(node: string) {
  const base = `/api/v1/nodes/${encodeURIComponent(node)}/nginx`;

  async function call<T>(
    operation: NginxOperation,
    body: Record<string, unknown>,
    options: CallOptions = {},
  ): Promise<T> {
    const write = nginxWrites.includes(operation);
    const timeout = AbortSignal.timeout(write ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${base}/${operation}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      });
    } catch (failure) {
      if (options.signal?.aborted) throw failure;
      throw new NginxRequestError(
        write
          ? replyNotReceived("change Nginx", "Refresh the page before trying again.")
          : "Could not reach the panel. Check your connection and retry.",
        "E_NETWORK",
      );
    }
    if (!response.ok) {
      const code = await response
        .clone()
        .json()
        .then((reply: { error?: { code?: string } }) => reply.error?.code ?? "E_EXTERNAL")
        .catch(() => "E_EXTERNAL");
      throw new NginxRequestError(
        await readProblem(response, write ? "change Nginx" : "read Nginx"),
        code,
      );
    }
    return ((await response.json()) as { data: T }).data;
  }

  return {
    status: (options?: CallOptions) => call<NginxStatus>("status", {}, options),
    sites: (options?: CallOptions) => call<NginxSites>("sites", {}, options),
    read: (slug: string, options?: CallOptions) =>
      call<{ text: string }>("read", { slug }, options),
    certificates: (options?: CallOptions) =>
      call<{ certificates: NginxCertificate[] }>("certificates", {}, options),
    logs: (slug: string, kind: NginxLogKind, lines: number, options?: CallOptions) =>
      call<{ lines: string[]; missing: boolean }>("logs", { slug, kind, lines }, options),
    test: () => call<NginxTestResult>("test", {}),
    /** `expectedHash: null` creates the site. A `rejected` answer is returned, not thrown. */
    apply: (spec: NginxSiteSpec, expectedHash: string | null) =>
      call<NginxChangeResult>("apply", { spec, expectedHash }),
    remove: (slug: string, expectedHash: string) =>
      call<NginxChangeResult>("remove", { slug, expectedHash }),
    reload: () => call<NginxChangeResult>("reload", {}),
  };
}

export type NginxClient = ReturnType<typeof nginxClient>;
