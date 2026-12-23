// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { X509Certificate } from "node:crypto";
import { lstat, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { NginxCertificate, NginxOtherSite } from "@unpanel/protocol";
import { NginxError } from "./nginx-error.ts";
import { readPart } from "./nginx-fs.ts";
import { parseNginxDump } from "./nginx-parse.ts";

// What the page shows but never changes: other server blocks, certificates and logs.
// Every list is bounded so that a reply fits in one 1 MiB frame.

const OTHER_SITES_LIMIT = 500;
const CERTIFICATES_LIMIT = 500;
const CERTIFICATE_LIMIT = 262_144;
const LOG_TAIL_BYTES = 524_288;
const LOG_LINE_CHARS = 8192;
const LOG_REPLY_BYTES = 786_432;

/** `server` blocks inside `http {}` that come from files other than `owned`. */
export function otherSites(dump: string, owned: ReadonlySet<string>): NginxOtherSite[] {
  return parseNginxDump(dump)
    .filter((directive) => directive.name === "http")
    .flatMap((http) => http.block ?? [])
    .filter((server) => server.name === "server" && server.block)
    .filter((server) => !owned.has(resolve(server.file)))
    .slice(0, OTHER_SITES_LIMIT)
    .map((server) => {
      const all = (name: string) => (server.block ?? []).filter((entry) => entry.name === name);
      return {
        serverNames: all("server_name").flatMap((entry) => entry.args),
        listen: all("listen").map((entry) => entry.args.join(" ")),
        file: server.file,
        line: server.line,
      };
    });
}

async function certificateIn(folder: string): Promise<NginxCertificate | null> {
  const certificate = join(folder, "fullchain.pem");
  const key = join(folder, "privkey.pem");
  try {
    // Only that the key is there; its contents are never read.
    if (!(await stat(key)).isFile()) return null;
    // The first certificate of a full chain is the site's own.
    const parsed = new X509Certificate((await readPart(certificate, CERTIFICATE_LIMIT)).bytes);
    const names = (parsed.subjectAltName ?? "")
      .split(", ")
      .flatMap((entry) => /^(?:DNS|IP Address):(.+)$/.exec(entry)?.[1] ?? []);
    return { certificate, key, names, expiresAt: Date.parse(parsed.validTo) };
  } catch {
    return null;
  }
}

/** Certificate and key pairs in folders such as `/etc/letsencrypt/live/<name>/`. */
export async function listCertificates(roots: readonly string[]): Promise<NginxCertificate[]> {
  const found: NginxCertificate[] = [];
  for (const root of roots) {
    const names = await readdir(root).catch(() => []);
    for (const name of names.sort()) {
      if (found.length === CERTIFICATES_LIMIT) return found;
      // A site cannot refer to a path with other characters.
      if (!/^[A-Za-z0-9_@+.-]+$/.test(name)) continue;
      const certificate = await certificateIn(join(root, name));
      if (certificate) found.push(certificate);
    }
  }
  return found;
}

/** The last `count` lines of a log, newest last. */
export async function tailLog(
  path: string,
  count: number,
): Promise<{ lines: string[]; missing: boolean }> {
  try {
    if (!(await lstat(path)).isFile()) {
      throw new NginxError(
        "E_CONFLICT",
        `${path} is a link or a folder, not a log file. Check it on the server.`,
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { lines: [], missing: true };
    throw error;
  }
  const { bytes, size } = await readPart(path, LOG_TAIL_BYTES, { tail: true, noFollow: true });
  const all = bytes.toString("utf8").split("\n");
  if (all.at(-1) === "") all.pop();
  // Reading from the middle usually starts inside a line.
  if (size > bytes.length && all.length > 1) all.shift();

  const lines: string[] = [];
  let used = 0;
  for (const line of all.slice(-count).reverse()) {
    const cut = line.slice(0, LOG_LINE_CHARS);
    // Measured as sent: escaping can make control characters six times longer.
    used += Buffer.byteLength(JSON.stringify(cut)) + 1;
    if (used > LOG_REPLY_BYTES) break;
    lines.push(cut);
  }
  return { lines: lines.reverse(), missing: false };
}
