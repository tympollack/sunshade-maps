"use client";

import { useSyncExternalStore } from "react";
import type { CulturalSentimentCell } from "@/lib/valerie/culturalRadar";

export interface CulturalHoverTooltip {
  cell: CulturalSentimentCell;
  x: number;
  y: number;
}

export interface MapInspectorStoreState {
  selectedCulturalCell: CulturalSentimentCell | null;
  hoverCulturalCell: CulturalHoverTooltip | null;
  culturalLayerVisible: boolean;
  setSelectedCulturalCell: (cell: CulturalSentimentCell | null) => void;
  setHoverCulturalCell: (hover: CulturalHoverTooltip | null) => void;
  setCulturalLayerVisible: (visible: boolean) => void;
  clearCulturalSelection: () => void;
}

interface InternalState {
  selectedCulturalCell: CulturalSentimentCell | null;
  hoverCulturalCell: CulturalHoverTooltip | null;
  culturalLayerVisible: boolean;
}

let state: InternalState = {
  selectedCulturalCell: null,
  hoverCulturalCell: null,
  culturalLayerVisible: true,
};

const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): InternalState {
  return state;
}

const SERVER_SNAPSHOT: InternalState = {
  selectedCulturalCell: null,
  hoverCulturalCell: null,
  culturalLayerVisible: true,
};

function getServerSnapshot(): InternalState {
  return SERVER_SNAPSHOT;
}

export const mapInspectorActions = {
  setSelectedCulturalCell(cell: CulturalSentimentCell | null) {
    if (state.selectedCulturalCell === cell) return;
    state = { ...state, selectedCulturalCell: cell };
    emit();
  },
  setHoverCulturalCell(hover: CulturalHoverTooltip | null) {
    if (
      state.hoverCulturalCell === hover ||
      (state.hoverCulturalCell?.cell.h3_index_res7 === hover?.cell.h3_index_res7 &&
        state.hoverCulturalCell?.x === hover?.x &&
        state.hoverCulturalCell?.y === hover?.y)
    ) {
      return;
    }
    state = { ...state, hoverCulturalCell: hover };
    emit();
  },
  setCulturalLayerVisible(visible: boolean) {
    if (state.culturalLayerVisible === visible) return;
    state = {
      ...state,
      culturalLayerVisible: visible,
      hoverCulturalCell: visible ? state.hoverCulturalCell : null,
    };
    emit();
  },
  clearCulturalSelection() {
    if (state.selectedCulturalCell === null && state.hoverCulturalCell === null) return;
    state = { ...state, selectedCulturalCell: null, hoverCulturalCell: null };
    emit();
  },
};

/**
 * Global inspector store for Cultural Radar H3 cell telemetry.
 * Backed by `useSyncExternalStore` so WebGL/Deck.gl callbacks update state without
 * triggering full map tree re-renders or extra state management dependencies.
 */
export function useMapInspectorStore(): MapInspectorStoreState {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return {
    ...snapshot,
    ...mapInspectorActions,
  };
}
