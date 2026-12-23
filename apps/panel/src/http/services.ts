// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import type { Hono } from "hono";
import {
  SERVICE_AGENT_UNIT,
  serviceGuard,
  serviceMethods,
  serviceOperations,
  type ServiceOperation,
} from "@unpanel/protocol";
import { registerNodeOperations, type NodeOperationOptions } from "./node-operations.ts";

const verbs = {
  start: ["Started", "start"],
  stop: ["Stopped", "stop"],
  restart: ["Restarted", "restart"],
  reload: ["Reloaded", "reload"],
  "try-restart": ["Restarted (it was running)", "restart (if running)"],
} as const;

/** The sentence Logs shows for a change. Journal text is never part of it. */
function describe(
  operation: ServiceOperation,
  params: Record<string, unknown>,
  failed: boolean,
): string {
  const unit = String(params["unit"] ?? "");
  const now = params["now"] === true;
  switch (operation) {
    case "action": {
      const [done, infinitive] = verbs[params["action"] as keyof typeof verbs];
      return failed ? `Could not ${infinitive} ${unit}.` : `${done} ${unit}.`;
    }
    case "enable":
      return failed
        ? `Could not enable ${unit}${now ? " and start it" : ""}.`
        : `Enabled ${unit}${now ? " and started it" : ""}.`;
    case "disable":
      return failed
        ? `Could not disable ${unit}${now ? " and stop it" : ""}.`
        : `Disabled ${unit}${now ? " and stopped it" : ""}.`;
    default:
      return failed
        ? "Could not reload the systemd configuration."
        : "Reloaded the systemd configuration.";
  }
}

/**
 * `POST /api/v1/nodes/:id/service/<operation>` for every service method, with the gates of
 * `registerNodeOperations`. See modules/services.md and Q18.
 */
export function registerServicesApi(app: Hono, options: NodeOperationOptions): void {
  registerNodeOperations(app, options, {
    name: "service",
    operations: serviceOperations,
    methods: serviceMethods,
    messages: {
      forbidden: "Only owners and admins can manage services.",
      stepUp: "Confirm your identity before changing a service.",
      failed: "The service request failed. Open Logs.",
      // The hub's wording is generic; here the cause is known.
      capabilityMissing: () =>
        "This node has no systemd, or its agent is too old to manage services. Update the agent and retry.",
    },
    // The agent enforces the same rule; refusing here saves a round trip and keeps the
    // node's own unit out of reach even if an agent were to miss it.
    refusal: (operation, params) =>
      (operation === "action" || operation === "enable" || operation === "disable") &&
      serviceGuard(
        String(params["unit"]),
        (operation === "action" ? params["action"] : operation) as Parameters<
          typeof serviceGuard
        >[1],
      ) === "refused"
        ? `${SERVICE_AGENT_UNIT} is the Unpanel agent itself and cannot be changed here. Nothing could bring the node back if it stopped.`
        : null,
    record: (operation, params, outcome) => ({
      target: typeof params["unit"] === "string" ? params["unit"] : null,
      params: {
        ...(operation === "action" ? { action: params["action"] } : {}),
        ...(operation === "enable" || operation === "disable" ? { now: params["now"] } : {}),
        detail: describe(operation, params, outcome.status !== "done"),
      },
    }),
  });
}
