// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

// Runs the agent's Nginx module against the real Nginx and systemd of the machine it runs on and
// checks the results over HTTP and HTTPS. It writes sites into conf.d, breaks the configuration on
// purpose and stops Nginx, so run it only inside a disposable systemd container or VM (see
// docs/kb/runbooks.md, "Check Nginx sites on a real node"). Needs openssl.
// Node needs --experimental-transform-types because the agent source uses parameter properties.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2] ?? ".");
const { createNginx } = await import(pathToFileURL(resolve(root, "apps/agent/src/nginx.ts")).href);
const nginx = createNginx();
const run = (operation, params = {}) => nginx.run(operation, params);
const fails = (operation, params, code) =>
  assert.rejects(
    run(operation, params),
    (error) => error.code === code,
    `${operation} should fail with ${code}`,
  );
const sh = (file, ...args) => execFileSync(file, args, { encoding: "utf8", stdio: "pipe" });
let checks = 0;
const step = async (name, fn) => {
  await fn();
  checks += 1;
  process.stdout.write(`ok  ${name}\n`);
};

/** One request to this machine's Nginx under a site's name. */
const fetchSite = (host, path = "/", { tls = false, headers = {} } = {}) =>
  new Promise((done, fail) => {
    const send = tls ? httpsRequest : httpRequest;
    const req = send(
      {
        host: "127.0.0.1",
        port: tls ? 443 : 80,
        path,
        headers: { host, ...headers },
        ...(tls ? { servername: host, rejectUnauthorized: false } : {}),
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => done({ status: res.statusCode, headers: res.headers, body }));
      },
    );
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      done({ status: res.statusCode, headers: res.headers, body: "" });
    });
    req.on("error", fail);
    req.end();
  });

const upstream = createServer((req, res) => res.end(JSON.stringify(req.headers)));
upstream.on("upgrade", (_req, socket) =>
  socket.end(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
  ),
);
await new Promise((ready) => upstream.listen(3999, "127.0.0.1", ready));

const spec = (slug, target, rest = {}) => ({
  slug,
  serverNames: [`${slug}.test`],
  enabled: true,
  ipv6: false,
  tls: null,
  target,
  ...rest,
});
const proxy = {
  kind: "proxy",
  upstream: "http://127.0.0.1:3999",
  websocket: true,
  preserveHost: true,
  bodyLimitMb: 50,
  readTimeoutSec: 60,
};
const site = async (slug) => (await run("sites")).managed.find((item) => item.slug === slug);
const confd = "/etc/nginx/conf.d";
const files = () => readdirSync(confd).sort();
const apply = async (value, expectedHash = null) => {
  const result = await run("apply", { spec: value, expectedHash });
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result;
};

await step("status reads the real installation", async () => {
  const status = await run("status");
  assert.equal(status.installed, true);
  assert.equal(status.running, true);
  assert.equal(status.siteDir, confd);
  assert.equal(status.loadsSites, true);
  assert.equal(status.test.ok, true, status.test.output);
  process.stdout.write(`    nginx ${status.version}\n`);
});

await step("a proxy site answers, forwards headers and upgrades WebSockets", async () => {
  const result = await apply(spec("app", proxy));
  assert.equal(result.reloaded, true);
  const reply = await fetchSite("app.test");
  assert.equal(reply.status, 200);
  const seen = JSON.parse(reply.body);
  assert.equal(seen.host, "app.test");
  assert.equal(seen["x-forwarded-proto"], "http");
  const upgraded = await fetchSite("app.test", "/", {
    headers: { connection: "Upgrade", upgrade: "websocket" },
  });
  assert.equal(upgraded.status, 101);
});

await step("the longest name still gets a working WebSocket proxy", async () => {
  const slug = "n".repeat(48);
  const { hash } = await apply(spec(slug, proxy, { serverNames: ["long.test"] }));
  const upgraded = await fetchSite("long.test", "/", {
    headers: { connection: "Upgrade", upgrade: "websocket" },
  });
  assert.equal(upgraded.status, 101);
  assert.equal((await run("remove", { slug, expectedHash: hash })).status, "applied");
});

