export const SPATIAL_RPC_TIMEOUT_MS = 8_000;

export interface StructuredErrorPayload {
  error: string;
  code: string;
  upstream_status: number | null;
}

export interface UpstreamErrorInfo {
  message?: string;
  code?: string;
  status?: number;
  name?: string;
}

function asErrorInfo(error: unknown): UpstreamErrorInfo {
  if (typeof error !== "object" || error === null) {
    return { message: typeof error === "string" ? error : undefined };
  }
  const rec = error as Record<string, unknown>;
  return {
    message: typeof rec.message === "string" ? rec.message : undefined,
    code: typeof rec.code === "string" ? rec.code : undefined,
    status: typeof rec.status === "number" && Number.isFinite(rec.status) ? rec.status : undefined,
    name: typeof rec.name === "string" ? rec.name : undefined,
  };
}

/**
 * Maps an upstream Supabase/PostgREST or RPC error to a safe, structured JSON payload
 * (`{ error, code, upstream_status }`) and HTTP status code without leaking secrets.
 */
export function mapSpatialUpstreamError(
  fallbackMessage: string,
  error: unknown,
  httpStatusHint?: number,
): { body: StructuredErrorPayload; status: number } {
  const info = asErrorInfo(error);
  const rawStatus =
    info.status ?? (typeof httpStatusHint === "number" && httpStatusHint >= 400 ? httpStatusHint : null);
  const msg = info.message ?? "";

  if (info.name === "TimeoutError" || info.name === "AbortError" || /timeout|aborted/i.test(msg)) {
    return {
      status: 504,
      body: {
        error: `${fallbackMessage} (upstream timeout)`,
        code: "UPSTREAM_TIMEOUT",
        upstream_status: rawStatus ?? 504,
      },
    };
  }

  if (rawStatus === 401 || /legacy api keys are disabled|unauthorized_disabled_legacy_key/i.test(msg)) {
    const legacyDisabled = /legacy api keys are disabled|unauthorized_disabled_legacy_key/i.test(msg);
    return {
      status: 502,
      body: {
        error: legacyDisabled
          ? "Spatial backend authentication key is disabled (rotate to sb_publishable key)"
          : `${fallbackMessage} (upstream unauthorized)`,
        code: legacyDisabled ? "UNAUTHORIZED_DISABLED_LEGACY_KEY" : (info.code ?? "UPSTREAM_UNAUTHORIZED"),
        upstream_status: rawStatus ?? 401,
      },
    };
  }

  if (info.code === "PGRST106" || /schema must be one of/i.test(msg)) {
    return {
      status: 502,
      body: {
        error: `${fallbackMessage} (schema not exposed)`,
        code: "SCHEMA_NOT_EXPOSED",
        upstream_status: rawStatus,
      },
    };
  }

  if (info.code === "42501" || /permission denied/i.test(msg)) {
    return {
      status: 502,
      body: {
        error: `${fallbackMessage} (upstream permission denied)`,
        code: "UPSTREAM_FORBIDDEN",
        upstream_status: rawStatus ?? 403,
      },
    };
  }

  return {
    status: 502,
    body: {
      error: fallbackMessage,
      code: info.code ?? "UPSTREAM_ERROR",
      upstream_status: rawStatus,
    },
  };
}
