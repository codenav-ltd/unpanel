// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CodeNav Ltd and contributors

import type { ErrorCode } from "@unpanel/protocol";

/** An Nginx request refused with a protocol error code and a sentence for the UI. */
export class NginxError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}
