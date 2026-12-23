// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type {
  NginxCertificate,
  NginxChangeResult,
  NginxManagedSite,
  NginxOtherSite,
  NginxSiteSpec,
} from "@unpanel/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseNginxFile } from "./nginx-parse.ts";
import { createNginx, type NginxOptions } from "./nginx.ts";
import type { ServiceExec } from "./service-exec.ts";

/** A self-signed leaf for app.example.com followed by another certificate, as in a full chain. */
const FULL_CHAIN = `-----BEGIN CERTIFICATE-----
MIIBWTCCAQugAwIBAgIURVFSKCajeN1IH/2iyV9LPRysU+YwBQYDK2VwMBoxGDAW
BgNVBAMMD2FwcC5leGFtcGxlLmNvbTAeFw0yNjEyMjMwNzQ0NDlaFw0zNjEyMjAw
NzQ0NDlaMBoxGDAWBgNVBAMMD2FwcC5leGFtcGxlLmNvbTAqMAUGAytlcAMhAGY6
RNuU/EE6jCOYC1O2WYMzQDq1EBQRbt75iOG5uoVpo2MwYTAdBgNVHQ4EFgQU/rMf
nJXvLveXVKuPsi9O7u+cIW0wDwYDVR0TAQH/BAUwAwEB/zAvBgNVHREEKDAmgg9h
cHAuZXhhbXBsZS5jb22CDSouZXhhbXBsZS5jb22HBMAAAgEwBQYDK2VwA0EAFQnX
as2tduMor4Bf/cubMmD2Rc+y+lGv6XxETB0akHKRwbnQ9XKdhSFJORkIJ3DfvRfF
QXofQ7en1lOfeHYWAQ==
-----END CERTIFICATE-----
-----BEGIN CERTIFICATE-----
MIIBKzCB3qADAgECAhQ5ck8X4XHbc5/Rtr9U3WpXY8SFpzAFBgMrZXAwEjEQMA4G
A1UEAwwHY2EudGVzdDAeFw0yNjEyMjMwNzQ0NDlaFw0zNjEyMjAwNzQ0NDlaMBIx
EDAOBgNVBAMMB2NhLnRlc3QwKjAFBgMrZXADIQA4k2n+gEdYb6Fvd5q9IMiQ0uyw
vkj0wznEhCHpe+yRv6NGMEQwHQYDVR0OBBYEFNcR3JEObu/n2M6KDfoJRQDFyWrg
MA8GA1UdEwEB/wQFMAMBAf8wEgYDVR0RBAswCYIHY2EudGVzdDAFBgMrZXADQQBs
W5KOA5v9CzI0N67w7Q+PsoT/gBOUcYEbGqTSqgmXLJ6b9krsJmqmd0ucnSFtwOTI
FV5zdns/JImYMfvNDBQD
-----END CERTIFICATE-----
`;

let root: string;
let etc: string;
let confD: string;
/** What the pretend Nginx does; tests change it as they go. */
let server: {
  running: boolean;
  systemd: boolean;
  reload: "ok" | "fails" | "dies";
  /** The test fails while any loaded file contains this. */
  rejects: string | null;
  /** The test fails while no loaded file contains this, so removing it breaks the whole. */
  requires: string | null;
  /** Runs when Unpanel asks who holds a port, after it has read the file to change. */
  onPorts: () => Promise<void>;
  /** Runs at the start of each `-t`. */
  onTest: () => Promise<void>;
  /** Listening programs by port, as `ss` names them. */
  ports: Record<number, string>;
  calls: string[];
};

const read = (path: string) => readFile(path, "utf8");

/** The files the pretend Nginx would load: the main one and whatever its includes match. */
async function loaded(path: string): Promise<[string, string][]> {
  const text = await read(path);
  const files: [string, string][] = [[path, text]];
  for (const [, pattern = ""] of text.matchAll(/include\s+([^;]+);/g)) {
    const target = resolve(etc, pattern);
    const name = new RegExp(`^${target.slice(dirname(target).length + 1).replaceAll("*", ".*")}$`);
    const names = await readdir(dirname(target)).catch(() => []);
    for (const entry of names.sort())
      if (!entry.startsWith(".") && name.test(entry))
        files.push(...(await loaded(join(dirname(target), entry))));
  }
  return files;
}

