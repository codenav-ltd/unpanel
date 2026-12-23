// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { en } from "./i18n/en.ts";
import {
  nginxSiteSpec,
  type NginxCertificate,
  type NginxManagedSite,
  type NginxSiteSpec,
  type NginxTarget,
} from "./nginx-protocol.ts";

const t = en.nginx;
const SLUG_MAX = 48;

export type TemplateKind = NginxTarget["kind"];
export const templateKinds: readonly TemplateKind[] = ["proxy", "static", "redirect"];
export const redirectCodes = [301, 302, 307, 308] as const;

/** The site form as typed. Numbers stay text so that a wrong value can be shown and explained. */
export interface SiteForm {
  kind: TemplateKind;
  domains: string;
  slug: string;
  /** The person typed the name, so domains no longer suggest one. */
  slugEdited: boolean;
  enabled: boolean;
  ipv6: boolean;
  https: boolean;
  /** `null` until chosen: a known certificate shows as chosen, other paths as typed. */
  typedPaths: boolean | null;
  certificate: string;
  key: string;
  redirectHttp: boolean;
  hsts: boolean;
  upstream: string;
  websocket: boolean;
  preserveHost: boolean;
  bodyLimitMb: string;
  readTimeoutSec: string;
  root: string;
  spa: boolean;
  redirectTo: string;
  code: (typeof redirectCodes)[number];
  preservePath: boolean;
}

export function emptyForm(ipv6: boolean): SiteForm {
  return {
    kind: "proxy",
    domains: "",
    slug: "",
    slugEdited: false,
    enabled: true,
    ipv6,
    https: false,
    typedPaths: false,
    certificate: "",
    key: "",
    redirectHttp: true,
    hsts: false,
    upstream: "",
    websocket: true,
    preserveHost: true,
    bodyLimitMb: "50",
    readTimeoutSec: "60",
    root: "",
    spa: false,
    redirectTo: "",
    code: 301,
    preservePath: true,
  };
}

export function formFromSpec(spec: NginxSiteSpec): SiteForm {
  const form: SiteForm = {
    ...emptyForm(spec.ipv6),
    kind: spec.target.kind,
    domains: spec.serverNames.join("\n"),
    slug: spec.slug,
    slugEdited: true,
    enabled: spec.enabled,
  };
  if (spec.tls) Object.assign(form, { https: true, typedPaths: null, ...spec.tls });
  const target = spec.target;
  switch (target.kind) {
    case "proxy":
      Object.assign(form, {
        upstream: target.upstream,
        websocket: target.websocket,
        preserveHost: target.preserveHost,
        bodyLimitMb: String(target.bodyLimitMb),
        readTimeoutSec: String(target.readTimeoutSec),
      });
      break;
    case "static":
      Object.assign(form, { root: target.root, spa: target.spa });
      break;
    case "redirect":
      Object.assign(form, {
        redirectTo: target.to,
        code: target.code,
        preservePath: target.preservePath,
      });
  }
  return form;
}

/** Domains are case-insensitive and often pasted with commas or a trailing dot. */
export function parseDomains(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((name) => name.toLowerCase().replace(/\.$/, ""))
    .filter(Boolean);
}

