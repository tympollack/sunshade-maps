import { LayerExtension, type Layer, type LayerContext, type UpdateParameters } from "@deck.gl/core";
import { CULTURAL_ANOMALY_PERIOD_SECONDS } from "@/lib/valerie/culturalRadar";

/** Tech-Blueprint Cyan (#00E5FF) normalized to WebGL linear RGB. */
export const ANOMALY_CYAN_RGB: readonly [number, number, number] = [0.0, 229 / 255, 1.0];

/**
 * Pure helper computing the periodic 2.4s sine glow phase in [0, 1].
 * Used by both the GLSL shader contract and unit tests.
 */
export function computeAnomalyPulseWave(elapsedSeconds: number): number {
  const omega = (2 * Math.PI) / CULTURAL_ANOMALY_PERIOD_SECONDS;
  return 0.5 + 0.5 * Math.sin(elapsedSeconds * omega);
}

const ANOMALY_PULSE_VS_DECL = /* glsl */ `
  in float instanceAnomalyFlag;
  out float vAnomalyFlag;
  out vec2 vCellLocalUv;
`;

const ANOMALY_PULSE_VS_POSITION = /* glsl */ `
  vAnomalyFlag = instanceAnomalyFlag;
  vCellLocalUv = positions.xy;
`;

const ANOMALY_PULSE_FS_DECL = /* glsl */ `
  in float vAnomalyFlag;
  in vec2 vCellLocalUv;
  uniform culturalAnomalyUniforms {
    float time;
    float periodSeconds;
    vec3 glowColor;
    float intensity;
  } culturalAnomaly;
`;

const ANOMALY_PULSE_FS_FILTER = /* glsl */ `
  if (vAnomalyFlag > 0.5) {
    float period = max(0.001, culturalAnomaly.periodSeconds);
    float phase = 0.5 + 0.5 * sin(culturalAnomaly.time * (6.28318530718 / period));
    float radial = clamp(length(vCellLocalUv), 0.0, 1.5);
    // Outward-expanding radar ring combined with gentle whole-cell cyan respiration
    float ringFront = mod(culturalAnomaly.time / period, 1.0) * 1.25;
    float ring = exp(-pow((radial - ringFront) * 5.0, 2.0));
    float pulse = clamp((0.35 + 0.65 * phase) * 0.45 + ring * 0.75, 0.0, 1.0) * culturalAnomaly.intensity;
    color.rgb = mix(color.rgb, culturalAnomaly.glowColor, pulse);
    color.a = max(color.a, pulse * 0.85);
  }
`;

export type CulturalAnomalyExtensionProps = {
  /** Period of the sinusoidal pulse in seconds (default: 2.4s). */
  anomalyPeriodSeconds?: number;
  /** Peak blend intensity in [0, 1] (default: 0.9). */
  anomalyIntensity?: number;
  /** Current animation time in seconds (driven via GPU uniform updates). */
  anomalyTimeSeconds?: number;
  /** Accessor returning true for H3 cells with `anomaly_divergence_flag === true`. */
  getAnomalyFlag?: (d: unknown) => boolean;
};

/**
 * Deck.gl shader extension rendering a periodic cyan (#00E5FF, period 2.4s)
 * outward radar pulse on H3 cells where `anomaly_divergence_flag === true`.
 *
 * All pulse math executes strictly on the GPU via uniforms; updating
 * `anomalyTimeSeconds` does not rebuild geometry buffers or trigger React re-renders.
 */
function getLayerModels(layer: Layer<CulturalAnomalyExtensionProps>): Array<{
  shaderInputs?: { setProps?: (input: Record<string, unknown>) => void };
}> {
  const state = layer.state as {
    model?: { shaderInputs?: { setProps?: (input: Record<string, unknown>) => void } };
    models?: Array<{ shaderInputs?: { setProps?: (input: Record<string, unknown>) => void } }>;
  };
  const found = new Set<{ shaderInputs?: { setProps?: (input: Record<string, unknown>) => void } }>();
  if (state.model) found.add(state.model);
  if (Array.isArray(state.models)) {
    for (const m of state.models) {
      if (m) found.add(m);
    }
  }
  return [...found];
}