async function check() {
  const files = await loaded(join(etc, "nginx.conf"));
  const all = files.map(([, text]) => text).join("\n");
  const broken =
    all.includes("BROKEN") ||
    (server.rejects !== null && all.includes(server.rejects)) ||
    (server.requires !== null && !all.includes(server.requires));
  const warning = all.includes("warn.example.com")
    ? 'nginx: [warn] conflicting server name "warn.example.com" on 0.0.0.0:80, ignored\n'
    : "";
  return {
    files,
    broken,
    stderr: broken
      ? `${warning}nginx: [emerg] unknown directive "BROKEN"\nnginx: configuration file test failed\n`
      : `${warning}nginx: configuration file test is successful\n`,
  };
}

const exec: ServiceExec = async (file, args) => {
  const ok = (stdout = "", stderr = "") => ({ code: 0, stdout, stderr });
  const fail = (stderr: string) => ({ code: 1, stdout: "", stderr });
  if (file === "ss") {
    await server.onPorts();
    const port = Number(/^sport = :(\d+)$/.exec(args[1] ?? "")?.[1]);
    const program = server.ports[port];
    return ok(
      program ? `LISTEN 0 511 0.0.0.0:${port} 0.0.0.0:* users:(("${program}",pid=7,fd=6))\n` : "",
    );
  }
  const command = `${file === "systemctl" ? "systemctl" : "nginx"} ${args.join(" ")}`;
  server.calls.push(command);
  switch (command) {
    case "systemctl is-active nginx":
      return server.systemd && server.running ? ok("active\n") : fail("");
    case "systemctl reload nginx":
    case "nginx -s reload":
      if (server.reload === "fails") return fail("Job for nginx.service failed.\n");
      if (server.reload === "dies") server.running = false;
      return ok();
    case "nginx -V":
      return ok(
        "",
        `nginx version: nginx/1.26.2\nconfigure arguments: --prefix=${etc} --conf-path=${etc}/nginx.conf --pid-path=${root}/nginx.pid\n`,
      );
    case "nginx -t": {
      await server.onTest();
      const result = await check();
      return result.broken ? fail(result.stderr) : ok("", result.stderr);
    }
    case "nginx -T": {
      const result = await check();
      if (result.broken) return fail(result.stderr);
      const dump = result.files
        .map(([path, text]) => `# configuration file ${path}:\n${text}\n`)
        .join("");
      return ok(dump, result.stderr);
    }
    default:
      throw new Error(`unexpected ${command}`);
  }
};

const agent = (binaryDirs = [join(root, "sbin")], options: NginxOptions = {}) =>
  createNginx({
    exec,
    binaryDirs,
    deny: [join(root, "secret")],
    paths: {
      backups: join(root, "backups"),
      acmeRoot: join(root, "www/unpanel-acme"),
      logs: join(root, "log"),
      certificates: [join(root, "letsencrypt"), join(root, "certs")],
      selinuxEnforce: join(root, "enforce"),
      ipv6Addresses: join(root, "if_inet6"),
    },
    isNginxProcess: async (pid) => pid === 4242 && server.running,
    delay: async () => {},
    now: () => Date.UTC(2026, 11, 23),
    ...options,
  });

let nginx: ReturnType<typeof agent>;

