// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { describe, expect, it } from "vitest";
import {
  nginxMethods,
  nginxSiteSpec,
  nginxSlug,
  renderNginxSite,
  type NginxSiteSpec,
} from "./nginx.ts";

const proxy: NginxSiteSpec = {
  slug: "my-app",
  serverNames: ["app.example.com"],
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
};
const tls = {
  certificate: "/etc/letsencrypt/live/app.example.com/fullchain.pem",
  key: "/etc/letsencrypt/live/app.example.com/privkey.pem",
  redirectHttp: true,
  hsts: false,
};
const withTarget = (target: unknown) => nginxSiteSpec.safeParse({ ...proxy, target });

describe("renderNginxSite", () => {
  it("renders a WebSocket proxy over plain HTTP", () => {
    expect(renderNginxSite(proxy, "1.26.2")).toMatchInlineSnapshot(`
      "map $http_upgrade $unpanel_upgrade_ef484009 {
        default upgrade;
        "" "";
      }

      server {
        listen 80;
        listen [::]:80;
        server_name app.example.com;

        access_log /var/log/nginx/unpanel-my-app.access.log;
        error_log /var/log/nginx/unpanel-my-app.error.log;

        location ^~ /.well-known/acme-challenge/ {
          root /var/www/unpanel-acme;
          default_type text/plain;
        }

        client_max_body_size 50m;

        location / {
          proxy_pass http://127.0.0.1:3000;
          proxy_http_version 1.1;
          proxy_set_header Host $host;
          proxy_set_header X-Real-IP $remote_addr;
          proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
          proxy_set_header X-Forwarded-Proto $scheme;
          proxy_set_header X-Forwarded-Host $host;
          proxy_set_header Upgrade $http_upgrade;
          proxy_set_header Connection $unpanel_upgrade_ef484009;
          proxy_read_timeout 60s;
          proxy_send_timeout 60s;
        }
      }
      "
    `);
  });

  it("serves HTTPS and redirects HTTP, keeping certificate validation on port 80", () => {
    expect(renderNginxSite({ ...proxy, tls }, "1.26.2")).toMatchInlineSnapshot(`
      "map $http_upgrade $unpanel_upgrade_ef484009 {
        default upgrade;
        "" "";
      }

      server {
        listen 80;
        listen [::]:80;
        server_name app.example.com;

        access_log /var/log/nginx/unpanel-my-app.access.log;
        error_log /var/log/nginx/unpanel-my-app.error.log;

        location ^~ /.well-known/acme-challenge/ {
          root /var/www/unpanel-acme;
          default_type text/plain;
        }

        location / {
          return 301 https://$host$request_uri;
        }
      }

      server {
        listen 443 ssl;
        listen [::]:443 ssl;
        http2 on;
        server_name app.example.com;

        ssl_certificate /etc/letsencrypt/live/app.example.com/fullchain.pem;
        ssl_certificate_key /etc/letsencrypt/live/app.example.com/privkey.pem;
        ssl_protocols TLSv1.2 TLSv1.3;
        ssl_session_timeout 1d;
        ssl_session_cache shared:unpanel:10m;

        access_log /var/log/nginx/unpanel-my-app.access.log;
        error_log /var/log/nginx/unpanel-my-app.error.log;

        location ^~ /.well-known/acme-challenge/ {
          root /var/www/unpanel-acme;
          default_type text/plain;
        }

        client_max_body_size 50m;

        location / {
          proxy_pass http://127.0.0.1:3000;
          proxy_http_version 1.1;
          proxy_set_header Host $host;
          proxy_set_header X-Real-IP $remote_addr;
          proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
          proxy_set_header X-Forwarded-Proto $scheme;
          proxy_set_header X-Forwarded-Host $host;
          proxy_set_header Upgrade $http_upgrade;
          proxy_set_header Connection $unpanel_upgrade_ef484009;
          proxy_read_timeout 60s;
          proxy_send_timeout 60s;
        }
      }
      "
    `);
  });

  it("keeps the variable short enough for Nginx's default hash bucket, whatever the name", () => {
    // Nginx needs `len + 2` rounded up to 8, plus 16 bytes, to fit in 64. The `$` is not stored.
    const variables = ["a".repeat(48), `${"a".repeat(47)}b`, "a-b", "a"].map((slug) => {
      const text = renderNginxSite({ ...proxy, slug }, "1.24.0");
      return /map \$http_upgrade \$(\S+) \{/.exec(text)?.[1] ?? "";
    });
    expect(new Set(variables).size).toBe(4);
    for (const name of variables) expect(name).toMatch(/^[a-z0-9_]{1,46}$/);
  });

  it("uses the HTTP/2 syntax the installed version understands", () => {
    const old = renderNginxSite({ ...proxy, tls }, "1.22.1");
    expect(old).toContain("listen 443 ssl http2;");
    expect(old).not.toContain("http2 on;");
    for (const version of ["1.25.1", "1.26.0", "1.31.3", "2.0.0"])
      expect(renderNginxSite({ ...proxy, tls }, version)).toContain("http2 on;");
    expect(renderNginxSite({ ...proxy, tls }, "1.25.0")).not.toContain("http2 on;");
  });

  it("serves files, with or without a single-page fallback", () => {
    const files = (spa: boolean) =>
      renderNginxSite(
        { ...proxy, target: { kind: "static", root: "/var/www/app", spa } },
        "1.26.2",
      );
    expect(files(true)).toContain("try_files $uri $uri/ /index.html;");
    expect(files(false)).toContain("try_files $uri $uri/ =404;");
    expect(files(false)).toContain("deny all;");
  });

  it("redirects with or without the visitor's path", () => {
    const redirect = (preservePath: boolean) =>
      renderNginxSite(
        {
          ...proxy,
          target: { kind: "redirect", to: "https://example.com/", code: 308, preservePath },
        },
        "1.26.2",
      );
    expect(redirect(true)).toContain("return 308 https://example.com$request_uri;");
    expect(redirect(false)).toContain("return 308 https://example.com/;");
  });

  it("listens on IPv4 only when asked", () => {
    expect(renderNginxSite({ ...proxy, ipv6: false, tls }, "1.26.2")).not.toContain("[::]");
  });
});

describe("nginxSiteSpec", () => {
  it("accepts what the renderer is meant for", () => {
    expect(nginxSiteSpec.safeParse({ ...proxy, tls }).success).toBe(true);
    for (const upstream of ["https://app.internal", "http://[::1]:8080", "http://web_1"])
      expect(withTarget({ ...proxy.target, upstream }).success, upstream).toBe(
        upstream !== "http://web_1",
      );
  });

  // Each of these could end a directive, open a block or read a variable if it got through.
  const hostile = [";", "{", "}", "$host", "\n", " ", '"', "'", "\\", "#", "\r", "\t", "\u0000"];
  it.each(hostile)("refuses %j in every text field", (text) => {
    const bad = [
      { ...proxy, slug: `a${text}b` },
      { ...proxy, serverNames: [`a${text}.com`] },
      { ...proxy, tls: { ...tls, certificate: `/etc/a${text}b` } },
      { ...proxy, tls: { ...tls, key: `/etc/a${text}` } },
      { ...proxy, target: { ...proxy.target, upstream: `http://a${text}` } },
      { ...proxy, target: { kind: "static", root: `/var/www${text}`, spa: false } },
      {
        ...proxy,
        target: { kind: "redirect", to: `https://a.com/${text}`, code: 301, preservePath: false },
      },
    ];
    for (const spec of bad)
      expect(nginxSiteSpec.safeParse(spec).success, JSON.stringify(spec)).toBe(false);
  });

  it("refuses paths that climb, relative paths and repeated domains", () => {
    for (const root of ["/var/www/../../etc", "/var/./www", "var/www", "/", "/var//www", "/var/"])
      expect(withTarget({ kind: "static", root, spa: false }).success, root).toBe(false);
    expect(nginxSiteSpec.safeParse({ ...proxy, serverNames: ["a.com", "a.com"] }).success).toBe(
      false,
    );
  });

  it("keeps slugs from becoming paths or options", () => {
    for (const slug of ["-a", "a-", "../a", "a/b", "A", "a_b", "", "a.b", "x".repeat(49)])
      expect(nginxSlug.safeParse(slug).success, slug).toBe(false);
  });

  it("asks for the write permission only for changes", () => {
    const writes = Object.values(nginxMethods).filter((method) => method.risk === "write");
    expect(writes.map((method) => method.name)).toEqual([
      "nginx.apply",
      "nginx.remove",
      "nginx.reload",
    ]);
  });
});
