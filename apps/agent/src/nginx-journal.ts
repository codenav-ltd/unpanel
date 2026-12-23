// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { makeFolder, readPart, replaceFile } from "./nginx-fs.ts";
import {
  readSiteFiles,
  restoreSiteFiles,
  sha256,
  type SiteFile,
  type SiteFiles,
} from "./nginx-site-files.ts";

// What a change is about to overwrite, on disk from just before the first write until the new
// files pass their test. If the agent dies in between, the next one puts the old files back:
// otherwise an untested file would wait in conf.d for Nginx's next start.

/** Two site files at their size limit, in base64, fit well inside. */
const JOURNAL_LIMIT = 2_097_152;

type StoredFile = Omit<SiteFile, "bytes"> & { bytes: string };
interface Entry {
  siteDir: string;
  slug: string;
  before: { enabled: StoredFile | null; disabled: StoredFile | null };
  /** The hash each name has once the change is written; `null` when the change deletes it. */
  after: { enabled: string | null; disabled: string | null };
}

const store = (file: SiteFile | null): StoredFile | null =>
  file && { ...file, bytes: file.bytes.toString("base64") };
const load = (file: StoredFile | null): SiteFile | null =>
  file && { ...file, bytes: Buffer.from(file.bytes, "base64") };
const hashOf = (file: SiteFile | null): string | null => file && sha256(file.bytes);

export function createNginxJournal(path: string) {
  async function open(
    siteDir: string,
    slug: string,
    before: SiteFiles,
    next: { enabled: boolean; bytes: Buffer } | null,
  ): Promise<void> {
    const hash = next && sha256(next.bytes);
    const entry: Entry = {
      siteDir,
      slug,
      before: { enabled: store(before.enabled), disabled: store(before.disabled) },
      after: {
        enabled: next?.enabled ? hash : null,
        disabled: next && !next.enabled ? hash : null,
      },
    };
    await makeFolder(dirname(path), 0o700);
    await replaceFile(path, { bytes: Buffer.from(JSON.stringify(entry)), mode: 0o600 });
  }

  const close = (): Promise<void> => rm(path, { force: true });

  /**
   * Finishes what a dead agent left. Returns the slug whose files were put back, or `null`.
   * Files someone has changed since are theirs, and stay.
   */
  async function recover(): Promise<string | null> {
    let entry: Entry;
    try {
      entry = JSON.parse((await readPart(path, JOURNAL_LIMIT)).bytes.toString("utf8")) as Entry;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      // The journal is written in one step, so an unreadable one is not ours to act on.
      await close();
      return null;
    }
    const before = { enabled: load(entry.before.enabled), disabled: load(entry.before.disabled) };
    const now = await readSiteFiles(entry.siteDir, entry.slug);
    const ours = (["enabled", "disabled"] as const).every((name) =>
      [hashOf(before[name]), entry.after[name]].includes(hashOf(now[name])),
    );
    if (ours) await restoreSiteFiles(entry.siteDir, entry.slug, before);
    await close();
    return ours ? entry.slug : null;
  }

  return { open, close, recover };
}
