// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { NGINX_ACME_ROOT, type NginxSiteSpec, type NginxTarget } from "./methods/nginx.ts";

// Turns a validated site description into Nginx configuration. The agent writes this text and
// the browser previews it, so it is pure and imports nothing from Node. Every value comes from
// `nginxSiteSpec`, whose patterns leave no character that could end a directive or a block.

/** `http2 on;` replaced `listen … http2` in 1.25.1, and the old form warns since. */
function hasHttp2Directive(version: string): boolean {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map((part) => Number.parseInt(part));
  if (major !== 1) return major > 1;
  return minor > 25 || (minor === 25 && patch >= 1);
}

const indent = (lines: string[]): string[] => lines.map((line) => (line ? `  ${line}` : line));
const block = (head: string, body: string[]): string[] => [`${head} {`, ...indent(body), "}"];

function listen(spec: NginxSiteSpec, port: 80 | 443, options: string): string[] {
  return [`listen ${port}${options};`, ...(spec.ipv6 ? [`listen [::]:${port}${options};`] : [])];
}

/** Each site has its own map, so no shared file is needed and none can clash with the user's. */
const upgradeVariable = (slug: string): string => `$unpanel_upgrade_${shortHash(slug)}`;

/**
 * FNV-1a in eight hex digits. Names of any length must give a short variable: Nginx refuses one
 * of about 48 characters with its default `variables_hash_bucket_size`. Should two slugs ever
 * meet, their maps are identical.
 */
function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function serve(spec: NginxSiteSpec, target: NginxTarget): string[] {
  switch (target.kind) {
    case "proxy":
      return [
        `client_max_body_size ${target.bodyLimitMb}m;`,
        "",
        ...block("location /", [
          `proxy_pass ${target.upstream};`,
          "proxy_http_version 1.1;",
          `proxy_set_header Host ${target.preserveHost ? "$host" : "$proxy_host"};`,
          "proxy_set_header X-Real-IP $remote_addr;",
          "proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;",
          "proxy_set_header X-Forwarded-Proto $scheme;",
          "proxy_set_header X-Forwarded-Host $host;",
          ...(target.websocket
            ? [
                "proxy_set_header Upgrade $http_upgrade;",
                `proxy_set_header Connection ${upgradeVariable(spec.slug)};`,
              ]
            : ['proxy_set_header Connection "";']),
          ...(target.upstream.startsWith("https:") ? ["proxy_ssl_server_name on;"] : []),
          `proxy_read_timeout ${target.readTimeoutSec}s;`,
          `proxy_send_timeout ${target.readTimeoutSec}s;`,
        ]),
      ];
    case "static":
      return [
        `root ${target.root};`,
        "index index.html index.htm;",
        "",
        ...block("location /", [
          target.spa ? "try_files $uri $uri/ /index.html;" : "try_files $uri $uri/ =404;",
        ]),
        "",
        // Dotfiles such as .git and .env are never meant for visitors.
        ...block("location ~ /\\.(?!well-known/)", ["deny all;"]),
      ];
    case "redirect": {
      const to = target.preservePath ? `${target.to.replace(/\/+$/, "")}$request_uri` : target.to;
      return block("location /", [`return ${target.code} ${to};`]);
    }
  }
}

/** The configuration below the file's header, ending in a newline. */
export function renderNginxSite(spec: NginxSiteSpec, nginxVersion: string): string {
  const names = `server_name ${spec.serverNames.join(" ")};`;
  const logs = [
    `access_log /var/log/nginx/unpanel-${spec.slug}.access.log;`,
    `error_log /var/log/nginx/unpanel-${spec.slug}.error.log;`,
  ];
  // Certificate validation has to work over plain HTTP even when everything else is redirected.
  const acme = block("location ^~ /.well-known/acme-challenge/", [
    `root ${NGINX_ACME_ROOT};`,
    "default_type text/plain;",
  ]);
  const out: string[] = [];
  if (spec.target.kind === "proxy" && spec.target.websocket)
    out.push(
      ...block(`map $http_upgrade ${upgradeVariable(spec.slug)}`, ["default upgrade;", '"" "";']),
      "",
    );

  const plain = [...listen(spec, 80, ""), names, "", ...logs, "", ...acme, ""];
  if (spec.tls?.redirectHttp)
    out.push(
      ...block("server", [
        ...plain,
        ...block("location /", ["return 301 https://$host$request_uri;"]),
      ]),
    );
  else out.push(...block("server", [...plain, ...serve(spec, spec.target)]));

  if (spec.tls) {
    const directive = hasHttp2Directive(nginxVersion);
    out.push(
      "",
      ...block("server", [
        ...listen(spec, 443, directive ? " ssl" : " ssl http2"),
        ...(directive ? ["http2 on;"] : []),
        names,
        "",
        `ssl_certificate ${spec.tls.certificate};`,
        `ssl_certificate_key ${spec.tls.key};`,
        "ssl_protocols TLSv1.2 TLSv1.3;",
        "ssl_session_timeout 1d;",
        "ssl_session_cache shared:unpanel:10m;",
        ...(spec.tls.hsts
          ? ['add_header Strict-Transport-Security "max-age=31536000" always;']
          : []),
        "",
        ...logs,
        "",
        ...acme,
        "",
        ...serve(spec, spec.target),
      ]),
    );
  }
  return `${out.join("\n")}\n`;
}
