// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import { dirname, resolve } from "node:path";

// Reads Nginx configuration: single files and whole `nginx -T` dumps.

export interface Directive {
  name: string;
  args: string[];
  file: string;
  line: number;
  block?: Directive[];
}

/** Splits `nginx -T` output into file contents, keyed by path, in dump order. */
export function splitNginxDump(dump: string): Map<string, string> {
  const files = new Map<string, string>();
  const marker = /^# configuration file (.+):$/gm;
  const starts = [...dump.matchAll(marker)];
  starts.forEach((match, index) => {
    const from = (match.index ?? 0) + match[0].length + 1;
    const to = starts[index + 1]?.index ?? dump.length;
    files.set(match[1] ?? "", dump.slice(from, to));
  });
  return files;
}

export function parseNginxFile(text: string, file: string): Directive[] {
  let at = 0;
  let line = 1;
  /** `symbol`: a bare `{`, `}` or `;`. The same characters in quotes are text. */
  const word = (): { value: string; line: number; symbol: boolean } | null => {
    while (at < text.length) {
      const char = text[at];
      if (char === "\n") line += 1;
      if (char === "#") {
        while (at < text.length && text[at] !== "\n") at += 1;
        continue;
      }
      if (!/\s/.test(char ?? "")) break;
      at += 1;
    }
    if (at >= text.length) return null;
    const start = line;
    const char = text[at] ?? "";
    if (char === "{" || char === "}" || char === ";") {
      at += 1;
      return { value: char, line: start, symbol: true };
    }
    let value = "";
    if (char === '"' || char === "'") {
      at += 1;
      while (at < text.length && text[at] !== char) {
        if (text[at] === "\\" && at + 1 < text.length) at += 1;
        if (text[at] === "\n") line += 1;
        value += text[at];
        at += 1;
      }
      at += 1;
      return { value, line: start, symbol: false };
    }
    while (at < text.length && !/[\s;{}]/.test(text[at] ?? "")) {
      // `${var}` keeps its braces inside the word.
      if (text[at] === "$" && text[at + 1] === "{") {
        const close = text.indexOf("}", at);
        if (close >= 0) {
          value += text.slice(at, close + 1);
          at = close + 1;
          continue;
        }
      }
      value += text[at];
      at += 1;
    }
    return { value, line: start, symbol: false };
  };
  const block = (): Directive[] => {
    const directives: Directive[] = [];
    let current: Directive | null = null;
    for (let token = word(); token; token = word()) {
      const symbol = token.symbol ? token.value : null;
      if (symbol === "}") return directives;
      if (!current) {
        current = { name: token.value, args: [], file, line: token.line };
        continue;
      }
      if (symbol === ";") {
        directives.push(current);
        current = null;
      } else if (symbol === "{") {
        current.block = block();
        directives.push(current);
        current = null;
      } else current.args.push(token.value);
    }
    return directives;
  };
  return block();
}

export function globPattern(pattern: string): RegExp {
  const source = pattern
    .split("")
    .map((char) =>
      char === "*"
        ? "[^/]*"
        : char === "?"
          ? "[^/]"
          : /[\\^$.|+(){}[\]]/.test(char)
            ? `\\${char}`
            : char,
    )
    .join("");
  return new RegExp(`^${source}$`);
}

/** Parses a whole `nginx -T` dump, inlining `include` the way nginx does. */
export function parseNginxDump(dump: string): Directive[] {
  const files = splitNginxDump(dump);
  const main = [...files.keys()][0];
  if (!main) return [];
  const prefix = dirname(main);
  const expand = (directives: Directive[], depth: number): Directive[] =>
    directives.flatMap((directive) => {
      if (directive.name === "include" && directive.args[0]) {
        if (depth > 10) return [];
        const target = resolve(prefix, directive.args[0]);
        const pattern = globPattern(target);
        return [...files.keys()]
          .filter((path) => pattern.test(path))
          .sort()
          .flatMap((path) => expand(parseNginxFile(files.get(path) ?? "", path), depth + 1));
      }
      return directive.block
        ? [{ ...directive, block: expand(directive.block, depth) }]
        : [directive];
    });
  return expand(parseNginxFile(files.get(main) ?? "", main), 0);
}

/**
 * The absolute patterns of every `include` in effect inside `http {}`, following the includes
 * whose files are in `files`. `main` is the configuration file Nginx starts from.
 */
export function httpIncludes(files: Map<string, string>, main: string): string[] {
  const prefix = dirname(main);
  const patterns: string[] = [];
  const walk = (directives: Directive[], inHttp: boolean, depth: number): void => {
    for (const directive of directives) {
      if (directive.name === "http" && directive.block) walk(directive.block, true, depth);
      if (directive.name !== "include" || !directive.args[0] || depth > 10) continue;
      const target = resolve(prefix, directive.args[0]);
      if (inHttp) patterns.push(target);
      const pattern = globPattern(target);
      for (const [path, text] of files)
        if (pattern.test(path)) walk(parseNginxFile(text, path), inHttp, depth + 1);
    }
  };
  walk(parseNginxFile(files.get(main) ?? "", main), false, 0);
  return patterns;
}
