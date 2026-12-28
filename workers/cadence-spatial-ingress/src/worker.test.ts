import { describe, expect, it, vi } from "vitest";
import { handleFetch, sanitizeTelemetryPayload } from "./index";
import {
  DP_EPSILON,
  aggregateWithDifferentialPrivacy,
  consumeCadenceBatch,
  sampleLaplaceNoise,
} from "./consumer";
import type { QueueBatch, SanitizedCadenceTelemetry } from "./types";

const VALID_H3_A = "872a930f0ffffff";
const VALID_H3_B = "872a930f4ffffff";

function makeHash(seed: number): string {
  return seed.toString(16).padStart(64, "a").slice(0, 64);
}

function makeEvent(overrides: Partial<SanitizedCadenceTelemetry> = {}, seed = 1): SanitizedCadenceTelemetry {
  return {
    session_token_hash: makeHash(seed),
    h3_coarse_res7: VALID_H3_A,
    attribute_affinity_vector: [0.2, 0.5, 0.8],
    stance_w: 1.0,
    conviction_z: 2.0,
    admin1_code: "OH",
    country_iso: "USA",
    primary_thematic_tag: "DOPAMINE_BURNOUT",
    received_at: "2026-12-28T16:00:00Z",
    ...overrides,
  };
}

describe("cadence-spatial-ingress fetch handler", () => {
  it("strips PII/IP/GPS/user_id fields in anti-doxxing gate", () => {
    const result = sanitizeTelemetryPayload({
      session_token_hash: makeHash(42),
      h3_coarse_res7: VALID_H3_A,
      attribute_affinity_vector: [0.1, 0.2],
      stance_w: -0.75,
      conviction_z: 1.8,
      ip_address: "203.0.113.10",
      lat: 39.1031,
      lng: -84.512,
      user_id: "secret-user-123",
      email: "user@example.com",
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.event).not.toHaveProperty("ip_address");
      expect(result.event).not.toHaveProperty("lat");
      expect(result.event).not.toHaveProperty("lng");
      expect(result.event).not.toHaveProperty("user_id");
      expect(result.event).not.toHaveProperty("email");
    }
  });

  it("enqueues sanitized payload and returns HTTP 202", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const res = await handleFetch(
      new Request("https://maps-stag.sunshade.icu/api/v1/cadence/telemetry", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.1" },
        body: JSON.stringify({
          session_token_hash: makeHash(7),
          h3_coarse_res7: VALID_H3_A,
          attribute_affinity_vector: [0.5, 0.5],
          stance_w: 0.5,
          conviction_z: 1.2,
          user_id: "must-be-dropped",
        }),
      }),
      { CADENCE_SENTIMENT_QUEUE: { send } },
    );

    expect(res.status).toBe(202);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).not.toHaveProperty("user_id");
  });

  it("rejects non-res-7 H3 indices and raw session tokens", async () => {
    const send = vi.fn();
    const res = await handleFetch(
      new Request("https://maps-stag.sunshade.icu/api/v1/cadence/telemetry", {
        method: "POST",
        body: JSON.stringify({
          session_token_hash: "raw-token-not-sha256",
          h3_coarse_res7: VALID_H3_A,
          attribute_affinity_vector: [0.5],
          stance_w: 0,
          conviction_z: 1,
        }),
      }),
      { CADENCE_SENTIMENT_QUEUE: { send } },
    );
    expect(res.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("cadence-spatial-ingress DP consumer", () => {
  it("withholds cells with N < 10 completely", () => {
    const events = Array.from({ length: 9 }, (_, i) => makeEvent({}, i));
    const rows = aggregateWithDifferentialPrivacy(events);
    expect(rows).toEqual([]);
  });

  it("deduplicates repeated session_token_hash inside a cell batch", () => {
    const dupes = Array.from({ length: 12 }, () => makeEvent({ session_token_hash: makeHash(1) }));
    expect(aggregateWithDifferentialPrivacy(dupes)).toEqual([]);
  });

  it("injects calibrated Laplace noise (epsilon = 0.5) when 10 <= N < 50", () => {
    expect(DP_EPSILON).toBe(0.5);
    const events = Array.from({ length: 20 }, (_, i) => makeEvent({ stance_w: 1.0, conviction_z: 2.0 }, i));
    const deterministicNoise = () => 0.75; // non-zero positive draw
    const rows = aggregateWithDifferentialPrivacy(events, { uniformSource: deterministicNoise });

    expect(rows).toHaveLength(1);
    const expectedScaleW = 4.0 / (20 * 0.5);
    const expectedNoiseW = sampleLaplaceNoise(expectedScaleW, deterministicNoise);
    expect(rows[0].weighted_favorability_w).toBeCloseTo(1.0 + expectedNoiseW, 5);
    expect(rows[0].sample_density).toBe(20);
  });

  it("skips DP noise when N >= 50", () => {
    const events = Array.from({ length: 50 }, (_, i) => makeEvent({ stance_w: -0.5, conviction_z: 1.5 }, i));
    const rows = aggregateWithDifferentialPrivacy(events, { uniformSource: () => 0.99 });
    expect(rows).toHaveLength(1);
    expect(rows[0].weighted_favorability_w).toBe(-0.5);
    expect(rows[0].relative_conviction_z).toBe(1.5);
  });

  it("acks batch and executes bulk upsert to valerie.cultural_sentiment_cells", async () => {
    const events = [
      ...Array.from({ length: 10 }, (_, i) => makeEvent({ h3_coarse_res7: VALID_H3_A }, i)),
      ...Array.from({ length: 4 }, (_, i) => makeEvent({ h3_coarse_res7: VALID_H3_B }, i + 100)),
    ];
    const acks = events.map(() => vi.fn());
    const batch: QueueBatch<SanitizedCadenceTelemetry> = {
      queue: "cadence-sentiment-queue",
      messages: events.map((body, idx) => ({
        id: String(idx),
        body,
        ack: acks[idx],
        retry: vi.fn(),
      })),
    };

    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
    const res = await consumeCadenceBatch(
      batch,
      { SUPABASE_URL: "https://test-stag.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test-key" },
      fetchMock,
      { uniformSource: () => 0.5 },
    );

    expect(res).toEqual({ upserted: 1, withheld: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/rest/v1/cultural_sentiment_cells?on_conflict=h3_index_res7");
    expect((init.headers as Record<string, string>)["Content-Profile"]).toBe("valerie");
    for (const ack of acks) expect(ack).toHaveBeenCalledTimes(1);
  });
});