const mainConfig = (http: string) => `pid ${root}/nginx.pid;\nevents {}\nhttp {\n${http}\n}\n`;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "unpanel-nginx-")));
  etc = join(root, "etc");
  confD = join(etc, "conf.d");
  await mkdir(confD, { recursive: true });
  await mkdir(join(root, "sbin"));
  await mkdir(join(root, "log"));
  await writeFile(join(root, "sbin/nginx"), "");
  await writeFile(join(root, "nginx.pid"), "4242\n");
  await writeFile(
    join(etc, "nginx.conf"),
    mainConfig("  include conf.d/*.conf;\n  include sites-enabled/*;"),
  );
  server = {
    running: true,
    systemd: true,
    reload: "ok",
    rejects: null,
    requires: null,
    onPorts: async () => {},
    onTest: async () => {},
    ports: { 80: "nginx" },
    calls: [],
  };
  nginx = agent();
});
afterEach(async () => {
  await chmod(confD, 0o755).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

const site = (change: Partial<NginxSiteSpec> = {}): NginxSiteSpec => ({
  slug: "app",
  serverNames: ["app.example.com"],
  enabled: true,
  ipv6: false,
  tls: null,
  target: {
    kind: "proxy",
    upstream: "http://127.0.0.1:3000",
    websocket: false,
    preserveHost: true,
    bodyLimitMb: 1,
    readTimeoutSec: 60,
  },
  ...change,
});

const apply = (spec: NginxSiteSpec, expectedHash: string | null = null) =>
  nginx.run("apply", { spec, expectedHash }) as Promise<NginxChangeResult>;

/** Applies and returns the new hash, failing the test when Nginx did not take it. */
async function saved(spec: NginxSiteSpec, expectedHash: string | null = null): Promise<string> {
  const result = await apply(spec, expectedHash);
  if (result.status !== "applied" || !result.hash) throw new Error(JSON.stringify(result));
  return result.hash;
}

const sites = () =>
  nginx.run("sites", {}) as Promise<{
    managed: NginxManagedSite[];
    other: NginxOtherSite[];
    otherKnown: boolean;
  }>;

const enabledFile = () => join(confD, "unpanel-app.conf");
const disabledFile = () => join(confD, "unpanel-app.conf.disabled");
const reloads = () => server.calls.filter((call) => call.includes("reload")).length;

/** Exact bytes and mode of every file in conf.d. */
async function snapshot() {
  const entries = await readdir(confD);
  return Promise.all(
    entries.sort().map(async (name) => ({
      name,
      text: await read(join(confD, name)),
      mode: (await stat(join(confD, name))).mode & 0o777,
    })),
  );
}

describe("status", () => {
  it("answers installed: false without Nginx, and refuses everything else", async () => {
    const bare = agent([join(root, "nowhere")]);
    expect(await bare.run("status", {})).toEqual({ installed: false });
    for (const [operation, params] of [
      ["sites", {}],
      ["certificates", {}],
      ["logs", { slug: "app", kind: "error" }],
      ["test", {}],
      ["reload", {}],
      ["apply", { spec: site(), expectedHash: null }],
    ] as const) {
      await expect(bare.run(operation, params)).rejects.toMatchObject({
        code: "E_CAPABILITY_MISSING",
      });
    }
  });

  it("describes the installation", async () => {
    await writeFile(join(root, "enforce"), "1");
    await writeFile(join(root, "if_inet6"), "00000000000000000000000000000001 01 80 10 80 lo\n");
    expect(await nginx.run("status", {})).toEqual({
      installed: true,
      version: "1.26.2",
      running: true,
      confPath: join(etc, "nginx.conf"),
      siteDir: confD,
      loadsSites: true,
      ipv6: true,
      selinux: true,
      test: { ok: true, output: "nginx: configuration file test is successful" },
    });
  });

  it("sees Nginx running without systemd through its pid file", async () => {
    server.systemd = false;
    expect(await nginx.run("status", {})).toMatchObject({ running: true });
    server.running = false;
    expect(await nginx.run("status", {})).toMatchObject({ running: false, ipv6: false });
  });

  it.each([
    ["Debian", "  include conf.d/*.conf;\n  include sites-enabled/*;", true],
    ["nginx.org", "  include CONFD/*.conf;", true],
    ["a custom layout without conf.d", "  include sites-enabled/*.conf;", false],
    ["an include reached through another file", "  include common.conf;", true],
  ])("knows whether %s loads the site folder", async (_, http, expected) => {
    await writeFile(join(etc, "common.conf"), "include conf.d/*.conf;\n");
    await writeFile(join(etc, "nginx.conf"), mainConfig(http.replace("CONFD", confD)));
    expect(await nginx.run("status", {})).toMatchObject({ loadsSites: expected });
    if (!expected) {
      await expect(apply(site())).rejects.toMatchObject({ code: "E_PRECONDITION" });
      expect(await readdir(confD)).toEqual([]);
    }
  });

  it("reads the include from the main file when the configuration is broken", async () => {
    await writeFile(join(confD, "user.conf"), "BROKEN");
    expect(await nginx.run("status", {})).toMatchObject({
      loadsSites: true,
      test: { ok: false },
    });
  });
});

describe("changing sites", () => {
  it("creates, edits, disables, enables and removes", async () => {
    const created = await saved(site());
    expect((await stat(enabledFile())).mode & 0o777).toBe(0o644);
    expect((await stat(join(root, "www/unpanel-acme"))).mode & 0o777).toBe(0o755);
    expect(existsSync(join(root, "backups/app"))).toBe(false);
    expect((await sites()).managed).toEqual([
      expect.objectContaining({
        slug: "app",
        file: enabledFile(),
        hash: created,
        enabled: true,
        modified: false,
        spec: site(),
      }),
    ]);
    expect(await nginx.run("read", { slug: "app" })).toEqual({ text: await read(enabledFile()) });

    const first = await read(enabledFile());
    const edited = await saved(site({ serverNames: ["new.example.com"] }), created);
    expect(await read(enabledFile())).toContain("server_name new.example.com;");
    const [backup = ""] = await readdir(join(root, "backups/app"));
    expect(await read(join(root, "backups/app", backup))).toBe(first);
    expect((await stat(join(root, "backups/app"))).mode & 0o777).toBe(0o700);
    expect((await stat(join(root, "backups/app", backup))).mode & 0o777).toBe(0o600);

    const off = await saved(site({ enabled: false }), edited);
    expect(await readdir(confD)).toEqual(["unpanel-app.conf.disabled"]);
    expect((await sites()).managed[0]).toMatchObject({
      file: disabledFile(),
      enabled: false,
      spec: { enabled: false },
    });

    const on = await saved(site(), off);
    expect(await readdir(confD)).toEqual(["unpanel-app.conf"]);

    expect(await nginx.run("remove", { slug: "app", expectedHash: on })).toEqual({
      status: "applied",
      hash: null,
      reloaded: true,
      warnings: [],
    });
    expect(await readdir(confD)).toEqual([]);
    expect(reloads()).toBe(5);
    expect(server.calls).toContain("systemctl reload nginx");
  });

  it("returns [warn] lines without stopping", async () => {
    expect(await apply(site({ serverNames: ["warn.example.com"] }))).toMatchObject({
      status: "applied",
      warnings: [expect.stringContaining("conflicting server name")],
    });
  });

  it("removes a rejected new site", async () => {
    server.rejects = "server_name app.example.com";
    expect(await apply(site())).toEqual({
      status: "rejected",
      output: expect.stringContaining("[emerg]"),
      alreadyBroken: false,
    });
    expect(await readdir(confD)).toEqual([]);
    expect(reloads()).toBe(0);
  });

  it("restores exact bytes and mode after a rejected edit", async () => {
    const hash = await saved(site());
    await chmod(enabledFile(), 0o600);
    const before = await snapshot();
    server.rejects = "bad.example.com";
    const result = await apply(site({ serverNames: ["bad.example.com"] }), hash);
    expect(result).toMatchObject({ status: "rejected", alreadyBroken: false });
    expect(await snapshot()).toEqual(before);
  });

  it("restores the enabled name after a rejected disable", async () => {
    const hash = await saved(site());
    const before = await snapshot();
    server.requires = "unpanel-app.access.log";
    expect(await apply(site({ enabled: false }), hash)).toMatchObject({ status: "rejected" });
    expect(await snapshot()).toEqual(before);
  });

  it("says when the configuration was already broken", async () => {
    await writeFile(join(confD, "user.conf"), "BROKEN");
    expect(await apply(site())).toMatchObject({ status: "rejected", alreadyBroken: true });
    expect(await readdir(confD)).toEqual(["user.conf"]);
  });

  it("can take sites with the same fault out of use one by one", async () => {
    const a = await saved(site());
    const b = await saved(site({ slug: "other", serverNames: ["other.example.com"] }));
    server.rejects = "proxy_pass";
    server.calls = [];
    const disabled = await apply(site({ enabled: false }), a);
    expect(disabled).toMatchObject({
      status: "applied",
      reloaded: false,
      stillFailing: expect.stringContaining("[emerg]"),
    });
    expect(await readdir(confD)).toEqual(["unpanel-app.conf.disabled", "unpanel-other.conf"]);
    expect(reloads()).toBe(0);
    // The last fault goes with this one, so the test passes and Nginx reloads.
    expect(await nginx.run("remove", { slug: "other", expectedHash: b })).toMatchObject({
      status: "applied",
      reloaded: true,
    });
  });

  it("switches a site off while Nginx does not load the folder", async () => {
    const hash = await saved(site());
    await writeFile(join(etc, "nginx.conf"), mainConfig("  include sites-enabled/*;"));
    await expect(apply(site(), hash)).rejects.toMatchObject({ code: "E_PRECONDITION" });
    await saved(site({ enabled: false }), hash);
  });

  it("keeps an edit saved while the change was being prepared", async () => {
    const hash = await saved(site());
    server.onPorts = () => writeFile(enabledFile(), "# mine\n");
    await expect(apply(site({ serverNames: ["new.example.com"] }), hash)).rejects.toMatchObject({
      code: "E_CONFLICT",
    });
    expect(await read(enabledFile())).toBe("# mine\n");
  });

  it.each([
    ["an edit", true],
    ["a new site", false],
  ])("undoes %s the agent did not live to test", async (_, existed) => {
    const hash = existed ? await saved(site()) : null;
    const before = await snapshot();
    let reached = (): void => undefined;
    const testing = new Promise<void>((done) => (reached = done));
    // The agent dies here: this change never gets an answer.
    server.onTest = () => {
      reached();
      return new Promise(() => undefined);
    };
    void apply(site({ serverNames: ["new.example.com"] }), hash);
    await testing;
    expect(await snapshot()).not.toEqual(before);
    server.onTest = async () => {};
    await agent().recover();
    expect(await snapshot()).toEqual(before);
    expect(await readdir(join(root, "backups"))).not.toContain(".change-in-progress.json");
  });

  it("leaves a file alone that someone edited after the interrupted change", async () => {
    let reached = (): void => undefined;
    const testing = new Promise<void>((done) => (reached = done));
    server.onTest = () => {
      reached();
      return new Promise(() => undefined);
    };
    void apply(site());
    await testing;
    await writeFile(enabledFile(), "# mine\n");
    await agent().recover();
    expect(await read(enabledFile())).toBe("# mine\n");
  });

  it("leaves nothing to recover after a finished change", async () => {
    const hash = await saved(site());
    server.rejects = "bad.example.com";
    await apply(site({ serverNames: ["bad.example.com"] }), hash);
    const before = await snapshot();
    expect(await readdir(join(root, "backups"))).toEqual(["app"]);
    await agent().recover();
    expect(await snapshot()).toEqual(before);
  });

  it("notices an edit to the description alone", async () => {
    await saved(site());
    const text = await read(enabledFile());
    await writeFile(enabledFile(), text.replace("127.0.0.1:3000", "127.0.0.1:9999"));
    expect((await sites()).managed).toMatchObject([{ modified: true }]);
  });

  it.each([
    ["the reload command fails", "fails", "Job for nginx.service failed."],
    ["Nginx stops after the reload", "dies", "Nginx stopped after the reload."],
  ] as const)("puts the files back when %s", async (_, outcome, output) => {
    const hash = await saved(site());
    const before = await snapshot();
    server.calls = [];
    server.reload = outcome;
    const result = await apply(site({ serverNames: ["new.example.com"] }), hash);
    expect(result).toMatchObject({
      status: "rejected",
      alreadyBroken: false,
      output: expect.stringContaining(output),
    });
    expect(await snapshot()).toEqual(before);
    expect(reloads()).toBe(2);
  });

  it("saves without reloading or starting a stopped Nginx", async () => {
    server.running = false;
    expect(await apply(site())).toMatchObject({ status: "applied", reloaded: false });
    expect(existsSync(enabledFile())).toBe(true);
    expect(reloads()).toBe(0);
  });

  it("signals Nginx when systemd does not manage it", async () => {
    server.systemd = false;
    expect(await apply(site())).toMatchObject({ status: "applied", reloaded: true });
    expect(server.calls).toContain("nginx -s reload");
    expect(server.calls).not.toContain("systemctl reload nginx");
  });

  it("puts the files back when the test cannot run", async () => {
    const hash = await saved(site());
    const before = await snapshot();
    server.onTest = async () => {
      throw new Error("spawn failed");
    };
    await expect(apply(site({ serverNames: ["new.example.com"] }), hash)).rejects.toMatchObject({
      code: "E_EXTERNAL",
      message:
        "The change could not be completed on this server: spawn failed. The previous files are back in place.",
    });
    expect(await snapshot()).toEqual(before);
  });

  // Root ignores folder permissions, so the failure cannot be produced that way.
  it.skipIf(process.getuid?.() === 0)("names the backup when the rollback fails", async () => {
    const hash = await saved(site());
    server.rejects = "new.example.com";
    server.onTest = () => chmod(confD, 0o500);
    await expect(apply(site({ serverNames: ["new.example.com"] }), hash)).rejects.toMatchObject({
      code: "E_EXTERNAL",
      message: expect.stringMatching(/could not be put back.*backups\/app\/00000001-/s),
    });
  });

  it("refuses a change made against an older file, or to a site that is gone", async () => {
    const hash = await saved(site());
    await writeFile(enabledFile(), `${await read(enabledFile())}# mine\n`);
    await expect(apply(site(), hash)).rejects.toMatchObject({ code: "E_CONFLICT" });
    await expect(nginx.run("remove", { slug: "app", expectedHash: hash })).rejects.toMatchObject({
      code: "E_CONFLICT",
    });
    await rm(enabledFile());
    await expect(apply(site(), hash)).rejects.toMatchObject({ code: "E_NOT_FOUND" });
  });

  it("does not reuse the slug of a disabled site", async () => {
    await saved(site({ enabled: false }));
    await expect(apply(site())).rejects.toMatchObject({ code: "E_CONFLICT" });
    expect(await readdir(confD)).toEqual(["unpanel-app.conf.disabled"]);
  });

  it("reports a hand edit and replaces it on the next save", async () => {
    await saved(site());
    await writeFile(enabledFile(), `${await read(enabledFile())}# mine\n`);
    const [listed] = (await sites()).managed;
    expect(listed).toMatchObject({ modified: true, spec: site() });
    await saved(site(), listed?.hash ?? "");
    expect((await sites()).managed[0]).toMatchObject({ modified: false });
  });

  it.each([
    ["no header", "server {}\n"],
    [
      "another site's description",
      `# Managed by Unpanel.\n# unpanel-site: ${JSON.stringify(site({ slug: "other" }))}\n`,
    ],
  ])("lists a file with %s without a spec, and only lets it be removed", async (_, text) => {
    await writeFile(enabledFile(), text);
    const { managed, other } = await sites();
    expect(managed).toEqual([expect.objectContaining({ spec: null, modified: true })]);
    expect(other).toEqual([]);
    const hash = managed[0]?.hash ?? "";
    await expect(apply(site(), hash)).rejects.toMatchObject({ code: "E_PRECONDITION" });
    expect(await nginx.run("remove", { slug: "app", expectedHash: hash })).toMatchObject({
      status: "applied",
    });
    expect(await readdir(confD)).toEqual([]);
  });

  it("never follows a link at a managed name", async () => {
    const target = join(root, "target");
    await writeFile(target, "server { server_name linked.example.com; }\n");
    await symlink(target, enabledFile());
    await expect(apply(site())).rejects.toMatchObject({ code: "E_PRECONDITION" });
    await expect(nginx.run("read", { slug: "app" })).rejects.toMatchObject({
      code: "E_PRECONDITION",
    });
    expect((await lstat(enabledFile())).isSymbolicLink()).toBe(true);
    expect(await read(target)).toBe("server { server_name linked.example.com; }\n");
    const { managed, other } = await sites();
    expect(managed).toEqual([]);
    expect(other).toMatchObject([{ serverNames: ["linked.example.com"], file: enabledFile() }]);
  });

  it("refuses to disable where every file in the folder is loaded", async () => {
    await writeFile(join(etc, "nginx.conf"), mainConfig("  include conf.d/*;"));
    await expect(apply(site({ enabled: false }))).rejects.toMatchObject({
      code: "E_PRECONDITION",
    });
  });

  it("allows one change at a time and frees the lock after a failure", async () => {
    let release = () => {};
    server.onTest = () =>
      new Promise((done, fail) => {
        release = () => fail(new Error("stopped"));
      });
    const first = apply(site());
    await expect.poll(() => server.calls).toContain("nginx -t");
    await expect(apply(site({ slug: "two" }))).rejects.toMatchObject({ code: "E_BUSY" });
    await expect(nginx.run("reload", {})).rejects.toMatchObject({ code: "E_BUSY" });
    release();
    await expect(first).rejects.toThrow("stopped");
    server.onTest = async () => {};
    await saved(site());
  });

  it("keeps the newest 20 backups", async () => {
    let hash = await saved(site());
    for (let version = 1; version <= 23; version += 1)
      hash = await saved(site({ serverNames: [`v${version}.example.com`] }), hash);
    const names = (await readdir(join(root, "backups/app"))).sort();
    expect(names).toHaveLength(20);
    expect(names[0]).toMatch(/^00000004-/);
    expect(await read(join(root, "backups/app", names.at(-1) ?? ""))).toContain("v22.example.com");
  });
});

describe("static sites and certificates", () => {
  const files = (path: string, enabled = true) =>
    site({ enabled, target: { kind: "static", root: path, spa: false } });

  it("refuses system and Unpanel folders, also through a link", async () => {
    await mkdir(join(root, "secret/inner"), { recursive: true });
    await symlink(join(root, "secret"), join(root, "public"));
    await writeFile(join(root, "plain"), "");
    for (const path of ["/etc/nginx", join(root, "secret"), join(root, "public/inner")]) {
      await expect(apply(files(path))).rejects.toMatchObject({
        code: "E_PRECONDITION",
        message: expect.stringContaining("system or Unpanel folder"),
      });
      await expect(apply(files(path, false))).rejects.toMatchObject({ code: "E_PRECONDITION" });
    }
    // Serving a parent would serve what is below it.
    await expect(apply(files(root))).rejects.toMatchObject({
      code: "E_PRECONDITION",
      message: expect.stringContaining("contains, a system or Unpanel folder"),
    });
    for (const path of [join(root, "plain"), join(root, "absent")]) {
      await expect(apply(files(path))).rejects.toMatchObject({
        message: expect.stringContaining("is not a folder"),
      });
    }
    expect(await readdir(confD)).toEqual([]);
  });

  it("keeps to the folders Files may reach", async () => {
    await mkdir(join(root, "srv/app"), { recursive: true });
    await mkdir(join(root, "html"));
    await symlink(join(root, "html"), join(root, "srv/link"));
    nginx = agent(undefined, { staticRoots: [join(root, "srv")] });
    for (const path of [join(root, "html"), join(root, "srv/link")]) {
      await expect(apply(files(path))).rejects.toMatchObject({
        code: "E_PRECONDITION",
        message: expect.stringContaining("UNPANEL_FILES_ALLOW"),
      });
    }
    const hash = await saved(files(join(root, "srv/app")));
    nginx = agent(undefined, { staticRoots: [] });
    await expect(apply(files(join(root, "srv/app")), hash)).rejects.toMatchObject({
      message: expect.stringContaining("Files is turned off"),
    });
    await saved(files(join(root, "srv/app"), false), hash);
  });

  it("explains a linked ACME folder instead of calling it a conflict", async () => {
    await mkdir(join(root, "www"));
    await mkdir(join(root, "html"));
    await symlink(join(root, "html"), join(root, "www/unpanel-acme"));
    await expect(apply(site())).rejects.toMatchObject({
      code: "E_PRECONDITION",
      message: expect.stringContaining("is a link"),
    });
  });

  it("can disable a site whose folder has vanished", async () => {
    const folder = join(root, "html");
    await mkdir(folder);
    const hash = await saved(files(folder));
    await rm(folder, { recursive: true });
    await expect(apply(files(folder), hash)).rejects.toMatchObject({ code: "E_PRECONDITION" });
    await saved(files(folder, false), hash);
  });

  it("requires both certificate files", async () => {
    const certificate = join(root, "fullchain.pem");
    const key = join(root, "privkey.pem");
    await writeFile(certificate, FULL_CHAIN);
    const spec = site({ tls: { certificate, key, redirectHttp: true, hsts: false } });
    await expect(apply(spec)).rejects.toMatchObject({
      code: "E_PRECONDITION",
      message: expect.stringContaining(key),
    });
    await writeFile(key, "key");
    await saved(spec);
    expect(await read(enabledFile())).toContain("http2 on;");
  });

  it("lists certificate pairs by their leaf, skipping unusable folders", async () => {
    for (const [name, chain, key] of [
      ["letsencrypt/app.example.com", FULL_CHAIN, true],
      ["certs/no-key", FULL_CHAIN, false],
      ["certs/damaged", "not a certificate", true],
    ] as const) {
      await mkdir(join(root, name), { recursive: true });
      await writeFile(join(root, name, "fullchain.pem"), chain);
      if (key) await writeFile(join(root, name, "privkey.pem"), "secret");
    }
    const { certificates } = (await nginx.run("certificates", {})) as {
      certificates: NginxCertificate[];
    };
    expect(certificates).toEqual([
      {
        certificate: join(root, "letsencrypt/app.example.com/fullchain.pem"),
        key: join(root, "letsencrypt/app.example.com/privkey.pem"),
        names: ["app.example.com", "*.example.com", "192.0.2.1"],
        expiresAt: Date.parse("2036-12-20T07:44:49Z"),
      },
    ]);
  });
});

describe("ports", () => {
  const secure = async (enabled = true) => {
    const [certificate, key] = [join(root, "fullchain.pem"), join(root, "privkey.pem")];
    await writeFile(certificate, "");
    await writeFile(key, "");
    return site({ enabled, tls: { certificate, key, redirectHttp: true, hsts: false } });
  };

  it("refuses a site whose port another program holds, before writing anything", async () => {
    server.ports = { 80: "nginx", 443: "caddy" };
    await expect(apply(await secure())).rejects.toMatchObject({
      code: "E_PRECONDITION",
      message: expect.stringContaining("Port 443 is in use by caddy"),
    });
    expect(await readdir(confD)).toEqual([]);
    await saved(site());
  });

  it("ignores ports Nginx holds, and ports of sites it will not serve yet", async () => {
    server.ports = { 80: "nginx", 443: "nginx" };
    await saved(await secure());
    server.ports = { 80: "caddy", 443: "caddy" };
    await saved({ ...(await secure(false)), slug: "off" });
    server.running = false;
    await saved({ ...(await secure()), slug: "later" });
  });
});

describe("reading", () => {
  it("does not take quoted braces and semicolons for syntax", async () => {
    await writeFile(
      join(etc, "nginx.conf"),
      mainConfig(`  log_format json '{' '"t":"$time_iso8601";' '}';\n  include conf.d/*.conf;`),
    );
    expect(await nginx.run("status", {})).toMatchObject({ loadsSites: true });
    await writeFile(join(confD, "user.conf"), "server {\n  listen 80;\n  server_name u.test;\n}\n");
    expect((await sites()).other).toMatchObject([{ serverNames: ["u.test"] }]);
  });

  it("gets past an unclosed variable", () => {
    const parsed = parseNginxFile("set $x ${foo;\nlisten 80;\n", "nginx.conf");
    expect(parsed[0]).toMatchObject({ name: "set" });
  });

  it("lists other server blocks, and says when it cannot", async () => {
    await writeFile(
      join(confD, "default.conf"),
      "# welcome\nserver {\n  listen 80 default_server;\n  server_name _;\n}\n",
    );
    await saved(site());
    expect(await sites()).toMatchObject({
      other: [
        {
          serverNames: ["_"],
          listen: ["80 default_server"],
          file: join(confD, "default.conf"),
          line: 2,
        },
      ],
      otherKnown: true,
    });
    await writeFile(join(confD, "user.conf"), "BROKEN");
    const broken = await sites();
    expect(broken).toMatchObject({ other: [], otherKnown: false });
    expect(broken.managed).toHaveLength(1);
  });

  it("tails a site's log, newest last", async () => {
    const logs = (lines?: number) =>
      nginx.run("logs", { slug: "app", kind: "access", lines }) as Promise<{
        lines: string[];
        missing: boolean;
      }>;
    const path = join(root, "log/unpanel-app.access.log");
    expect(await logs()).toEqual({ lines: [], missing: true });
    await writeFile(path, "one\ntwo\nthree\n");
    expect(await logs(2)).toEqual({ lines: ["two", "three"], missing: false });

    // Far more than the 512 KiB read, and control characters that grow when encoded.
    await writeFile(path, `${"\u0001".repeat(1000)}\n`.repeat(2000));
    const capped = await logs(1000);
    expect(capped.lines.every((line) => line.length === 1000)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(capped))).toBeLessThan(800_000);
    expect(capped.lines.length).toBeGreaterThan(100);

    await rm(path);
    await symlink(join(etc, "nginx.conf"), path);
    await expect(logs()).rejects.toMatchObject({ code: "E_CONFLICT" });
  });

  it("keeps the end of long test output", async () => {
    await writeFile(join(confD, "user.conf"), "BROKEN warn.example.com");
    const noisy = createNginx({
      binaryDirs: [join(root, "sbin")],
      exec: async (file, args, options) => {
        const result = await exec(file, args, options);
        return args[0] === "-t"
          ? { ...result, stderr: `${"nginx: [warn] x\n".repeat(5000)}${result.stderr}` }
          : result;
      },
    });
    const { output } = (await noisy.run("test", {})) as { output: string };
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(16_384);
    expect(output).toContain("[emerg]");
  });

  it("reloads only a configuration that passes its test", async () => {
    expect(await nginx.run("reload", {})).toMatchObject({ status: "applied", reloaded: true });
    await writeFile(join(confD, "user.conf"), "BROKEN");
    server.calls = [];
    expect(await nginx.run("reload", {})).toMatchObject({
      status: "rejected",
      alreadyBroken: true,
    });
    expect(reloads()).toBe(0);
  });

  it.each([
    ["apply", { spec: { ...site(), slug: "../etc" }, expectedHash: null }],
    ["apply", { spec: site(), expectedHash: null, content: "server {}" }],
    ["read", { slug: "a/b" }],
    ["logs", { slug: "app", kind: "access", lines: 5000 }],
  ] as const)("refuses invalid %s parameters", async (operation, params) => {
    await expect(nginx.run(operation, params)).rejects.toMatchObject({ code: "E_INVALID_PARAMS" });
  });
});
