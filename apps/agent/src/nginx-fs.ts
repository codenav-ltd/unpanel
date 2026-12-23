// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, mkdir, open, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export interface FilePart {
  bytes: Buffer;
  /** The whole file's size, which may exceed what was read. */
  size: number;
  mode: number;
  uid: number;
  gid: number;
  mtimeMs: number;
}

/** Reads at most `limit` bytes of a regular file, from its start or from its end. */
export async function readPart(
  path: string,
  limit: number,
  options: { tail?: boolean; noFollow?: boolean } = {},
): Promise<FilePart> {
  // Non-blocking, so that a pipe put where a file belongs cannot hang the agent.
  const flags = constants.O_RDONLY | constants.O_NONBLOCK;
  const handle = await open(path, flags | (options.noFollow ? constants.O_NOFOLLOW : 0));
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error(`${path} is not a regular file`);
    const from = options.tail ? Math.max(0, stats.size - limit) : 0;
    const buffer = Buffer.alloc(Math.min(limit, stats.size));
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        length,
        buffer.length - length,
        from + length,
      );
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return {
      bytes: buffer.subarray(0, length),
      size: stats.size,
      mode: stats.mode & 0o7777,
      uid: stats.uid,
      gid: stats.gid,
      mtimeMs: stats.mtimeMs,
    };
  } finally {
    await handle.close();
  }
}

/**
 * Puts a file in place in one step. The temporary name starts with a dot and ends in `.tmp`,
 * so no include pattern picks up a half-written file.
 */
export async function replaceFile(
  path: string,
  file: { bytes: Buffer; mode: number; uid?: number; gid?: number; mtimeMs?: number },
): Promise<void> {
  const temporary = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(file.bytes);
      const { uid, gid } = await handle.stat();
      const owner = { uid: file.uid ?? uid, gid: file.gid ?? gid };
      // Before the mode, because changing the owner can clear mode bits.
      if (owner.uid !== uid || owner.gid !== gid) await handle.chown(owner.uid, owner.gid);
      await handle.chmod(file.mode);
      if (file.mtimeMs !== undefined) {
        const seconds = file.mtimeMs / 1000;
        await handle.utimes(seconds, seconds);
      }
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Creates a folder and its missing parents with exactly `mode`, whatever the umask. Folders
 * that already exist are left alone: changing their mode could follow a planted symlink.
 */
export async function makeFolder(path: string, mode: number): Promise<void> {
  const first = await mkdir(path, { recursive: true, mode });
  if (first === undefined) return;
  for (let folder = path; ; folder = dirname(folder)) {
    await chmod(folder, mode);
    if (folder === first) return;
  }
}