function pushAnomalyUniforms(layer: Layer<CulturalAnomalyExtensionProps>) {
  const { props } = layer;
  const payload = {
    culturalAnomaly: {
      time: props.anomalyTimeSeconds ?? 0,
      periodSeconds: props.anomalyPeriodSeconds ?? CULTURAL_ANOMALY_PERIOD_SECONDS,
      glowColor: ANOMALY_CYAN_RGB,
      intensity: props.anomalyIntensity ?? 0.9,
    },
  };
  for (const model of getLayerModels(layer)) {
    model.shaderInputs?.setProps?.(payload);
  }
}

export class CulturalAnomalyPulseExtension extends LayerExtension<CulturalAnomalyExtensionProps> {
  static extensionName = "CulturalAnomalyPulseExtension";
  static defaultProps = {
    anomalyPeriodSeconds: CULTURAL_ANOMALY_PERIOD_SECONDS,
    anomalyIntensity: 0.9,
    anomalyTimeSeconds: 0,
    getAnomalyFlag: { type: "accessor" as const, value: (d: unknown) => Boolean((d as { anomaly_divergence_flag?: boolean } | null)?.anomaly_divergence_flag) },
  };

  getShaders() {
    return {
      inject: {
        "vs:#decl": ANOMALY_PULSE_VS_DECL,
        "vs:#main-end": ANOMALY_PULSE_VS_POSITION,
        "fs:#decl": ANOMALY_PULSE_FS_DECL,
        "fs:DECKGL_FILTER_COLOR": ANOMALY_PULSE_FS_FILTER,
      },
      modules: [
        {
          name: "culturalAnomaly",
          vs: "",
          fs: "",
          uniformTypes: {
            time: "f32",
            periodSeconds: "f32",
            glowColor: "vec3<f32>",
            intensity: "f32",
          },
        },
      ],
    };
  }

  initializeState(this: Layer<CulturalAnomalyExtensionProps>, _context: LayerContext, _extension: this) {
    const attributeManager = this.getAttributeManager();
    attributeManager?.addInstanced({
      instanceAnomalyFlag: {
        size: 1,
        accessor: "getAnomalyFlag",
        transform: (flag: unknown) => (flag ? 1 : 0),
        defaultValue: 0,
      },
    });
  }

  updateState(this: Layer<CulturalAnomalyExtensionProps>, _params: UpdateParameters<Layer<CulturalAnomalyExtensionProps>>) {
    pushAnomalyUniforms(this);
  }

  draw(this: Layer<CulturalAnomalyExtensionProps>) {
    pushAnomalyUniforms(this);
  }
}

/**
 * Shared animation controller managing a single `requestAnimationFrame` loop.
 * Calling `stop()` (e.g. when the layer toggle is turned off) cancels the RAF
 * cleanly so zero idle CPU or GPU frames are scheduled.
 */
export interface AnomalyPulseLoop {
  start: () => void;
  stop: () => void;
  isRunning: () => boolean;
}

export function createAnomalyPulseLoop(
  onTick: (elapsedSeconds: number) => void,
  raf: typeof requestAnimationFrame = (cb) => requestAnimationFrame(cb),
  cancelRaf: typeof cancelAnimationFrame = (id) => cancelAnimationFrame(id),
  nowMs: () => number = () => performance.now(),
): AnomalyPulseLoop {
  let frameId: number | null = null;
  let startTimeMs: number | null = null;
  let running = false;

  const step = (timestampMs: number) => {
    if (!running) return;
    if (startTimeMs === null) startTimeMs = timestampMs;
    const elapsedSeconds = (timestampMs - startTimeMs) / 1000;
    onTick(elapsedSeconds);
    frameId = raf(step);
  };

  return {
    start() {
      if (running) return;
      running = true;
      startTimeMs = nowMs();
      frameId = raf(step);
    },
    stop() {
      running = false;
      startTimeMs = null;
      if (frameId !== null) {
        cancelRaf(frameId);
        frameId = null;
      }
    },
    isRunning() {
      return running;
    },
  };
}
