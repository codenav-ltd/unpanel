// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

/**
 * The Nginx contract, as the browser may import it.
 *
 * It comes through the protocol package's `./nginx` subpath export, never the index, which
 * also loads the handshake and with it Node's `Buffer`.
 */
export {
  NGINX_ACME_ROOT,
  NGINX_LOG_LINES,
  nginxSiteSpec,
  nginxSlug,
  nginxWrites,
  renderNginxSite,
  type NginxCertificate,
  type NginxChangeResult,
  type NginxManagedSite,
  type NginxOperation,
  type NginxOtherSite,
  type NginxSiteSpec,
  type NginxStatus,
  type NginxTarget,
  type NginxTestResult,
} from "@unpanel/protocol/nginx";
