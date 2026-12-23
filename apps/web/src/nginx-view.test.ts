// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { describe, expect, it } from "vitest";
import { en } from "./i18n/en.ts";
import {
  renderNginxSite,
  type NginxCertificate,
  type NginxManagedSite,
  type NginxSiteSpec,
} from "./nginx-protocol.ts";
import {
  certificateCovers,
  certificateProblems,
  checkForm,
  chosenCertificate,
  destination,
  emptyForm,
  fittingCertificate,
  formFromSpec,
  httpsMode,
  includeLine,
  parseDomains,
  siteUrl,
  sortSites,
  suggestSlug,
  type SiteForm,
} from "./nginx-view.ts";

const base = {
  slug: "example-com",
  serverNames: ["example.com", "www.example.com"],
  enabled: true,
  ipv6: false,
};
const tls = {
  certificate: "/etc/letsencrypt/live/example.com/fullchain.pem",
  key: "/etc/letsencrypt/live/example.com/privkey.pem",
  redirectHttp: false,
  hsts: true,
};
type Target = NginxSiteSpec["target"];
const targets: [Target, Target, Target] = [
  {
    kind: "proxy",
    upstream: "http://127.0.0.1:3000",
    websocket: false,
    preserveHost: false,
    bodyLimitMb: 200,
    readTimeoutSec: 900,
  },
  { kind: "static", root: "/var/www/example", spa: true },
  { kind: "redirect", to: "https://example.org/new", code: 308, preservePath: false },
];
const certificate: NginxCertificate = {
  certificate: tls.certificate,
  key: tls.key,
  names: ["example.com", "*.example.com"],
  expiresAt: 2_000,
};

const form = (changes: Partial<SiteForm> = {}): SiteForm => ({
  ...emptyForm(true),
  domains: "app.example.com",
  slug: "app",
  upstream: "http://127.0.0.1:3000",
  ...changes,
});

describe("site form", () => {
  it.each(targets)("keeps a $kind site through the form and back", (target) => {
    for (const spec of [
      { ...base, tls, target },
      { ...base, enabled: false, ipv6: true, tls: null, target },
    ]) {
      expect(checkForm(formFromSpec(spec))).toEqual({ spec, errors: {} });
    }
  });

  it("turns typed text into a description with good defaults", () => {
    expect(
      checkForm(
        form({
          domains: " App.Example.com, www.app.example.com.\n",
          upstream: " http://127.0.0.1:3000/ ",
        }),
      ).spec,
    ).toEqual({
      slug: "app",
      serverNames: ["app.example.com", "www.app.example.com"],
      enabled: true,
      ipv6: true,
      tls: null,
      target: {
        kind: "proxy",
        upstream: "http://127.0.0.1:3000",
        websocket: true,
        preserveHost: true,
        bodyLimitMb: 50,
        readTimeoutSec: 60,
      },
    });
    expect(checkForm(form({ kind: "static", root: "/var/www/app/" })).spec?.target).toEqual({
      kind: "static",
      root: "/var/www/app",
      spa: false,
    });
  });

  it("splits domains on spaces, commas and lines", () => {
    expect(parseDomains("a.com,B.com\n c.com.  ")).toEqual(["a.com", "b.com", "c.com"]);
    expect(parseDomains(" , ")).toEqual([]);
  });
});

describe("field errors", () => {
  it("puts each problem on its own field in words", () => {
    const { spec, errors } = checkForm(
      form({
        domains: "",
        slug: "",
        upstream: "127.0.0.1:3000",
        bodyLimitMb: "1.5",
        readTimeoutSec: "",
      }),
    );
    expect(spec).toBeNull();
    expect(errors).toEqual({
      domains: en.nginx.errors.domainsEmpty,
      slug: en.nginx.errors.slugEmpty,
      upstream: "Enter where the app listens, such as http://127.0.0.1:3000, without a path.",
      bodyLimitMb: en.nginx.errors.bodyLimit,
      readTimeoutSec: en.nginx.errors.readTimeout,
    });
  });

  it("names the domain that is wrong, and reports a repeated one", () => {
    expect(checkForm(form({ domains: "ok.com bad_name" })).errors.domains).toBe(
      "bad_name: Enter a domain such as example.com or *.example.com, in lowercase.",
    );
    expect(checkForm(form({ domains: "a.com A.com" })).errors.domains).toBe(
      "Each domain can be listed once.",
    );
    const many = Array.from({ length: 21 }, (_, n) => `d${n}.com`).join(" ");
    expect(checkForm(form({ domains: many })).errors.domains).toBe(en.nginx.errors.domainsMany);
    const long = `${"a".repeat(60)}.`.repeat(5) + "com";
    expect(checkForm(form({ domains: long })).errors.domains).toContain("is too long");
  });

  it.each([
    [{ slug: "My Site" }, "slug", "Use lowercase letters"],
    [{ slug: "a".repeat(49) }, "slug", en.nginx.errors.slugLong],
    [{ kind: "static" as const, root: "www" }, "root", "Enter an absolute path"],
    [{ kind: "static" as const, root: "/var/../etc" }, "root", "without . or .."],
    [{ kind: "redirect" as const, redirectTo: "example.com" }, "redirectTo", "Enter a full"],
    [{ bodyLimitMb: "0" }, "bodyLimitMb", en.nginx.errors.bodyLimit],
    [{ readTimeoutSec: "90000" }, "readTimeoutSec", en.nginx.errors.readTimeout],
  ])("explains %o", (changes, field, text) => {
    expect(checkForm(form(changes)).errors[field as "slug"]).toContain(text);
  });

  it("asks for a certificate to be chosen, or for paths that are paths", () => {
    expect(checkForm(form({ https: true, typedPaths: false })).errors).toEqual({
      certificate: en.nginx.errors.chooseCertificate,
      key: en.nginx.errors.chooseCertificate,
    });
    expect(checkForm(form({ https: true, typedPaths: true })).errors.certificate).toContain(
      "absolute path",
    );
  });

  it("ignores fields of the templates and options that are off", () => {
    expect(
      checkForm(form({ kind: "static", root: "/srv", upstream: "nonsense", certificate: "x" }))
        .errors,
    ).toEqual({});
  });
});

