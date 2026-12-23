// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { product } from "@unpanel/shared";
import {
  NGINX_ACME_ROOT,
  nginxMethods,
  type NginxChangeResult,
  type NginxOperation,
  type NginxSiteSpec,
  type NginxStatus,
} from "@unpanel/protocol";
import { filesPolicy } from "./files.ts";
import { NginxError } from "./nginx-error.ts";
import { makeFolder } from "./nginx-fs.ts";
import {
  createNginxHost,
  execNginx,
  isNginxProcess,
  type NginxInstall,
  type NginxLayout,
  type NginxManager,
} from "./nginx-host.ts";
import { createNginxJournal } from "./nginx-journal.ts";
import { listCertificates, otherSites, tailLog } from "./nginx-reads.ts";
import {
  backUpSiteFiles,
  composeSiteFile,
  currentFile,
  describeSiteFile,
  listSites,
  readSiteFiles,
  restoreSiteFiles,
  sha256,
  sitePath,
  writeSiteFiles,
  type SiteFiles,
} from "./nginx-site-files.ts";
import type { ServiceExec } from "./service-exec.ts";
import { BINARY_DIRS } from "./webroot.ts";

export { NginxError } from "./nginx-error.ts";

/** Folders Nginx must not serve, on top of the ones Files cannot reach. */
const SYSTEM_FOLDERS = ["/etc", "/root", "/proc", "/sys", "/dev", "/boot"];
const OUTPUT_BYTES = 16_384;

export interface NginxPaths {
  backups: string;
  acmeRoot: string;
  logs: string;
  /** Folders holding one `<name>/{fullchain,privkey}.pem` per certificate. */
  certificates: readonly string[];
  selinuxEnforce: string;
  ipv6Addresses: string;
}

const defaultPaths: NginxPaths = {
  backups: `${product.paths.agentLib}/backups/nginx`,
  acmeRoot: NGINX_ACME_ROOT,
  logs: "/var/log/nginx",
  certificates: ["/etc/letsencrypt/live", `${product.paths.agentEtc}/certs`],
  selinuxEnforce: "/sys/fs/selinux/enforce",
  ipv6Addresses: "/proc/net/if_inet6",
};

export interface NginxOptions {
  exec?: ServiceExec;
  binaryDirs?: readonly string[];
  paths?: Partial<NginxPaths>;
  /** Real paths that cannot be a static root, nor anything below them. */
  deny?: readonly string[];
  /** Real paths a static root must be in or below, as in Files; `null` allows any other folder. */
  staticRoots?: readonly string[] | null;
  isNginxProcess?: (pid: number) => Promise<boolean>;
  delay?: (ms: number) => Promise<void>;
  now?: () => number;
}

const canonical = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/** The end of what Nginx printed: the error comes after any number of warnings. */
function tail(output: string): string {
  const bytes = Buffer.from(output);
  if (bytes.length <= OUTPUT_BYTES) return output;
  const end = bytes.subarray(bytes.length - OUTPUT_BYTES + 4).toString("utf8");
  return `…\n${end.slice(end.indexOf("\n") + 1)}`;
}

function warningsIn(output: string): string[] {
  const warnings: string[] = [];
  let bytes = 0;
  for (const line of new Set(output.split("\n").filter((text) => text.includes("[warn]")))) {
    bytes += Buffer.byteLength(line);
    if (bytes > OUTPUT_BYTES) break;
    warnings.push(line);
  }
  return warnings;
}

const sameFiles = (a: SiteFiles, b: SiteFiles): boolean =>
  (["enabled", "disabled"] as const).every((name) => {
    const [left, right] = [a[name], b[name]];
    return left && right ? left.bytes.equals(right.bytes) : left === right;
  });

const readFlag = (path: string): Promise<string> =>
  readFile(path, "utf8").then(
    (text) => text.trim(),
    () => "",
  );

