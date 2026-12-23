// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { createHash } from "node:crypto";
import { lstat, readdir, rm, writeFile, chmod } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  nginxSiteSpec,
  nginxSlug,
  renderNginxSite,
  type NginxManagedSite,
  type NginxSiteSpec,
} from "@unpanel/protocol";
import { NginxError } from "./nginx-error.ts";
import { makeFolder, readPart, replaceFile } from "./nginx-fs.ts";

// The files Unpanel owns: `unpanel-<slug>.conf` (or `.conf.disabled`), their header and backups.
// See modules/nginx.md §0.1.

/** Far above any rendered site, and the largest text `nginx.read` can return. */
export const SITE_FILE_LIMIT = 262_144;
const BACKUPS_KEPT = 20;

const BANNER =
  "# Managed by Unpanel. Edits made here are detected, and replaced when the site is next saved.";
const DESCRIPTION = "# unpanel-site: ";
const CHECKSUM = "# unpanel-sha256: ";

export interface SiteFile {
  path: string;
  enabled: boolean;
  bytes: Buffer;
  mode: number;
  uid: number;
  gid: number;
  mtimeMs: number;
}

/** A slug's two possible files. Normally at most one exists. */
export interface SiteFiles {
  enabled: SiteFile | null;
  disabled: SiteFile | null;
}

export const sha256 = (data: Buffer | string): string =>
  createHash("sha256").update(data).digest("hex");

export const sitePath = (siteDir: string, slug: string, enabled: boolean): string =>
  join(siteDir, `unpanel-${slug}.conf${enabled ? "" : ".disabled"}`);

/** The file that stands for the site: the loaded one when both names exist. */
export const currentFile = (files: SiteFiles): SiteFile | null => files.enabled ?? files.disabled;

export function composeSiteFile(spec: NginxSiteSpec, nginxVersion: string): Buffer {
  const description = `${DESCRIPTION}${JSON.stringify(spec)}`;
  const body = renderNginxSite(spec, nginxVersion);
  return Buffer.from(
    `${BANNER}\n${description}\n${CHECKSUM}${checksumOf(description, body)}\n${body}`,
  );
}

/** Covers the description too: an edit to it alone would otherwise be applied unannounced. */
const checksumOf = (description: string, body: string): string => sha256(`${description}\n${body}`);

/** Reads the header back. The file name, not the header, says which site and whether it is on. */
export function describeSiteFile(
  file: SiteFile,
  slug: string,
): { spec: NginxSiteSpec | null; modified: boolean } {
  const [, description = "", checksum = "", ...body] = file.bytes.toString("utf8").split("\n");
  const modified = checksum.trim() !== `${CHECKSUM}${checksumOf(description, body.join("\n"))}`;
  if (!description.startsWith(DESCRIPTION)) return { spec: null, modified };
  let value: unknown;
  try {
    value = JSON.parse(description.slice(DESCRIPTION.length));
  } catch {
    return { spec: null, modified };
  }
  const parsed = nginxSiteSpec.safeParse(value);
  const spec =
    parsed.success && parsed.data.slug === slug ? { ...parsed.data, enabled: file.enabled } : null;
  return { spec, modified };
}

/** `null` when absent. Anything but a small regular file is refused, and never followed. */
async function readSiteFile(path: string, enabled: boolean): Promise<SiteFile | null> {
  let stats;
  try {
    stats = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (!stats.isFile()) {
    throw new NginxError(
      "E_PRECONDITION",
      `${path} is a link or a folder, not a file Unpanel wrote. Remove it on the server, then try again.`,
    );
  }
  if (stats.size > SITE_FILE_LIMIT) {
    throw new NginxError(
      "E_PRECONDITION",
      `${path} is larger than anything Unpanel writes. Move it away on the server, then try again.`,
    );
  }
  const part = await readPart(path, SITE_FILE_LIMIT, { noFollow: true });
  const { bytes, mode, uid, gid, mtimeMs } = part;
  return { path, enabled, bytes, mode, uid, gid, mtimeMs };
}

export async function readSiteFiles(siteDir: string, slug: string): Promise<SiteFiles> {
  const [enabled, disabled] = await Promise.all([
    readSiteFile(sitePath(siteDir, slug, true), true),
    readSiteFile(sitePath(siteDir, slug, false), false),
  ]);
  return { enabled, disabled };
}

async function folderNames(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * Every managed site in `siteDir`, by slug. A link or oversized file under a managed name is
 * left out, so that it shows among the other sites instead.
 */
export async function listSites(siteDir: string): Promise<NginxManagedSite[]> {
  const slugs = new Set<string>();
  for (const name of await folderNames(siteDir)) {
    const slug = /^unpanel-(.+?)\.conf(?:\.disabled)?$/.exec(name)?.[1];
    if (slug && nginxSlug.safeParse(slug).success) slugs.add(slug);
  }
  const sites: NginxManagedSite[] = [];
  for (const slug of [...slugs].sort()) {
    let file: SiteFile | null;
    try {
      file = currentFile(await readSiteFiles(siteDir, slug));
    } catch (error) {
      if (error instanceof NginxError) continue;
      throw error;
    }
    if (!file) continue;
    sites.push({
      slug,
      file: file.path,
      hash: sha256(file.bytes),
      enabled: file.enabled,
      ...describeSiteFile(file, slug),
      updatedAt: Math.round(file.mtimeMs),
    });
  }
  return sites;
}

/** Writes the new file, if any, and removes the site's other name. */
export async function writeSiteFiles(
  siteDir: string,
  slug: string,
  next: { enabled: boolean; bytes: Buffer } | null,
): Promise<void> {
  if (next) {
    const path = sitePath(siteDir, slug, next.enabled);
    await replaceFile(path, { bytes: next.bytes, mode: 0o644 });
  }
  for (const enabled of [true, false]) {
    if (next?.enabled !== enabled) await rm(sitePath(siteDir, slug, enabled), { force: true });
  }
}

/** Puts both names back exactly as they were: bytes, owner, mode, time and whether they exist. */
export async function restoreSiteFiles(
  siteDir: string,
  slug: string,
  before: SiteFiles,
): Promise<void> {
  for (const file of [before.enabled, before.disabled]) {
    if (file) await replaceFile(file.path, file);
  }
  if (!before.enabled) await rm(sitePath(siteDir, slug, true), { force: true });
  if (!before.disabled) await rm(sitePath(siteDir, slug, false), { force: true });
}

/** Copies the current files into `folder`, keeps the newest 20, and returns the new copies. */
export async function backUpSiteFiles(
  folder: string,
  files: SiteFiles,
  now: number,
): Promise<string[]> {
  const present = [files.disabled, files.enabled].filter((file) => file !== null);
  if (present.length === 0) return [];
  await makeFolder(folder, 0o700);
  // A running number comes first, so the order holds even if the clock is moved.
  const numbered = /^\d{8}-/;
  const kept = (await folderNames(folder)).filter((name) => numbered.test(name)).sort();
  let sequence = Number.parseInt(kept.at(-1) ?? "0", 10);
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  const written: string[] = [];
  for (const file of present) {
    sequence += 1;
    const name = `${String(sequence).padStart(8, "0")}-${stamp}-${basename(file.path)}`;
    const path = join(folder, name);
    await writeFile(path, file.bytes, { flag: "wx", mode: 0o600 });
    await chmod(path, 0o600);
    kept.push(name);
    written.push(path);
  }
  for (const name of kept.slice(0, -BACKUPS_KEPT)) await rm(join(folder, name), { force: true });
  return written;
}
