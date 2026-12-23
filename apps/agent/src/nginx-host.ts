// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { NginxError } from "./nginx-error.ts";
import { readPart } from "./nginx-fs.ts";
import { globPattern, httpIncludes, parseNginxFile, splitNginxDump } from "./nginx-parse.ts";
import { createExec, type ServiceExec, type ServiceExecResult } from "./service-exec.ts";
import { portOwner } from "./webroot.ts";

// The Nginx program on this machine: where it is, what it loads, whether it runs, and reloading it.

// Together these keep the longest change (read, test, reload, undo, test, reload) under the
// panel's 110 seconds.
const QUERY_TIMEOUT_MS = 5000;
const TEST_TIMEOUT_MS = 15_000;
const RELOAD_TIMEOUT_MS = 15_000;
const SETTLE_MS = 1000;
const OUTPUT_LIMIT = 4_000_000;
/** `nginx -T` prints every file it loads. */
const DUMP_LIMIT = 16_000_000;
const CONFIG_LIMIT = 1_048_576;

export const execNginx: ServiceExec = createExec({
  error: (code, message) => new NginxError(code, message),
  unavailable: (file) => `Could not run ${file}. Check that Nginx is installed correctly.`,
  overflow: "Nginx printed more than the agent can read. Check its configuration on the server.",
  timeout: (seconds) =>
    `Nginx did not answer within ${seconds} seconds. Check it on the server, then try again.`,
});

export interface NginxInstall {
  binary: string;
  version: string;
  confPath: string;
  prefix: string;
  /** Used when the main configuration file has no `pid` directive. */
  pidPath: string;
  /** Where managed site files go. */
  siteDir: string;
}

export interface NginxTest {
  ok: boolean;
  output: string;
}

export interface NginxLayout {
  test: NginxTest;
  /** The `nginx -T` output; `null` when the configuration fails its test. */
  dump: string | null;
  /** Whether enabled, and disabled, site files in `siteDir` are loaded. */
  loadsSites: boolean;
  loadsDisabled: boolean;
}

/** How a running Nginx is reloaded. `null` elsewhere means it is not running. */
export type NginxManager = "systemd" | "signal";

/** Signal 0 only asks whether the process exists; `comm` guards against a reused id. */
export async function isNginxProcess(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  const comm = await readFile(`/proc/${pid}/comm`, "utf8").catch(() => null);
  return comm === null || comm.trim() === "nginx";
}

const said = (result: ServiceExecResult): string => `${result.stderr}${result.stdout}`.trim();

export interface NginxHostOptions {
  exec: ServiceExec;
  binaryDirs: readonly string[];
  delay: (ms: number) => Promise<void>;
  isNginxProcess: (pid: number) => Promise<boolean>;
}