export function createNginx(options: NginxOptions = {}) {
  const paths = { ...defaultPaths, ...options.paths };
  const deny = [
    ...(options.deny ?? filesPolicy().deny),
    ...SYSTEM_FOLDERS,
    ...SYSTEM_FOLDERS.map(canonical),
  ];
  const staticRoots = options.staticRoots ?? null;
  const now = options.now ?? Date.now;
  const journal = createNginxJournal(join(paths.backups, ".change-in-progress.json"));
  const host = createNginxHost({
    exec: options.exec ?? execNginx,
    binaryDirs: options.binaryDirs ?? BINARY_DIRS,
    delay: options.delay ?? ((ms) => sleep(ms)),
    isNginxProcess: options.isNginxProcess ?? isNginxProcess,
  });
  let changing = false;
  let recovery: Promise<void> | null = null;

  const notInstalled = (): NginxError =>
    new NginxError(
      "E_CAPABILITY_MISSING",
      "Nginx is not installed on this server. Install it, then try again.",
    );

  async function installed(): Promise<NginxInstall> {
    const install = await host.inspect();
    if (!install) throw notInstalled();
    return install;
  }

  function requireBinary(): void {
    if (!host.findBinary()) throw notInstalled();
  }

  async function exclusively<T>(work: () => Promise<T>): Promise<T> {
    if (changing) {
      throw new NginxError(
        "E_BUSY",
        "Another Nginx change is running on this server. Try again in a moment.",
      );
    }
    changing = true;
    try {
      return await work();
    } finally {
      changing = false;
    }
  }

  const gone = (): NginxError =>
    new NginxError("E_NOT_FOUND", "This site no longer exists on this server. Reload the list.");

  const changed = (path: string): NginxError =>
    new NginxError(
      "E_CONFLICT",
      `${path} changed since you opened it. Reload the site, then make your change again.`,
    );

  async function status(): Promise<NginxStatus> {
    const install = await host.inspect();
    if (!install) return { installed: false };
    const [layout, manager, selinux, ipv6] = await Promise.all([
      host.layout(install),
      host.manager(install),
      readFlag(paths.selinuxEnforce),
      readFlag(paths.ipv6Addresses),
    ]);
    return {
      installed: true,
      version: install.version,
      running: manager !== null,
      confPath: install.confPath,
      siteDir: install.siteDir,
      loadsSites: layout.loadsSites,
      ipv6: ipv6 !== "",
      selinux: selinux === "1",
      test: { ok: layout.test.ok, output: tail(layout.test.output) },
    };
  }

  async function sites() {
    const install = await installed();
    const [managed, { dump }] = await Promise.all([
      listSites(install.siteDir),
      host.layout(install),
    ]);
    const owned = new Set(managed.map((site) => site.file));
    return {
      managed,
      other: dump === null ? [] : otherSites(dump, owned),
      otherKnown: dump !== null,
    };
  }

  async function read(slug: string) {
    const install = await installed();
    const file = currentFile(await readSiteFiles(install.siteDir, slug));
    if (!file) throw gone();
    return { text: file.bytes.toString("utf8") };
  }

  function checkLoaded(spec: NginxSiteSpec, install: NginxInstall, layout: NginxLayout): void {
    const { siteDir, confPath } = install;
    // A site being switched off loses nothing when Nginx does not load it.
    if (spec.enabled && !layout.loadsSites) {
      throw new NginxError(
        "E_PRECONDITION",
        `Nginx does not load ${siteDir}, so a site saved there would never be served. Add "include ${siteDir}/*.conf;" inside the http block of ${confPath}, then try again.`,
      );
    }
    if (!spec.enabled && layout.loadsDisabled) {
      throw new NginxError(
        "E_PRECONDITION",
        `Nginx loads every file in ${siteDir}, so a disabled site would still be served. Change the include to ${siteDir}/*.conf, or remove the site instead.`,
      );
    }
  }

  function checkAllowed(path: string): void {
    const base = path === "/" ? "/" : `${path}/`;
    if (
      deny.some((root) => path === root || path.startsWith(`${root}/`) || root.startsWith(base))
    ) {
      throw new NginxError(
        "E_PRECONDITION",
        `${path} cannot be served: it is, or contains, a system or Unpanel folder. Choose the site's own folder.`,
      );
    }
  }

  /** A server that limits Files limits what a site can publish to visitors the same way. */
  function checkReachable(path: string): void {
    if (staticRoots === null) return;
    if (staticRoots.some((root) => root === "/" || path === root || path.startsWith(`${root}/`)))
      return;
    throw new NginxError(
      "E_PRECONDITION",
      staticRoots.length
        ? `${path} is outside the folders this server allows in UNPANEL_FILES_ALLOW, so it cannot be served. Choose a folder inside them.`
        : "Files is turned off on this server (UNPANEL_FILES), so Unpanel cannot serve its folders.",
    );
  }

  /**
   * The folder and certificate a site needs. A site being saved as disabled may lack them,
   * so that one whose files have vanished can still be switched off.
   */
  async function checkFiles(spec: NginxSiteSpec): Promise<void> {
    if (spec.target.kind === "static") {
      const { root } = spec.target;
      checkAllowed(resolve(root));
      const real = await realpath(root).catch(() => null);
      if (real !== null) checkAllowed(real);
      const isFolder =
        real !== null &&
        (await stat(real).then(
          (stats) => stats.isDirectory(),
          () => false,
        ));
      if (spec.enabled && !isFolder) {
        throw new NginxError(
          "E_PRECONDITION",
          `${root} is not a folder on this server. Create it, or choose another one.`,
        );
      }
      if (spec.enabled && real !== null) checkReachable(real);
    }
    if (!spec.enabled || !spec.tls) return;
    for (const path of [spec.tls.certificate, spec.tls.key]) {
      const isFile = await stat(path).then(
        (stats) => stats.isFile(),
        () => false,
      );
      if (!isFile) {
        throw new NginxError(
          "E_PRECONDITION",
          `${path} is missing on this server. Choose another certificate, or issue it again.`,
        );
      }
    }
  }

  async function checkPorts(spec: NginxSiteSpec, install: NginxInstall): Promise<void> {
    if (!spec.enabled || !(await host.manager(install))) return;
    for (const port of spec.tls ? [80, 443] : [80]) {
      const program = await host.portTakenBy(port);
      if (program) {
        throw new NginxError(
          "E_PRECONDITION",
          `Port ${port} is in use by ${program}, so Nginx cannot serve this site. Stop ${program} or move it to another port, then try again.`,
        );
      }
    }
  }

  function checkExpected(
    files: SiteFiles,
    slug: string,
    siteDir: string,
    expectedHash: string | null,
  ): void {
    const file = currentFile(files);
    if (expectedHash === null) {
      if (file) {
        throw new NginxError(
          "E_CONFLICT",
          `A site named ${slug} already exists on this server. Choose another name.`,
        );
      }
      return;
    }
    if (!file) throw gone();
    if (sha256(file.bytes) !== expectedHash) throw changed(sitePath(siteDir, slug, file.enabled));
  }

  async function prepareFolders(siteDir: string): Promise<void> {
    await makeFolder(siteDir, 0o755);
    await makeFolder(paths.acmeRoot, 0o755);
    if (!(await lstat(paths.acmeRoot)).isDirectory()) {
      throw new NginxError(
        "E_PRECONDITION",
        `${paths.acmeRoot} is a link, not a folder. Remove it on the server, then try again.`,
      );
    }
  }

  /**
   * Puts the site's files in their new state, tests and reloads. Anything that fails after the
   * first write puts the previous files back, with one exception: when the configuration fails
   * with and without the change, taking a site out of use is kept. Two sites with the same
   * fault would otherwise each keep the other from being switched off.
   */
  async function change(
    install: NginxInstall,
    slug: string,
    before: SiteFiles,
    next: { enabled: boolean; bytes: Buffer } | null,
  ): Promise<NginxChangeResult> {
    const { siteDir } = install;
    const manager: NginxManager | null = await host.manager(install);
    const copies = await backUpSiteFiles(join(paths.backups, slug), before, now()).catch(
      (error: unknown) => {
        throw new NginxError(
          "E_EXTERNAL",
          `Could not back up the current file, so nothing was changed: ${(error as Error).message}.`,
        );
      },
    );

    // Asking systemd and copying took a moment, in which someone may have saved the file.
    if (!sameFiles(before, await readSiteFiles(siteDir, slug)))
      throw changed(sitePath(siteDir, slug, currentFile(before)?.enabled ?? true));

    async function putBack(): Promise<void> {
      try {
        await restoreSiteFiles(siteDir, slug, before);
        await journal.close();
      } catch (error) {
        const advice = copies.length
          ? `Copy ${copies.join(" and ")} back into ${siteDir}`
          : `Delete ${sitePath(siteDir, slug, next?.enabled ?? true)}`;
        throw new NginxError(
          "E_EXTERNAL",
          `The change failed, and the previous files could not be put back: ${(error as Error).message}. ${advice} on the server, then run nginx -t.`,
        );
      }
    }

    let reloadTried = false;
    let failure: { stage: "test" | "reload"; output: string };
    const hash = next ? sha256(next.bytes) : null;
    try {
      await journal.open(siteDir, slug, before, next);
      await writeSiteFiles(siteDir, slug, next);
      const test = await host.test(install);
      if (!test.ok) failure = { stage: "test", output: test.output };
      else {
        await journal.close();
        let problem: string | null = null;
        if (manager) {
          reloadTried = true;
          problem = await host.reload(install, manager);
        }
        if (problem === null) {
          return {
            status: "applied",
            hash,
            reloaded: manager !== null,
            warnings: warningsIn(test.output),
          };
        }
        failure = { stage: "reload", output: problem };
      }
    } catch (error) {
      await putBack();
      if (reloadTried && manager) await host.reload(install, manager).catch(() => undefined);
      const [code, reason] =
        error instanceof NginxError
          ? [error.code, error.message]
          : ([
              "E_EXTERNAL",
              `The change could not be completed on this server: ${(error as Error).message}.`,
            ] as const);
      throw new NginxError(code, `${reason} The previous files are back in place.`);
    }

    await putBack();
    if (failure.stage === "test") {
      const again = await host.test(install);
      if (again.ok || next?.enabled)
        return { status: "rejected", output: tail(failure.output), alreadyBroken: !again.ok };
      try {
        await writeSiteFiles(siteDir, slug, next);
      } catch (error) {
        await putBack();
        throw new NginxError(
          "E_EXTERNAL",
          `The change could not be completed on this server: ${(error as Error).message}. The previous files are back in place.`,
        );
      }
      return {
        status: "applied",
        hash,
        reloaded: false,
        warnings: [],
        stillFailing: tail(failure.output),
      };
    }
    const again = manager ? await host.reload(install, manager) : null;
    const output =
      again === null
        ? failure.output
        : `${failure.output}\nThe previous files are back, but reloading them failed too: ${again}\nCheck that Nginx is running on the server.`;
    return { status: "rejected", output: tail(output), alreadyBroken: false };
  }

  const apply = (spec: NginxSiteSpec, expectedHash: string | null): Promise<NginxChangeResult> =>
    exclusively(async () => {
      const install = await installed();
      checkLoaded(spec, install, await host.layout(install));
      await checkFiles(spec);
      const before = await readSiteFiles(install.siteDir, spec.slug);
      checkExpected(before, spec.slug, install.siteDir, expectedHash);
      const file = currentFile(before);
      if (file && !describeSiteFile(file, spec.slug).spec) {
        throw new NginxError(
          "E_PRECONDITION",
          `${file.path} has no readable Unpanel description, so it cannot be edited. Remove the site, then create it again.`,
        );
      }
      await checkPorts(spec, install);
      await prepareFolders(install.siteDir);
      const bytes = composeSiteFile(spec, install.version);
      return change(install, spec.slug, before, { enabled: spec.enabled, bytes });
    });

  const remove = (slug: string, expectedHash: string): Promise<NginxChangeResult> =>
    exclusively(async () => {
      const install = await installed();
      const before = await readSiteFiles(install.siteDir, slug);
      checkExpected(before, slug, install.siteDir, expectedHash);
      return change(install, slug, before, null);
    });

  const reload = (): Promise<NginxChangeResult> =>
    exclusively(async () => {
      const install = await installed();
      const test = await host.test(install);
      if (!test.ok) return { status: "rejected", output: tail(test.output), alreadyBroken: true };
      const manager = await host.manager(install);
      const problem = manager ? await host.reload(install, manager) : null;
      if (problem !== null)
        return { status: "rejected", output: tail(problem), alreadyBroken: false };
      return {
        status: "applied",
        hash: null,
        reloaded: manager !== null,
        warnings: warningsIn(test.output),
      };
    });

  /**
   * Puts back the files of a change the previous agent did not live to test. Runs once: at
   * start, or before the first request.
   */
  function recover(): Promise<void> {
    recovery ??= journal.recover().then(
      (slug) => {
        if (slug)
          process.stderr.write(`nginx: put back site ${slug} after an interrupted change\n`);
      },
      (error: unknown) => {
        process.stderr.write(
          `nginx: could not undo an interrupted change: ${(error as Error).message}\n`,
        );
      },
    );
    return recovery;
  }

  async function run(operation: NginxOperation, params: unknown): Promise<unknown> {
    await recover();
    switch (operation) {
      case "status":
        input("status", params);
        return status();
      case "sites":
        input("sites", params);
        return sites();
      case "read":
        return read(input("read", params).slug);
      case "certificates":
        input("certificates", params);
        requireBinary();
        return { certificates: await listCertificates(paths.certificates) };
      case "logs": {
        const p = input("logs", params);
        requireBinary();
        return tailLog(join(paths.logs, `unpanel-${p.slug}.${p.kind}.log`), p.lines);
      }
      case "test": {
        input("test", params);
        const result = await host.test(await installed());
        return { ok: result.ok, output: tail(result.output) };
      }
      case "apply": {
        const p = input("apply", params);
        return apply(p.spec, p.expectedHash);
      }
      case "remove": {
        const p = input("remove", params);
        return remove(p.slug, p.expectedHash);
      }
      case "reload":
        input("reload", params);
        return reload();
    }
  }

  return { run, recover };
}

type Input<O extends NginxOperation> = ReturnType<(typeof nginxMethods)[O]["params"]["parse"]>;

/** Validates request parameters with the protocol schema. */
function input<O extends NginxOperation>(operation: O, params: unknown): Input<O> {
  const parsed = nginxMethods[operation].params.safeParse(params);
  if (!parsed.success) {
    throw new NginxError(
      "E_INVALID_PARAMS",
      parsed.error.issues[0]?.message ?? "The request is not valid.",
    );
  }
  return parsed.data as Input<O>;
}
