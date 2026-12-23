// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import type { Context, Hono } from "hono";
import type { MethodDef } from "@unpanel/protocol";
import { managesPanel, seesNode, type UserAccess } from "@unpanel/shared";
import type { AuditInput } from "../audit/log.ts";
import { HubCallError } from "../hub.ts";

type Status = 400 | 401 | 403 | 404 | 409 | 412 | 500 | 501 | 502 | 503 | 504;

interface Failure {
  code: string;
  message: string;
  status: Status;
}

export interface NodeOperationOptions {
  user: (c: Context) => { id: string; username: string } | null;
  access: (userId: string) => UserAccess;
  /** Whether this request's session confirmed its identity recently (step-up). */
  elevated: (c: Context, userId: string) => boolean;
  audit: { record: (input: AuditInput) => void };
  ip: (c: Context) => string;
  call: <Params, Result>(
    nodeId: string,
    method: MethodDef<Params, Result>,
    params: Params,
  ) => Promise<Result>;
}

/** How a change ended. `rejected`: the agent answered normally but did not make it. */
export type ChangeOutcome =
  { status: "done"; result: unknown } | { status: "rejected" } | { status: "failed" };

/** What differs between one group of node methods and another. */
export interface NodeModule<Operation extends string> {
  /** The path segment and the audit action prefix. */
  name: string;
  operations: readonly Operation[];
  methods: Record<Operation, MethodDef<Record<string, unknown>, unknown>>;
  messages: {
    forbidden: string;
    stepUp: string;
    /** For a failure with no cause worth showing. */
    failed: string;
    /** For `E_CAPABILITY_MISSING`, given what the hub or the agent said. */
    capabilityMissing: (reported: string) => string;
  };
  /** Why the panel itself turns a change down, or `null` to let it through. */
  refusal?: (operation: Operation, params: Record<string, unknown>) => string | null;
  /** Whether a change's result says it was not made. */
  rejected?: (result: unknown) => boolean;
  /** What the audit record says about a change. */
  record: (
    operation: Operation,
    params: Record<string, unknown>,
    outcome: ChangeOutcome,
  ) => { target: string | null; params: Record<string, unknown> };
}

const reply = (c: Context, { code, message, status }: Failure): Response =>
  c.json({ error: { code, message } }, status);

/** An empty body means no parameters; anything else must be a JSON object. */
async function readBody(c: Context): Promise<unknown> {
  const text = await c.req.text().catch(() => null);
  if (text === null) return null;
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * `POST /api/v1/nodes/:id/<module>/<operation>` for each operation of a module. Owners and
 * admins only; reads need no confirmation, changes need a recent identity confirmation and
 * are audited.
 */
export function registerNodeOperations<Operation extends string>(
  app: Hono,
  options: NodeOperationOptions,
  module: NodeModule<Operation>,
): void {
  const fromHub = (error: unknown): Failure => {
    if (!(error instanceof HubCallError))
      return { code: "E_INTERNAL", message: module.messages.failed, status: 500 };
    const message =
      error.code === "E_CAPABILITY_MISSING"
        ? module.messages.capabilityMissing(error.message)
        : error.message;
    return { code: error.code, message, status: error.status as Status };
  };

  for (const operation of module.operations) {
    const method = module.methods[operation];
    const write = method.risk !== "read";
    app.post(`/api/v1/nodes/:id/${module.name}/${operation}`, async (c) => {
      const nodeId = c.req.param("id") ?? "";
      const user = options.user(c);
      if (!user)
        return reply(c, {
          code: "E_UNAUTHENTICATED",
          message: "Sign in to continue.",
          status: 401,
        });
      const access = options.access(user.id);
      if (!managesPanel(access) || !seesNode(access, nodeId))
        return reply(c, {
          code: "E_FORBIDDEN",
          message: module.messages.forbidden,
          status: 403,
        });

      const parsed = method.params.safeParse(await readBody(c));
      if (!parsed.success)
        return reply(c, {
          code: "E_INVALID_PARAMS",
          message: parsed.error.issues[0]?.message ?? "Check the request and try again.",
          status: 400,
        });
      const params = parsed.data;

      if (write && !options.elevated(c, user.id))
        return reply(c, { code: "E_SUDO_REQUIRED", message: module.messages.stepUp, status: 403 });

      const record = (
        result: AuditInput["result"],
        outcome: ChangeOutcome,
        errorCode?: string,
      ): void => {
        const described = module.record(operation, params, outcome);
        options.audit.record({
          action: `${module.name}.${operation}`,
          result,
          actorKind: "user",
          actorId: user.username,
          nodeId,
          target: described.target,
          ip: options.ip(c),
          params: described.params,
          ...(errorCode ? { errorCode } : {}),
        });
      };

      const refusal = module.refusal?.(operation, params);
      if (refusal) {
        record("denied", { status: "failed" }, "E_POLICY_DENIED");
        return reply(c, { code: "E_POLICY_DENIED", message: refusal, status: 403 });
      }

      try {
        const data = await options.call(nodeId, method, params);
        if (write) {
          if (module.rejected?.(data)) record("error", { status: "rejected" }, "E_PRECONDITION");
          else record("ok", { status: "done", result: data });
        }
        return c.json({ data });
      } catch (error) {
        const failure = fromHub(error);
        if (write) record("error", { status: "failed" }, failure.code);
        return reply(c, failure);
      }
    });
  }
}
