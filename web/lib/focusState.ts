import { atom, type Editor, type TLShape, type TLShapeId } from "tldraw";
import { DISCOURSE_NODE_SHAPE, type DiscourseNodeShape, type GraphRelation } from "@dg/shared";
import type { GraphIndex } from "./graph";
import type { LayoutPresetId } from "./epiflowLayout";

export interface FocusUiState {
  /** Selected discourse node IDs on the canvas (takes precedence over hover). */
  selectedNodeIds: ReadonlyArray<string>;
  /** Hovered discourse node ID (active preview when nothing is selected). */
  hoveredNodeId: string | null;
  /** Active preset id for contextual secondary-edge policy. */
  presetId: LayoutPresetId;
  /** Whether all relations are currently rendered as native arrows. */
  showAllLinks: boolean;
  /** Whether native arrow text labels are toggled on. */
  showLabels: boolean;
}

const INITIAL_FOCUS_STATE: FocusUiState = {
  selectedNodeIds: [],
  hoveredNodeId: null,
  presetId: "argument-force",
  showAllLinks: false,
  showLabels: false,
};

/**
 * Ephemeral client-local Spotlight state (H10). Stored outside the tldraw document store so
 * hovering or selecting a node never pollutes undo history or multiplayer CRDT state.
 */
export const focusState$ = atom<FocusUiState>("dg-focus-state", INITIAL_FOCUS_STATE);

export function setSelectedFocusNodes(nodeIds: ReadonlyArray<string>): void {
  const prev = focusState$.get();
  if (
    prev.selectedNodeIds.length === nodeIds.length &&
    prev.selectedNodeIds.every((id, i) => id === nodeIds[i])
  ) {
    return;
  }
  focusState$.set({ ...prev, selectedNodeIds: nodeIds });
}

export function setHoveredFocusNode(nodeId: string | null): void {
  const prev = focusState$.get();
  if (prev.hoveredNodeId === nodeId) return;
  focusState$.set({ ...prev, hoveredNodeId: nodeId });
}

export function clearHoveredFocusNode(nodeId: string): void {
  const prev = focusState$.get();
  if (prev.hoveredNodeId !== nodeId) return;
  focusState$.set({ ...prev, hoveredNodeId: null });
}

export function setFocusLayoutContext(
  partial: Partial<Pick<FocusUiState, "presetId" | "showAllLinks" | "showLabels">>,
): void {
  const prev = focusState$.get();
  const next: FocusUiState = { ...prev, ...partial };
  if (
    next.presetId === prev.presetId &&
    next.showAllLinks === prev.showAllLinks &&
    next.showLabels === prev.showLabels
  ) {
    return;
  }
  focusState$.set(next);
}

export type FocusRole = "none" | "focus" | "neighbor" | "dim";

export interface OverlayRelationStyle {
  stroke: string;
  dash: string | undefined;
  strokeWidth: number;
  label: string;
  isDashed: boolean;
}

export function relationOverlayStyle(rel: GraphRelation, index: GraphIndex): OverlayRelationStyle {
  const srcType = index.nodesById.get(rel.source)?.type;
  const dstType = index.nodesById.get(rel.destination)?.type;

  switch (rel.type) {
    case "opposes":
      return { stroke: "#B91C1C", dash: "6 4", strokeWidth: 2.5, label: "opposes", isDashed: true };
    case "supports":
      if (srcType === "CLM" && dstType === "CLM") {
        return { stroke: "#0F766E", dash: undefined, strokeWidth: 2.2, label: "supports", isDashed: false };
      }
      return { stroke: "#15803D", dash: undefined, strokeWidth: 1.8, label: "supports", isDashed: false };
    case "addresses":
      return { stroke: "#B45309", dash: "5 4", strokeWidth: 1.8, label: "addresses", isDashed: true };
    case "request_target":
      return { stroke: "#6D28D9", dash: "5 4", strokeWidth: 1.8, label: "targets", isDashed: true };
    case "request_for":
      return { stroke: "#4338CA", dash: "4 3", strokeWidth: 1.8, label: "proposes", isDashed: true };
    case "next":
      return { stroke: "#1D4ED8", dash: undefined, strokeWidth: 2.2, label: "next", isDashed: false };
    case "follows":
      return { stroke: "#7C3AED", dash: "5 4", strokeWidth: 1.6, label: "follows", isDashed: true };
    case "used":
      return { stroke: "#C2410C", dash: "5 4", strokeWidth: 1.7, label: "used", isDashed: true };
    case "generated":
      return { stroke: "#0369A1", dash: undefined, strokeWidth: 1.8, label: "generated", isDashed: false };
    case "observation_base":
    case "derivedFrom":
      return {
        stroke: "#3B6E75",
        dash: "3 3",
        strokeWidth: 1.7,
        label: rel.type === "derivedFrom" ? "derived from" : "base",
        isDashed: true,
      };
    case "qualifies":
      return { stroke: "#B45309", dash: "5 4", strokeWidth: 1.7, label: "qualifies", isDashed: true };
    case "mentions":
      return { stroke: "#475569", dash: "4 4", strokeWidth: 1.4, label: "mentions", isDashed: true };
    case "grounds":
      return { stroke: "#475569", dash: "3 4", strokeWidth: 1.6, label: "grounds", isDashed: true };
    default: {
      const def = index.relationTypesById.get(rel.type);
      return {
        stroke: "#64748B",
        dash: "4 4",
        strokeWidth: 1.6,
        label: def?.label ?? rel.type,
        isDashed: true,
      };
    }
  }
}