describe("suggestSlug", () => {
  it("makes a file name from the first domain", () => {
    expect(suggestSlug("app.example.com", [])).toBe("app-example-com");
    expect(suggestSlug("*.example.com", [])).toBe("example-com");
    expect(suggestSlug("", [])).toBe("");
    expect(suggestSlug("*", [])).toBe("");
  });

  it("stays within 48 characters without ending in a hyphen", () => {
    const slug = suggestSlug(`${"a".repeat(47)}.example.com`, []);
    expect(slug).toBe("a".repeat(47));
  });

  it("avoids names other sites have", () => {
    expect(suggestSlug("a.com", ["a-com", "a-com-2"])).toBe("a-com-3");
    const long = "b".repeat(48);
    expect(suggestSlug(long, [long])).toBe(`${"b".repeat(46)}-2`);
  });
});

describe("certificates", () => {
  it.each([
    [["example.com"], "example.com", true],
    [["example.com"], "www.example.com", false],
    [["*.example.com"], "www.example.com", true],
    [["*.example.com"], "example.com", false],
    [["*.example.com"], "a.b.example.com", false],
    [["*.example.com"], "*.example.com", true],
    [["www.example.com"], "*.example.com", false],
    [["*.com"], "localhost", false],
    [["Example.COM"], "example.com", true],
  ])("%j covering %s is %s", (names, domain, expected) => {
    expect(certificateCovers(names, domain)).toBe(expected);
  });

  it("reports what a certificate misses and whether it has expired", () => {
    expect(certificateProblems(certificate, ["example.com", "other.org"], 1_000)).toEqual({
      expired: false,
      uncovered: ["other.org"],
    });
    expect(certificateProblems(certificate, ["example.com"], 2_000).expired).toBe(true);
    expect(fittingCertificate([certificate], ["a.example.com"], 1_000)).toBe(certificate);
    expect(fittingCertificate([certificate], ["a.example.com"], 3_000)).toBeNull();
    expect(fittingCertificate([certificate], [], 1_000)).toBeNull();
  });

  it("shows a saved site's certificate as chosen when it was found, else as paths", () => {
    const saved = formFromSpec({ ...base, tls, target: targets[1] });
    expect(httpsMode(saved, [certificate])).toBe("found");
    expect(chosenCertificate(saved, [certificate])).toBe(certificate);
    expect(httpsMode(saved, [])).toBe("paths");
    expect(httpsMode({ ...saved, typedPaths: true }, [certificate])).toBe("paths");
    expect(httpsMode(form(), [certificate])).toBe("off");
  });
});

describe("summaries", () => {
  const site = (slug: string, spec: NginxSiteSpec | null): NginxManagedSite => ({
    slug,
    spec,
    file: `/etc/nginx/conf.d/unpanel-${slug}.conf`,
    hash: "0".repeat(64),
    enabled: true,
    modified: false,
    updatedAt: 0,
  });

  it("orders sites by their first domain, or by name without a description", () => {
    const sites = [
      site("z", { ...base, serverNames: ["b.com"], tls: null, target: targets[0] }),
      site("c-unreadable", null),
      site("y", { ...base, serverNames: ["a.com"], tls: null, target: targets[0] }),
    ];
    expect(sortSites(sites).map((item) => item.slug)).toEqual(["y", "z", "c-unreadable"]);
  });

  it("says where each template sends a visitor", () => {
    expect(targets.map((target) => destination(target))).toEqual([
      { label: "Proxy", value: "http://127.0.0.1:3000" },
      { label: "Folder", value: "/var/www/example" },
      { label: "Redirect 308", value: "https://example.org/new" },
    ]);
  });

  it("opens the first domain that is an address", () => {
    const spec = { ...base, tls: null, target: targets[0] };
    expect(siteUrl(spec)).toBe("http://example.com/");
    expect(siteUrl({ ...spec, tls, serverNames: ["*.a.com", "a.com"] })).toBe("https://a.com/");
    expect(siteUrl({ ...spec, serverNames: ["*.a.com"] })).toBeNull();
  });

  it("writes the include line for the node's site folder", () => {
    expect(includeLine("/etc/nginx/conf.d")).toBe("include /etc/nginx/conf.d/*.conf;");
  });

  it("previews the same text the node writes", () => {
    const { spec } = checkForm(form());
    expect(spec && renderNginxSite(spec, "1.26.0")).toContain("proxy_pass http://127.0.0.1:3000;");
  });
});
