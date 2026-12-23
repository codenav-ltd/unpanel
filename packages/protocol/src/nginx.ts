// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

/** Everything about Nginx sites, free of Node imports so the browser can load it. */
export * from "./methods/nginx.ts";
export { renderNginxSite } from "./nginx-render.ts";