export interface ResolvedSpotlight {
  active: boolean;
  isSelection: boolean;
  anchorNodeIds: Set<string>;
  visibleNodeIds: Set<string>;
  focusedRelIds: Set<string>;
  /** Relations in the active spotlight that are NOT currently drawn as native dgAutoArrow shapes. */
  secondaryOverlayRels: GraphRelation[];
  /** Native dgAutoArrow shape IDs that belong to the active spotlight. */
  focusedNativeArrowIds: Set<TLShapeId>;
  /** Territory frame IDs that contain at least one visible node. */
  activeFrameIds: Set<TLShapeId>;
  /** Map from graph nodeId -> first placed DiscourseNodeShape id on the page. */
  shapeIdByNodeId: Map<string, TLShapeId>;
}

const EMPTY_SPOTLIGHT: ResolvedSpotlight = {
  active: false,
  isSelection: false,
  anchorNodeIds: new Set(),
  visibleNodeIds: new Set(),
  focusedRelIds: new Set(),
  secondaryOverlayRels: [],
  focusedNativeArrowIds: new Set(),
  activeFrameIds: new Set(),
  shapeIdByNodeId: new Map(),
};

function isVisualRelation(rel: GraphRelation, index: GraphIndex): boolean {
  if (rel.type === "part_of" || rel.type.endsWith("-inverse")) return false;
  const def = index.relationTypesById.get(rel.type);
  if (def?.inverseOf) return false;
  return true;
}

const CHAIN_TRACE_TYPES = new Set(["supports", "opposes", "addresses", "request_for"]);

/**
 * Resolve the current Focus+Context spotlight across all placed cards, native arrows, and
 * hidden-at-rest secondary relations. Purely read-only; zero store mutations.
 */
