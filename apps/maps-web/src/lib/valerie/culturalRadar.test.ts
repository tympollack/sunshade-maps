import { describe, expect, it, vi } from "vitest";
import {
  CULTURAL_ANOMALY_PERIOD_SECONDS,
  PROXIMITY_GAP_ALERT_THRESHOLD,
  computeProximityGap,
  culturalElevationMeters,
  culturalFillColorHex,
  culturalFillColorRgba,
  filterKAnonymousCulturalRows,
  formatThematicTag,
} from "./culturalRadar";
import {
  CulturalAnomalyPulseExtension,
  computeAnomalyPulseWave,
  createAnomalyPulseLoop,
} from "@/components/map/shaders/culturalAnomalyShader";

describe("culturalRadar helpers", () => {
  it("maps weighted_favorability_w (-2..+2) to Crimson -> Amber -> Emerald", () => {
    expect(culturalFillColorHex(-2)).toBe("#E63946");
    expect(culturalFillColorHex(0)).toBe("#FFB703");
    expect(culturalFillColorHex(2)).toBe("#2A9D8F");
    expect(culturalFillColorHex(-99)).toBe("#E63946");
    expect(culturalFillColorHex(99)).toBe("#2A9D8F");
    expect(culturalFillColorRgba(0, 128)).toEqual([255, 183, 3, 128]);
  });

  it("maps relative_conviction_z (0..3 sigma) to 0..1200m extrusion height", () => {
    expect(culturalElevationMeters(-1)).toBe(0);
    expect(culturalElevationMeters(0)).toBe(0);
    expect(culturalElevationMeters(1.5)).toBe(600);
    expect(culturalElevationMeters(3.0)).toBe(1200);
    expect(culturalElevationMeters(5.0)).toBe(1200);
  });

  it("computes Proximity Gap and triggers astroturf alert when delta > 1.2", () => {
    expect(PROXIMITY_GAP_ALERT_THRESHOLD).toBe(1.2);
    expect(computeProximityGap(-0.8, 0.2)).toEqual({ delta: 1.0, isAstroturfAlert: false });
    const alert = computeProximityGap(-1.1, 0.35);
    expect(alert.delta).toBeCloseTo(1.45, 5);
    expect(alert.isAstroturfAlert).toBe(true);
  });

  it("suppresses rows below K-anonymity threshold (N < 10) and invalid H3 cells", () => {
    const validH3 = "872a930f0ffffff";
    const rows = filterKAnonymousCulturalRows(
      [
        {
          id: "c1",
          h3_index_res7: validH3,
          admin1_code: "OH",
          country_iso: "USA",
          sample_density: 12,
          weighted_favorability_w: -1.1,
          relative_conviction_z: 2.2,
          variance_tau: 0.6,
          primary_thematic_tag: "DOPAMINE_BURNOUT",
          anomaly_divergence_flag: true,
        },
        {
          id: "c2",
          h3_index_res7: "872a930f4ffffff",
          sample_density: 9,
          weighted_favorability_w: 0.2,
          relative_conviction_z: 0.5,
          variance_tau: 0.2,
        },
        {
          id: "c3",
          h3_index_res7: "not-a-cell",
          sample_density: 50,
          weighted_favorability_w: 0.5,
          relative_conviction_z: 1.0,
          variance_tau: 0.1,
        },
      ],
      0.4,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].h3_index_res7).toBe(validH3);
    expect(rows[0].parent_avg_w).toBe(0.4);
  });

  it("formats thematic diagnostic pills cleanly", () => {
    expect(formatThematicTag("DOPAMINE_BURNOUT")).toBe("Mrs. Bowles Syndrome: Dopamine Burnout");
    expect(formatThematicTag(null)).toBe("Unclassified");
  });
});

describe("culturalAnomalyShader loop", () => {
  it("computes a periodic 2.4s sine wave in [0, 1]", () => {
    expect(computeAnomalyPulseWave(0)).toBeCloseTo(0.5, 5);
    expect(computeAnomalyPulseWave(CULTURAL_ANOMALY_PERIOD_SECONDS * 0.25)).toBeCloseTo(1.0, 5);
    expect(computeAnomalyPulseWave(CULTURAL_ANOMALY_PERIOD_SECONDS * 0.75)).toBeCloseTo(0.0, 5);
    expect(computeAnomalyPulseWave(CULTURAL_ANOMALY_PERIOD_SECONDS)).toBeCloseTo(0.5, 5);
  });

  it("starts and cleanly cancels requestAnimationFrame on stop()", () => {
    const scheduled = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    const ticks: number[] = [];
    const loop = createAnomalyPulseLoop(
      (t) => ticks.push(t),
      (cb) => {
        const id = nextId++;
        scheduled.set(id, cb);
        return id;
      },
      (id) => {
        scheduled.delete(id);
      },
      () => 1000,
    );

    expect(loop.isRunning()).toBe(false);
    loop.start();
    expect(loop.isRunning()).toBe(true);
    expect(scheduled.size).toBe(1);

    const [[firstId, firstCb]] = [...scheduled.entries()];
    scheduled.delete(firstId);
    firstCb(1600);
    expect(ticks).toEqual([0.6]);
    expect(scheduled.size).toBe(1);

    loop.stop();
    expect(loop.isRunning()).toBe(false);
    expect(scheduled.size).toBe(0);
  });

  it("pushes pulse uniforms to all models in state.models for extruded H3 layers", () => {
    const setPropsA = vi.fn();
    const setPropsB = vi.fn();
    const ext = new CulturalAnomalyPulseExtension();
    const fakeLayer = {
      props: { anomalyTimeSeconds: 1.2, anomalyPeriodSeconds: 2.4, anomalyIntensity: 0.9 },
      state: {
        models: [
          { shaderInputs: { setProps: setPropsA } },
          { shaderInputs: { setProps: setPropsB } },
        ],
      },
    };
    ext.draw.call(fakeLayer as unknown as ThisParameterType<typeof ext.draw>);
    expect(setPropsA).toHaveBeenCalledWith(
      expect.objectContaining({ culturalAnomaly: expect.objectContaining({ time: 1.2, periodSeconds: 2.4 }) }),
    );
    expect(setPropsB).toHaveBeenCalledWith(
      expect.objectContaining({ culturalAnomaly: expect.objectContaining({ time: 1.2, periodSeconds: 2.4 }) }),
    );
  });
});