export function createNginxHost(options: NginxHostOptions) {
  const run = (file: string, args: string[], timeoutMs: number, maxBytes = OUTPUT_LIMIT) =>
    options.exec(file, args, { timeoutMs, maxBytes });

  /** Looked up on every request, so installing Nginx needs no agent restart. */
  function findBinary(): string | null {
    return options.binaryDirs.map((dir) => join(dir, "nginx")).find(existsSync) ?? null;
  }

  async function inspect(): Promise<NginxInstall | null> {
    const binary = findBinary();
    if (!binary) return null;
    const result = await run(binary, ["-V"], QUERY_TIMEOUT_MS);
    const output = said(result);
    const version = /nginx version: [^/\s]+\/([0-9.]+)/.exec(output)?.[1];
    if (result.code !== 0 || !version) {
      throw new NginxError(
        "E_EXTERNAL",
        `${binary} -V did not report a version. Check the Nginx installation on the server.`,
      );
    }
    const argument = (name: string): string | undefined =>
      new RegExp(`--${name}=(\\S+)`).exec(output)?.[1];
    const prefix = argument("prefix") ?? "/usr/local/nginx";
    const confPath = resolve(prefix, argument("conf-path") ?? "conf/nginx.conf");
    return {
      binary,
      version,
      confPath,
      prefix,
      pidPath: resolve(prefix, argument("pid-path") ?? "logs/nginx.pid"),
      siteDir: join(dirname(confPath), "conf.d"),
    };
  }

  async function test(install: NginxInstall): Promise<NginxTest> {
    const result = await run(install.binary, ["-t"], TEST_TIMEOUT_MS);
    return { ok: result.code === 0, output: said(result) };
  }

  const mainConfig = async (install: NginxInstall): Promise<string> =>
    readPart(install.confPath, CONFIG_LIMIT).then(
      (part) => part.bytes.toString("utf8"),
      () => "",
    );

  /** One `nginx -T` answers both whether the test passes and what gets loaded. */
  async function layout(install: NginxInstall): Promise<NginxLayout> {
    const result = await run(install.binary, ["-T"], TEST_TIMEOUT_MS, DUMP_LIMIT);
    const ok = result.code === 0;
    const dump = ok ? result.stdout : null;
    const files =
      dump === null
        ? new Map([[install.confPath, await mainConfig(install)]])
        : splitNginxDump(dump);
    const main = files.keys().next().value ?? install.confPath;
    const patterns = httpIncludes(files, main).map(globPattern);
    const loads = (name: string): boolean =>
      patterns.some((pattern) => pattern.test(join(install.siteDir, name)));
    return {
      test: { ok, output: result.stderr.trim() },
      dump,
      loadsSites: loads("unpanel-x.conf"),
      loadsDisabled: loads("unpanel-x.conf.disabled"),
    };
  }

  async function activeInSystemd(): Promise<boolean> {
    // No systemctl, or no systemd behind it, simply means systemd does not manage Nginx.
    return run("systemctl", ["is-active", "nginx"], QUERY_TIMEOUT_MS).then(
      (result) => result.code === 0,
      () => false,
    );
  }

  async function pidAlive(install: NginxInstall): Promise<boolean> {
    const directive = parseNginxFile(await mainConfig(install), install.confPath).find(
      (entry) => entry.name === "pid",
    );
    const path = resolve(install.prefix, directive?.args[0] ?? install.pidPath);
    const text = await readPart(path, 32).then(
      (part) => part.bytes.toString().trim(),
      () => "",
    );
    // `nginx -t` can leave an empty pid file behind.
    return /^[1-9]\d*$/.test(text) && options.isNginxProcess(Number(text));
  }

  async function manager(install: NginxInstall): Promise<NginxManager | null> {
    if (await activeInSystemd()) return "systemd";
    return (await pidAlive(install)) ? "signal" : null;
  }

  /**
   * The program that keeps a running Nginx from opening `port`, if any. `nginx -t` ignores a port
   * that is in use, and a reload that cannot open it only writes to the error log.
   */
  async function portTakenBy(port: number): Promise<string | null> {
    const output = await run("ss", ["-Hltnp", `sport = :${port}`], QUERY_TIMEOUT_MS).then(
      (result) => result.stdout,
      () => "",
    );
    if (/users:\(.*\("nginx",/.test(output)) return null;
    return portOwner(output, port);
  }

  /** Reloads and checks Nginx a second later. Returns what went wrong, or `null`. */
  async function reload(install: NginxInstall, by: NginxManager): Promise<string | null> {
    const result =
      by === "systemd"
        ? await run("systemctl", ["reload", "nginx"], RELOAD_TIMEOUT_MS)
        : await run(install.binary, ["-s", "reload"], RELOAD_TIMEOUT_MS);
    if (result.code !== 0)
      return said(result) || `The reload failed with exit code ${result.code}.`;
    await options.delay(SETTLE_MS);
    const running = by === "systemd" ? await activeInSystemd() : await pidAlive(install);
    return running ? null : "Nginx stopped after the reload.";
  }

  return { findBinary, inspect, test, layout, manager, portTakenBy, reload };
}