export function resolveSpotlight(
  editor: Editor,
  index: GraphIndex | null,
  focus: FocusUiState,
): ResolvedSpotlight {
  if (!index) return EMPTY_SPOTLIGHT;

  const isSelection = focus.selectedNodeIds.length > 0;
  const rawAnchors = isSelection
    ? focus.selectedNodeIds
    : focus.hoveredNodeId
      ? [focus.hoveredNodeId]
      : [];

  if (rawAnchors.length === 0) return EMPTY_SPOTLIGHT;

  const shapes = editor.getCurrentPageShapes();
  const shapeIdByNodeId = new Map<string, TLShapeId>();
  const parentFrameByNodeId = new Map<string, TLShapeId>();
  const nativeArrowByRelId = new Map<string, TLShapeId>();
  const nativeArrows: TLShape[] = [];

  for (const s of shapes) {
    if (s.type === DISCOURSE_NODE_SHAPE) {
      const ds = s as DiscourseNodeShape;
      const nid = ds.props.nodeId;
      if (nid && !shapeIdByNodeId.has(nid)) {
        shapeIdByNodeId.set(nid, ds.id);
        if (ds.parentId && ds.parentId.startsWith("shape:")) {
          parentFrameByNodeId.set(nid, ds.parentId as TLShapeId);
        }
      }
    } else if (s.type === "arrow" && s.meta?.dgAutoArrow === true) {
      nativeArrows.push(s);
      const rid = typeof s.meta.dgRelId === "string" ? s.meta.dgRelId : null;
      if (rid) nativeArrowByRelId.set(rid, s.id);
    }
  }

  const anchorNodeIds = new Set<string>();
  for (const id of rawAnchors) {
    if (shapeIdByNodeId.has(id)) anchorNodeIds.add(id);
  }
  if (anchorNodeIds.size === 0) return EMPTY_SPOTLIGHT;

  const visibleNodeIds = new Set<string>(anchorNodeIds);
  const focusedRelIds = new Set<string>();
  const focusedRelList: GraphRelation[] = [];
  const addRel = (r: GraphRelation) => {
    if (focusedRelIds.has(r.id)) return;
    if (!shapeIdByNodeId.has(r.source) || !shapeIdByNodeId.has(r.destination)) return;
    focusedRelIds.add(r.id);
    focusedRelList.push(r);
    visibleNodeIds.add(r.source);
    visibleNodeIds.add(r.destination);
  };

  // 1-hop direct neighborhood across all visual relations (including hidden-at-rest links)
  for (const anchorId of anchorNodeIds) {
    for (const r of index.outgoing.get(anchorId) ?? []) {
      if (isVisualRelation(r, index)) addRel(r);
    }
    for (const r of index.incoming.get(anchorId) ?? []) {
      if (isVisualRelation(r, index)) addRel(r);
    }
  }

  // On explicit selection (click), trace 1 additional causal step for EVD->CLM->Synthesis/QUE
  // and CLM<-REQ->NEXT arcs without illuminating intervening EVD cards under QUE->CLM rays.
  if (isSelection && anchorNodeIds.size === 1) {
    const [onlyId] = anchorNodeIds;
    const anchorNode = index.nodesById.get(onlyId);
    const hop1 = [...visibleNodeIds].filter((id) => id !== onlyId);

    if (anchorNode?.type === "EVD") {
      // Trace upstream from Evidence -> Claim -> Synthesis/Question
      for (const clmId of hop1) {
        if (index.nodesById.get(clmId)?.type !== "CLM") continue;
        for (const r of index.outgoing.get(clmId) ?? []) {
          if (CHAIN_TRACE_TYPES.has(r.type)) addRel(r);
        }
      }
    } else if (anchorNode?.type === "CLM") {
      // Complete any REQ -> NEXT action link attached to this claim's requests
      for (const neighborId of hop1) {
        const nType = index.nodesById.get(neighborId)?.type;
        if (nType === "REQ") {
          for (const r of index.outgoing.get(neighborId) ?? []) {
            if (r.type === "request_for") addRel(r);
          }
        }
      }
    }
  }

  const focusedNativeArrowIds = new Set<TLShapeId>();
  const secondaryOverlayRels: GraphRelation[] = [];

  for (const r of focusedRelList) {
    const nativeId = nativeArrowByRelId.get(r.id);
    if (nativeId) {
      focusedNativeArrowIds.add(nativeId);
    } else {
      secondaryOverlayRels.push(r);
    }
  }

  // Also highlight any native arrow whose source/target meta matches focusedRelIds fallback
  for (const arrow of nativeArrows) {
    const rid = typeof arrow.meta?.dgRelId === "string" ? arrow.meta.dgRelId : null;
    if (rid && focusedRelIds.has(rid)) {
      focusedNativeArrowIds.add(arrow.id);
    }
  }

  const activeFrameIds = new Set<TLShapeId>();
  for (const nid of visibleNodeIds) {
    const frameId = parentFrameByNodeId.get(nid);
    if (frameId) activeFrameIds.add(frameId);
  }

  return {
    active: true,
    isSelection,
    anchorNodeIds,
    visibleNodeIds,
    focusedRelIds,
    secondaryOverlayRels,
    focusedNativeArrowIds,
    activeFrameIds,
    shapeIdByNodeId,
  };
}

/**
 * Determine a shape's visual role under a resolved spotlight.
 */
export function shapeFocusRole(shape: TLShape, spotlight: ResolvedSpotlight): FocusRole {
  if (!spotlight.active) return "none";

  if (shape.type === DISCOURSE_NODE_SHAPE) {
    const nid = (shape as DiscourseNodeShape).props.nodeId;
    if (spotlight.anchorNodeIds.has(nid)) return "focus";
    if (spotlight.visibleNodeIds.has(nid)) return "neighbor";
    return "dim";
  }

  if (shape.type === "arrow" && shape.meta?.dgAutoArrow === true) {
    return spotlight.focusedNativeArrowIds.has(shape.id) ? "focus" : "dim";
  }

  if (shape.type === "frame" && shape.meta?.dgTerritoryFrame === true) {
    return spotlight.activeFrameIds.has(shape.id) ? "none" : "dim";
  }

  if (shape.meta?.dgAutoCallout === true) {
    const parentId = shape.parentId as TLShapeId;
    return spotlight.activeFrameIds.has(parentId) ? "none" : "dim";
  }

  if (shape.meta?.dgStageHeader === true) {
    return "dim";
  }

  return "none";
}
