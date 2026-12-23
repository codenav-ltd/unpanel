// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { z } from "zod";
import { defineMethod } from "../methods.ts";

/** Nginx site methods. See modules/nginx.md §0 and ADR-0014. */

export const NGINX_LOG_LINES = 1000;
/** `certbot --webroot` and Unpanel's HTTP-01 validation can both answer from here on every managed site. */
export const NGINX_ACME_ROOT = "/var/www/unpanel-acme";

export const nginxOperations = [
  "status",
  "sites",
  "read",
  "certificates",
  "logs",
  "test",
  "apply",
  "remove",
  "reload",
] as const;
export type NginxOperation = (typeof nginxOperations)[number];

/** Names the site's file (`unpanel-<slug>.conf`) and logs. Fixed once the site exists. */
export const nginxSlug = z
  .string()
  .max(48)
  .regex(
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/,
    "Use lowercase letters, numbers and hyphens, starting and ending with a letter or number.",
  );

const serverName = z
  .string()
  .max(253)
  .regex(
    /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/,
    "Enter a domain such as example.com or *.example.com, in lowercase.",
  );

/** An absolute path made of characters that mean nothing to Nginx, with no `.` or `..` segment. */
const configPath = z
  .string()
  .max(1024)
  .regex(/^(?:\/[A-Za-z0-9_@+.-]+)+$/, "Enter an absolute path without spaces or symbols.")
  .refine(
    (path) => !path.split("/").some((part) => part === "." || part === ".."),
    "Enter the full path, without . or .. in it.",
  );

/** A URL whose text can go into a directive as it is: no quotes, spaces, braces, `;`, `$` or `\`. */
const configUrl = (pattern: RegExp, message: string) =>
  z.string().max(1024).regex(pattern, message);

const proxyTarget = z
  .object({
    kind: z.literal("proxy"),
    upstream: configUrl(
      /^https?:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9a-fA-F:]+\])(?::[0-9]{1,5})?$/,
      "Enter where the app listens, such as http://127.0.0.1:3000, without a path.",
    ),
    websocket: z.boolean(),
    /** Send the visitor's Host header; otherwise the upstream sees its own address. */
    preserveHost: z.boolean(),
    bodyLimitMb: z.number().int().min(1).max(10_240),
    readTimeoutSec: z.number().int().min(1).max(86_400),
  })
  .strict();

const staticTarget = z
  .object({
    kind: z.literal("static"),
    root: configPath,
    /** Answer unknown paths with `/index.html`, for single-page apps. */
    spa: z.boolean(),
  })
  .strict();

const redirectTarget = z
  .object({
    kind: z.literal("redirect"),
    to: configUrl(
      /^https?:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::[0-9]{1,5})?(?:\/[A-Za-z0-9_.~%/+@-]*)?$/,
      "Enter a full address such as https://example.com.",
    ),
    code: z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308)]),
    /** Append the visitor's path and query to `to`. */
    preservePath: z.boolean(),
  })
  .strict();

export const nginxSiteSpec = z
  .object({
    slug: nginxSlug,
    serverNames: z.array(serverName).min(1).max(20),
    /** A disabled site keeps its file, which Nginx does not load. */
    enabled: z.boolean(),
    ipv6: z.boolean(),
    /** Files that already exist on the node; `null` serves plain HTTP only. */
    tls: z
      .object({
        certificate: configPath,
        key: configPath,
        redirectHttp: z.boolean(),
        hsts: z.boolean(),
      })
      .strict()
      .nullable(),
    target: z.discriminatedUnion("kind", [proxyTarget, staticTarget, redirectTarget]),
  })
  .strict()
  .refine((spec) => new Set(spec.serverNames).size === spec.serverNames.length, {
    message: "Each domain can be listed once.",
    path: ["serverNames"],
  });
export type NginxSiteSpec = z.infer<typeof nginxSiteSpec>;
export type NginxTarget = NginxSiteSpec["target"];

/** SHA-256 of a whole site file, in hex. Changes carry the one the user saw. */
const fileHash = z.string().regex(/^[0-9a-f]{64}$/);

export const nginxTestResult = z.object({
  ok: z.boolean(),
  /** What `nginx -t` printed, trimmed to 16 KiB. */
  output: z.string(),
});
export type NginxTestResult = z.infer<typeof nginxTestResult>;

export const nginxStatus = z.discriminatedUnion("installed", [
  z.object({ installed: z.literal(false) }),
  z.object({
    installed: z.literal(true),
    version: z.string(),
    running: z.boolean(),
    confPath: z.string(),
    /** The folder managed site files go into. */
    siteDir: z.string(),
    /** Whether Nginx loads files from `siteDir`. Sites cannot be saved until it does. */
    loadsSites: z.boolean(),
    ipv6: z.boolean(),
    /** SELinux is enforcing, so a proxy may need `httpd_can_network_connect`. */
    selinux: z.boolean(),
    test: nginxTestResult,
  }),
]);
export type NginxStatus = z.infer<typeof nginxStatus>;

