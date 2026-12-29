export type CulturalThematicTag =
  | "DOPAMINE_BURNOUT"
  | "CLOUT_NIHILISM"
  | "CYBER_DECAY"
  | "GRIEF_TECH"
  | "BALANCED_STABILITY";

export const VALID_THEMATIC_TAGS: ReadonlySet<CulturalThematicTag> = new Set([
  "DOPAMINE_BURNOUT",
  "CLOUT_NIHILISM",
  "CYBER_DECAY",
  "GRIEF_TECH",
  "BALANCED_STABILITY",
]);

/** Strictly sanitized event enqueued after the anti-doxxing gate strips PII/IP/GPS/user IDs. */
export interface SanitizedCadenceTelemetry {
  session_token_hash: string;
  h3_coarse_res7: string;
  attribute_affinity_vector: number[];
  stance_w: number;
  conviction_z: number;
  admin1_code: string;
  country_iso: string;
  primary_thematic_tag: CulturalThematicTag | null;
  received_at: string;
}

export interface QueueProducer<T> {
  send: (body: T) => Promise<void>;
}

export interface QueueMessage<T> {
  id: string;
  body: T;
  ack: () => void;
  retry: () => void;
}

export interface QueueBatch<T> {
  queue: string;
  messages: readonly QueueMessage<T>[];
}

export interface Env {
  CADENCE_SENTIMENT_QUEUE: QueueProducer<SanitizedCadenceTelemetry>;
  CADENCE_INGRESS_SECRET?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

export interface CulturalCellUpsertRow {
  h3_index_res7: string;
  admin1_code: string;
  country_iso: string;
  sample_density: number;
  weighted_favorability_w: number;
  relative_conviction_z: number;
  variance_tau: number;
  attribute_vector: string;
  primary_thematic_tag: CulturalThematicTag | null;
  updated_at: string;
}