await step("quoted braces in nginx.conf do not hide the include", async () => {
  const conf = "/etc/nginx/nginx.conf";
  const original = readFileSync(conf, "utf8");
  const format = `log_format unpanel_check '{' '"t":"$time_iso8601";' '}';`;
  try {
    writeFileSync(
      conf,
      original.replace(/http\s*\{/, (head) => `${head}\n${format}`),
    );
    const status = await run("status");
    assert.equal(status.test.ok, true, status.test.output);
    assert.equal(status.loadsSites, true);
  } finally {
    writeFileSync(conf, original);
  }
});

await step("static files, the single-page fallback, dotfiles and ACME challenges", async () => {
  mkdirSync("/srv/spa", { recursive: true });
  writeFileSync("/srv/spa/index.html", "spa-home");
  writeFileSync("/srv/spa/.env", "secret");
  await apply(spec("spa", { kind: "static", root: "/srv/spa", spa: true }));
  assert.equal((await fetchSite("spa.test", "/deep/link")).body, "spa-home");
  assert.equal((await fetchSite("spa.test", "/.env")).status, 403);
  const challenge = "/var/www/unpanel-acme/.well-known/acme-challenge";
  mkdirSync(challenge, { recursive: true });
  writeFileSync(`${challenge}/probe`, "token");
  assert.equal((await fetchSite("spa.test", "/.well-known/acme-challenge/probe")).body, "token");
});

await step("HTTPS from files on the node, with HTTP redirected", async () => {
  const live = "/etc/letsencrypt/live/tls.test";
  mkdirSync(live, { recursive: true });
  sh(
    "openssl",
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "30",
    "-subj",
    "/CN=tls.test",
    "-addext",
    "subjectAltName=DNS:tls.test",
    "-keyout",
    `${live}/privkey.pem`,
    "-out",
    `${live}/fullchain.pem`,
  );
  const { certificates } = await run("certificates");
  const found = certificates.find((item) => item.names.includes("tls.test"));
  assert.ok(found, JSON.stringify(certificates));
  const tls = { certificate: found.certificate, key: found.key, redirectHttp: true, hsts: true };
  const result = await apply(spec("tls", proxy, { tls }));
  assert.deepEqual(result.warnings, []);
  const secure = await fetchSite("tls.test", "/", { tls: true });
  assert.equal(secure.status, 200);
  assert.ok(secure.headers["strict-transport-security"]);
  const plain = await fetchSite("tls.test", "/a?b=1");
  assert.equal(plain.status, 301);
  assert.equal(plain.headers.location, "https://tls.test/a?b=1");
});

await step("a refused change restores the exact file and the site keeps answering", async () => {
  const before = await site("app");
  const text = readFileSync(before.file, "utf8");
  const listing = files();
  // Valid by the schema, refused by Nginx: the name does not resolve.
  const broken = spec("app", { ...proxy, upstream: "http://no-such-host.invalid" });
  const result = await run("apply", { spec: broken, expectedHash: before.hash });
  assert.equal(result.status, "rejected");
  assert.equal(result.alreadyBroken, false);
  assert.match(result.output, /host not found in upstream/);
  assert.equal(readFileSync(before.file, "utf8"), text);
  assert.deepEqual(files(), listing);
  assert.equal((await fetchSite("app.test")).status, 200);
  const created = await run("apply", { spec: { ...broken, slug: "bad" }, expectedHash: null });
  assert.equal(created.status, "rejected");
  assert.deepEqual(files(), listing);
});

await step("disable and enable keep the file and change what is served", async () => {
  const on = await site("app");
  const off = await apply({ ...on.spec, enabled: false }, on.hash);
  assert.equal((await site("app")).enabled, false);
  assert.ok(!existsSync(on.file));
  assert.doesNotMatch((await fetchSite("app.test")).body, /x-forwarded-proto/);
  await fails("apply", { spec: on.spec, expectedHash: null }, "E_CONFLICT");
  await apply({ ...on.spec, enabled: true }, off.hash);
  assert.equal(JSON.parse((await fetchSite("app.test")).body).host, "app.test");
});

await step("hand edits are seen and stale hashes refused", async () => {
  const before = await site("app");
  assert.equal(before.modified, false);
  writeFileSync(before.file, `${readFileSync(before.file, "utf8")}# by hand\n`);
  const after = await site("app");
  assert.equal(after.modified, true);
  assert.notEqual(after.hash, before.hash);
  await fails("apply", { spec: before.spec, expectedHash: before.hash }, "E_CONFLICT");
  await apply(before.spec, after.hash);
  assert.equal((await site("app")).modified, false);
});

await step("system folders are refused as a static root", async () => {
  for (const path of ["/etc", "/etc/nginx", "/root", "/proc"])
    await fails(
      "apply",
      { spec: spec("nope", { kind: "static", root: path, spa: false }), expectedHash: null },
      "E_PRECONDITION",
    );
});

await step("sites others wrote are listed, and logs are read", async () => {
  const { other, otherKnown } = await run("sites");
  assert.equal(otherKnown, true);
  assert.ok(other.length > 0);
  assert.ok(other.every((item) => !item.file.includes("unpanel-")));
  const { lines } = await run("logs", { slug: "app", kind: "access", lines: 50 });
  assert.ok(lines.length > 0 && lines.length <= 50);
});

await step("a configuration broken elsewhere is reported as already broken", async () => {
  writeFileSync(`${confd}/zz-broken.conf`, "nonsense;\n");
  try {
    assert.equal((await run("status")).test.ok, false);
    const app = await site("app");
    const result = await run("apply", { spec: app.spec, expectedHash: app.hash });
    assert.equal(result.status, "rejected");
    assert.equal(result.alreadyBroken, true);
    assert.equal((await run("sites")).otherKnown, false);
    assert.equal((await run("reload")).status, "rejected");
  } finally {
    rmSync(`${confd}/zz-broken.conf`);
  }
  assert.equal((await fetchSite("app.test")).status, 200);
});

await step("two sites that lost their certificate can be switched off and removed", async () => {
  const dir = "/etc/ssl/unpanel-check";
  mkdirSync(dir, { recursive: true });
  sh("cp", (await site("tls")).spec.tls.certificate, `${dir}/cert.pem`);
  sh("cp", (await site("tls")).spec.tls.key, `${dir}/key.pem`);
  const tls = {
    certificate: `${dir}/cert.pem`,
    key: `${dir}/key.pem`,
    redirectHttp: false,
    hsts: false,
  };
  const one = await apply(spec("twin-one", proxy, { tls }));
  const two = await apply(spec("twin-two", proxy, { tls }));
  rmSync(dir, { recursive: true });
  const off = await apply(spec("twin-one", proxy, { tls, enabled: false }), one.hash);
  assert.equal(off.reloaded, false);
  assert.match(off.stillFailing, /cert\.pem/);
  const removed = await run("remove", { slug: "twin-two", expectedHash: two.hash });
  assert.equal(removed.status, "applied");
  assert.equal(removed.reloaded, true);
  assert.equal((await run("status")).test.ok, true);
  await run("remove", { slug: "twin-one", expectedHash: off.hash });
  assert.equal((await fetchSite("app.test")).status, 200);
});

await step("a stopped Nginx is left stopped", async () => {
  sh("systemctl", "stop", "nginx");
  try {
    const app = await site("app");
    const result = await apply(app.spec, app.hash);
    assert.equal(result.reloaded, false);
    assert.equal((await run("status")).running, false);
  } finally {
    sh("systemctl", "start", "nginx");
  }
});

await step("removing sites leaves nothing behind but backups", async () => {
  for (const slug of ["app", "spa", "tls"]) {
    const { hash } = await site(slug);
    const result = await run("remove", { slug, expectedHash: hash });
    assert.equal(result.status, "applied");
    assert.equal(result.hash, null);
  }
  assert.deepEqual(
    files().filter((name) => name.includes("unpanel")),
    [],
  );
  const kept = readdirSync("/var/lib/unpanel-agent/backups/nginx/app");
  assert.ok(kept.length > 0 && kept.length <= 20);
  await fails("read", { slug: "app" }, "E_NOT_FOUND");
});

upstream.close();
process.stdout.write(`${checks} checks passed\n`);