export const nginxManagedSite = z.object({
  slug: z.string(),
  file: z.string(),
  hash: fileHash,
  enabled: z.boolean(),
  /** The file was edited outside Unpanel since it was last saved here. */
  modified: z.boolean(),
  /** `null` when the file's description is missing or unreadable; the site can only be removed then. */
  spec: nginxSiteSpec.nullable(),
  /** Milliseconds since the epoch. */
  updatedAt: z.number(),
});
export type NginxManagedSite = z.infer<typeof nginxManagedSite>;

/** A `server` block someone else wrote. Shown, never changed. */
export const nginxOtherSite = z.object({
  serverNames: z.array(z.string()),
  listen: z.array(z.string()),
  file: z.string(),
  line: z.number().int().positive(),
});
export type NginxOtherSite = z.infer<typeof nginxOtherSite>;

export const nginxCertificate = z.object({
  certificate: z.string(),
  key: z.string(),
  names: z.array(z.string()),
  /** Milliseconds since the epoch. */
  expiresAt: z.number(),
});
export type NginxCertificate = z.infer<typeof nginxCertificate>;

/**
 * `rejected` means `nginx -t` refused the result and the previous files are back in place.
 * It is an answer rather than an error so that the output reaches the user whole.
 */
export const nginxChangeResult = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("applied"),
    /** The site's new hash; `null` after a removal. */
    hash: fileHash.nullable(),
    /** False when Nginx is not running (the files load when it starts) or `stillFailing` is set. */
    reloaded: z.boolean(),
    warnings: z.array(z.string()),
    /**
     * What `nginx -t` printed when it fails for another reason, with or without this change.
     * Only a removal or a site saved as disabled is kept then, and Nginx is not reloaded.
     */
    stillFailing: z.string().optional(),
  }),
  z.object({
    status: z.literal("rejected"),
    output: z.string(),
    /** The configuration already failed its test without this change. */
    alreadyBroken: z.boolean(),
  }),
]);
export type NginxChangeResult = z.infer<typeof nginxChangeResult>;

const none = z.object({}).strict();

const parameterSchemas = {
  status: none,
  sites: none,
  read: z.object({ slug: nginxSlug }).strict(),
  certificates: none,
  logs: z
    .object({
      slug: nginxSlug,
      kind: z.enum(["access", "error"]),
      lines: z.number().int().min(1).max(NGINX_LOG_LINES).default(200),
    })
    .strict(),
  test: none,
  /** `expectedHash: null` creates the site and fails when one with this slug exists. */
  apply: z.object({ spec: nginxSiteSpec, expectedHash: fileHash.nullable() }).strict(),
  remove: z.object({ slug: nginxSlug, expectedHash: fileHash }).strict(),
  reload: none,
} as const;

const results = {
  status: nginxStatus,
  sites: z.object({
    managed: z.array(nginxManagedSite),
    other: z.array(nginxOtherSite),
    /** False when the configuration fails its test, so `other` could not be read. */
    otherKnown: z.boolean(),
  }),
  read: z.object({ text: z.string().max(262_144) }),
  certificates: z.object({ certificates: z.array(nginxCertificate) }),
  /** Newest last. `missing`: Nginx has not written this log yet. */
  logs: z.object({ lines: z.array(z.string()), missing: z.boolean() }),
  test: nginxTestResult,
  apply: nginxChangeResult,
  remove: nginxChangeResult,
  reload: nginxChangeResult,
} as const;

export const nginxWrites: readonly NginxOperation[] = ["apply", "remove", "reload"];

function method<Operation extends NginxOperation>(operation: Operation) {
  const write = nginxWrites.includes(operation);
  return defineMethod<
    z.infer<(typeof parameterSchemas)[Operation]>,
    z.infer<(typeof results)[Operation]>
  >({
    name: `nginx.${operation}`,
    capability: "nginx",
    risk: write ? "write" : "read",
    permission: write ? "nginx:write" : "nginx:read",
    timeoutMs: write ? 110_000 : 30_000,
    params: parameterSchemas[operation] as never,
    result: results[operation] as never,
    since: "0.1.0",
  });
}

export const nginxMethods = {
  status: method("status"),
  sites: method("sites"),
  read: method("read"),
  certificates: method("certificates"),
  logs: method("logs"),
  test: method("test"),
  apply: method("apply"),
  remove: method("remove"),
  reload: method("reload"),
};
