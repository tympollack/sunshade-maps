import type { JurisdictionDb, JurisdictionResolution, LngLatPoint } from "./resolveJurisdiction";

export interface RpcErrorLike {
  message: string;
  code?: string;
  status?: number;
  details?: string | null;
  hint?: string | null;
}

/** Error subclass preserving upstream PostgREST/Supabase metadata for HTTP route mapping. */
export class SupabaseRpcError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(message: string, meta?: { code?: string; status?: number; cause?: unknown }) {
    super(message, meta?.cause !== undefined ? { cause: meta.cause } : undefined);
    this.name = "SupabaseRpcError";
    this.code = meta?.code;
    this.status = meta?.status;
  }
}

/** The slice of `@supabase/supabase-js` this adapter needs (structural, so no dependency). */
export interface RpcCapableClient {
  schema(name: "maps"): {
    rpc(
      fn: "resolve_jurisdiction",
      args: { p_lng: number; p_lat: number },
    ): PromiseLike<{ data: unknown; error: RpcErrorLike | null; status?: number }> & {
      abortSignal?: (signal: AbortSignal) => PromiseLike<{ data: unknown; error: RpcErrorLike | null; status?: number }>;
    };
  };
}

function isResolution(value: unknown): value is JurisdictionResolution {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.fips_code === "string" &&
    typeof row.county_name === "string" &&
    typeof row.state_code === "string" &&
    typeof row.is_registered === "boolean"
  );
}

/** Calls `maps.resolve_jurisdiction` (PostGIS `ST_Contains` on `maps.us_counties`). */
export function createSupabaseJurisdictionDb(client: RpcCapableClient): JurisdictionDb {
  return {
    async resolveCounty(point: LngLatPoint, signal?: AbortSignal): Promise<JurisdictionResolution | null> {
      const builder = client.schema("maps").rpc("resolve_jurisdiction", {
        p_lng: point.lng,
        p_lat: point.lat,
      });
      const result = signal && typeof builder.abortSignal === "function" ? await builder.abortSignal(signal) : await builder;
      const { data, error, status } = result;
      if (error) {
        throw new SupabaseRpcError(`maps.resolve_jurisdiction failed: ${error.message}`, {
          code: error.code,
          status: error.status ?? (typeof status === "number" && status >= 400 ? status : undefined),
        });
      }
      if (!Array.isArray(data) || data.length === 0) return null;
      const row: unknown = data[0];
      if (!isResolution(row)) {
        throw new SupabaseRpcError("maps.resolve_jurisdiction returned an unexpected row shape", {
          code: "INVALID_ROW_SHAPE",
        });
      }
      return row;
    },
  };
}
