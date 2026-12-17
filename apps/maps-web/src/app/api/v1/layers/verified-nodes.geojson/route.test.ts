import { beforeEach, describe, expect, it, vi } from "vitest";
import { NODES_MAX_ROWS, type NodeRow, type PatchworkNodeCollection } from "@/lib/patchwork/nodes";

const { getServerSupabaseMock } = vi.hoisted(() => ({
  getServerSupabaseMock: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  getServerSupabase: getServerSupabaseMock,
}));

import { GET } from "./route";

function makeRow(index: number, decay_state: string): NodeRow {
  return {
    node_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    latitude: 39.1 + index * 0.00001,
    longitude: -84.51,
    status: "verified",
    decay_state,
    expires_at_yellow: "2026-10-15T00:00:00Z",
    expires_at_red: "2026-10-22T00:00:00Z",
    sha256_hash: "abc123",
    verified_at: "2026-10-08T12:00:00Z",
    az_heading: 90,
  };
}

interface RpcCallArgs {
  p_west: number;
  p_south: number;
  p_east: number;
  p_north: number;
  p_limit: number;
  p_decay_states?: string[] | null;
}

function mockRpcDataset(dataset: readonly NodeRow[]) {
  const rpc = vi.fn(async (_fn: string, args: RpcCallArgs) => {
    const allowed = args.p_decay_states ? new Set(args.p_decay_states) : null;
    const filtered = allowed ? dataset.filter((row) => allowed.has(row.decay_state)) : [...dataset];
    return { data: filtered.slice(0, args.p_limit), error: null };
  });
  const schema = vi.fn(() => ({ rpc }));
  getServerSupabaseMock.mockResolvedValue({ schema });
  return { rpc, schema };
}

describe("GET /api/v1/layers/verified-nodes.geojson", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("passes requested decay states to the RPC before LIMIT and finds a match after 2,000 nonmatching rows", async () => {
    const dataset: NodeRow[] = [
      ...Array.from({ length: NODES_MAX_ROWS }, (_, i) => makeRow(i, "green")),
      makeRow(NODES_MAX_ROWS, "red"),
    ];
    const { rpc, schema } = mockRpcDataset(dataset);

    const res = await GET(
      new Request("https://maps.sunshade.icu/api/v1/layers/verified-nodes.geojson?bbox=-84.6,39.0,-84.4,39.2&decay=red"),
    );
    expect(res.status).toBe(200);
    expect(schema).toHaveBeenCalledWith("patchwork");
    expect(rpc).toHaveBeenCalledWith("nodes_in_bbox", {
      p_west: -84.6,
      p_south: 39.0,
      p_east: -84.4,
      p_north: 39.2,
      p_limit: NODES_MAX_ROWS + 1,
      p_decay_states: ["red"],
    });

    const body = (await res.json()) as PatchworkNodeCollection;
    expect(body.features).toHaveLength(1);
    expect(body.features[0].properties.node_id).toBe(dataset[NODES_MAX_ROWS].node_id);
    expect(body.features[0].properties.decay_state).toBe("red");
    expect(body.truncated).toBe(false);
  });

  it("marks truncated true only when filtered matches exceed the 2,000-row cap", async () => {
    const dataset: NodeRow[] = [
      ...Array.from({ length: 500 }, (_, i) => makeRow(i, "green")),
      ...Array.from({ length: NODES_MAX_ROWS + 1 }, (_, i) => makeRow(1000 + i, "red")),
    ];
    mockRpcDataset(dataset);

    const res = await GET(
      new Request("https://maps.sunshade.icu/api/v1/layers/verified-nodes.geojson?bbox=-84.6,39.0,-84.4,39.2&decay=red"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as PatchworkNodeCollection;
    expect(body.features).toHaveLength(NODES_MAX_ROWS);
    expect(body.features.every((f) => f.properties.decay_state === "red")).toBe(true);
    expect(body.truncated).toBe(true);
  });

  it("omits p_decay_states when no decay filter is supplied", async () => {
    const { rpc } = mockRpcDataset([makeRow(1, "green"), makeRow(2, "yellow")]);

    const res = await GET(
      new Request("https://maps.sunshade.icu/api/v1/layers/verified-nodes.geojson?bbox=-84.6,39.0,-84.4,39.2"),
    );
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("nodes_in_bbox", {
      p_west: -84.6,
      p_south: 39.0,
      p_east: -84.4,
      p_north: 39.2,
      p_limit: NODES_MAX_ROWS + 1,
    });
    const body = (await res.json()) as PatchworkNodeCollection;
    expect(body.features).toHaveLength(2);
    expect(body.truncated).toBe(false);
  });

  it("rejects invalid decay parameters with 400", async () => {
    const res = await GET(
      new Request("https://maps.sunshade.icu/api/v1/layers/verified-nodes.geojson?bbox=-84.6,39.0,-84.4,39.2&decay=purple"),
    );
    expect(res.status).toBe(400);
    expect(getServerSupabaseMock).not.toHaveBeenCalled();
  });
});
