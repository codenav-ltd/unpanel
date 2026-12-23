// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import type { Hono } from "hono";
import {
  nginxMethods,
  nginxOperations,
  type NginxChangeResult,
  type NginxOperation,
  type NginxSiteSpec,
} from "@unpanel/protocol";
import {
  registerNodeOperations,
  type ChangeOutcome,
  type NodeOperationOptions,
} from "./node-operations.ts";

type ApplyParams = { spec: NginxSiteSpec; expectedHash: string | null };

const PUT_BACK = "Nginx refused it and the previous configuration is back in place.";
const FAILING =
  "The configuration still fails its test for another reason, so Nginx was not reloaded.";
const WAITS = "Nginx is not running, so this takes effect when it starts.";

/** The sentence for a change to a site's file. `stopped`: saved while Nginx is not running. */
function siteSentence(
  outcome: ChangeOutcome,
  said: { done: string; stopped: string; failed: string },
): string {
  if (outcome.status === "failed") return said.failed;
  if (outcome.status === "rejected") return `${said.failed} ${PUT_BACK}`;
  const result = outcome.result as NginxChangeResult;
  if (result.status !== "applied") return said.failed;
  if (result.stillFailing !== undefined) return `${said.done} ${FAILING}`;
  return result.reloaded ? said.done : said.stopped;
}

function reloadSentence(outcome: ChangeOutcome): string {
  if (outcome.status === "failed") return "Could not reload Nginx.";
  if (outcome.status === "rejected")
    return "Could not reload Nginx. It refused the configuration; no files were changed.";
  const result = outcome.result as NginxChangeResult;
  return result.status === "applied" && !result.reloaded
    ? "Nginx is not running, so it was not reloaded."
    : "Reloaded Nginx.";
}

/** What Logs shows for a change. Certificate paths, targets and Nginx output stay out. */
function record(
  operation: NginxOperation,
  params: Record<string, unknown>,
  outcome: ChangeOutcome,
): { target: string | null; params: Record<string, unknown> } {
  switch (operation) {
    case "apply": {
      const { spec, expectedHash } = params as ApplyParams;
      const creating = expectedHash === null;
      const domain = spec.serverNames[0];
      const site = `site ${spec.slug} for ${domain}`;
      const saved = `${creating ? "Created" : "Saved"} ${site}.`;
      // A disabled site waits for more than Nginx starting.
      const disabled = `${saved} It is disabled, so Nginx does not serve it.`;
      return {
        target: spec.slug,
        params: {
          domain,
          targetKind: spec.target.kind,
          detail: siteSentence(outcome, {
            done: spec.enabled ? saved : disabled,
            stopped: spec.enabled ? `${saved} ${WAITS}` : disabled,
            failed: `Could not ${creating ? "create" : "save"} ${site}.`,
          }),
        },
      };
    }
    case "remove": {
      const slug = String(params["slug"]);
      const detail = siteSentence(outcome, {
        done: `Removed site ${slug}.`,
        stopped: `Removed site ${slug}. ${WAITS}`,
        failed: `Could not remove site ${slug}.`,
      });
      return { target: slug, params: { detail } };
    }
    default:
      return { target: null, params: { detail: reloadSentence(outcome) } };
  }
}

/**
 * `POST /api/v1/nodes/:id/nginx/<operation>` for every Nginx method, with the gates of
 * `registerNodeOperations`. See modules/nginx.md §0 and Q19.
 */
export function registerNginxApi(app: Hono, options: NodeOperationOptions): void {
  registerNodeOperations(app, options, {
    name: "nginx",
    operations: nginxOperations,
    methods: nginxMethods,
    messages: {
      forbidden: "Only owners and admins can manage Nginx sites.",
      stepUp: "Confirm your identity before changing Nginx.",
      failed: "The Nginx request failed. Open Logs.",
      // The hub's refusal (an old agent) and a wordless one are generic. A reason that
      // names Nginx came from an agent that looked, and says more.
      capabilityMissing: (reported) =>
        /nginx/i.test(reported)
          ? reported
          : "Nginx is not installed on this node, or its agent is too old to manage sites. Install Nginx or update the agent, then retry.",
    },
    // Only changes are asked, and every change answers with this shape.
    rejected: (result) => (result as NginxChangeResult).status === "rejected",
    record,
  });
}