/** A name from the first domain that no other managed site has. */
export function suggestSlug(domain: string, taken: readonly string[]): string {
  const trim = (value: string) => value.replace(/^-+|-+$/g, "");
  const base = trim(trim(domain.toLowerCase().replace(/[^a-z0-9]+/g, "-")).slice(0, SLUG_MAX));
  if (!base || !taken.includes(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const name = `${trim(base.slice(0, SLUG_MAX - suffix.length))}${suffix}`;
    if (!taken.includes(name)) return name;
  }
}

/* ---- Validation ------------------------------------------------------------------------- */

export const formFields = [
  "domains",
  "slug",
  "upstream",
  "root",
  "redirectTo",
  "certificate",
  "key",
  "bodyLimitMb",
  "readTimeoutSec",
] as const;
export type FormField = (typeof formFields)[number];
export type FieldErrors = Partial<Record<FormField, string>>;

/** Fields folded under "More options"; an error there has to open it. */
export const foldedFields: readonly FormField[] = ["bodyLimitMb", "readTimeoutSec"];

/** A trailing slash is the usual way an address is pasted and changes nothing here. */
const withoutSlash = (value: string): string => value.trim().replace(/(?<=[^/])\/+$/, "");
const wholeNumber = (value: string): number => (value.trim() ? Number(value) : Number.NaN);

function candidate(form: SiteForm): unknown {
  const target =
    form.kind === "proxy"
      ? {
          kind: form.kind,
          upstream: withoutSlash(form.upstream),
          websocket: form.websocket,
          preserveHost: form.preserveHost,
          bodyLimitMb: wholeNumber(form.bodyLimitMb),
          readTimeoutSec: wholeNumber(form.readTimeoutSec),
        }
      : form.kind === "static"
        ? { kind: form.kind, root: withoutSlash(form.root), spa: form.spa }
        : {
            kind: form.kind,
            to: form.redirectTo.trim(),
            code: form.code,
            preservePath: form.preservePath,
          };
  return {
    slug: form.slug.trim(),
    serverNames: parseDomains(form.domains),
    enabled: form.enabled,
    ipv6: form.ipv6,
    tls: form.https
      ? {
          certificate: form.certificate.trim(),
          key: form.key.trim(),
          redirectHttp: form.redirectHttp,
          hsts: form.hsts,
        }
      : null,
    target,
  };
}

interface Issue {
  path: PropertyKey[];
  code?: string;
  message: string;
}

function fieldOf(path: PropertyKey[]): FormField | null {
  const [head, leaf] = path;
  if (head === "serverNames") return "domains";
  if (head === "slug") return "slug";
  if (leaf === "to") return "redirectTo";
  return formFields.find((field) => field === leaf) ?? null;
}

/** The schema's own sentence where it wrote one; zod's defaults are replaced. */
function sentenceFor(field: FormField, issue: Issue, form: SiteForm): string {
  if (field === "bodyLimitMb" || field === "readTimeoutSec") {
    return field === "bodyLimitMb" ? t.errors.bodyLimit : t.errors.readTimeout;
  }
  if (field === "domains") {
    const index = issue.path[1];
    if (typeof index !== "number") {
      if (issue.code === "too_small") return t.errors.domainsEmpty;
      return issue.code === "too_big" ? t.errors.domainsMany : issue.message;
    }
    const domain = parseDomains(form.domains)[index] ?? "";
    return issue.code === "too_big"
      ? t.errors.domainLong.replace("{domain}", domain)
      : `${domain}: ${issue.message}`;
  }
  if (field === "slug") {
    if (!form.slug.trim()) return t.errors.slugEmpty;
    return issue.code === "too_big" ? t.errors.slugLong : issue.message;
  }
  if ((field === "certificate" || field === "key") && form.typedPaths === false)
    return t.errors.chooseCertificate;
  return issue.code === "too_big" ? t.errors.tooLong : issue.message;
}

export function checkForm(form: SiteForm): { spec: NginxSiteSpec | null; errors: FieldErrors } {
  const parsed = nginxSiteSpec.safeParse(candidate(form));
  if (parsed.success) return { spec: parsed.data, errors: {} };
  const errors: FieldErrors = {};
  for (const issue of parsed.error.issues) {
    const field = fieldOf(issue.path);
    if (field) errors[field] ??= sentenceFor(field, issue, form);
  }
  return { spec: null, errors };
}

/* ---- Certificates ------------------------------------------------------------------------ */

/** A wildcard covers exactly one label: not the bare domain, and not two levels down. */
export function certificateCovers(names: readonly string[], domain: string): boolean {
  const wanted = domain.toLowerCase();
  const parent = wanted.slice(wanted.indexOf(".") + 1);
  return names.some((raw) => {
    const name = raw.toLowerCase();
    if (name === wanted) return true;
    return !wanted.startsWith("*.") && wanted.includes(".") && name === `*.${parent}`;
  });
}

export function certificateProblems(
  certificate: NginxCertificate,
  domains: readonly string[],
  now: number,
): { expired: boolean; uncovered: string[] } {
  return {
    expired: certificate.expiresAt <= now,
    uncovered: domains.filter((domain) => !certificateCovers(certificate.names, domain)),
  };
}

export function chosenCertificate(
  form: SiteForm,
  certificates: readonly NginxCertificate[],
): NginxCertificate | null {
  return (
    certificates.find(
      (item) => item.certificate === form.certificate.trim() && item.key === form.key.trim(),
    ) ?? null
  );
}

export type HttpsMode = "off" | "found" | "paths";

export function httpsMode(form: SiteForm, certificates: readonly NginxCertificate[]): HttpsMode {
  if (!form.https) return "off";
  const typed = form.typedPaths ?? !chosenCertificate(form, certificates);
  return typed ? "paths" : "found";
}

/** The certificate to preselect: one that is valid and covers every domain. */
export function fittingCertificate(
  certificates: readonly NginxCertificate[],
  domains: readonly string[],
  now: number,
): NginxCertificate | null {
  if (!domains.length) return null;
  return (
    certificates.find((item) => {
      const { expired, uncovered } = certificateProblems(item, domains, now);
      return !expired && !uncovered.length;
    }) ?? null
  );
}

/* ---- Lists ------------------------------------------------------------------------------- */

export const siteName = (site: NginxManagedSite): string => site.spec?.serverNames[0] ?? site.slug;

export function sortSites(sites: readonly NginxManagedSite[]): NginxManagedSite[] {
  return [...sites].sort((a, b) => siteName(a).localeCompare(siteName(b)));
}

export function destination(target: NginxTarget): { label: string; value: string } {
  switch (target.kind) {
    case "proxy":
      return { label: t.kinds.proxy, value: target.upstream };
    case "static":
      return { label: t.kinds.static, value: target.root };
    case "redirect":
      return { label: `${t.kinds.redirect} ${target.code}`, value: target.to };
  }
}

/** A wildcard is not an address, so a site that has only wildcards cannot be opened. */
export function siteUrl(spec: NginxSiteSpec): string | null {
  const domain = spec.serverNames.find((name) => !name.startsWith("*."));
  return domain ? `${spec.tls ? "https" : "http"}://${domain}/` : null;
}

export const includeLine = (siteDir: string): string => `include ${siteDir}/*.conf;`;
export const siteFile = (slug: string): string => `unpanel-${slug}.conf`;
export const backupFolder = (slug: string): string =>
  `/var/lib/unpanel-agent/backups/nginx/${slug}/`;
export const formatDay = (ms: number): string =>
  new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
