"use client";

import { forwardRef, useEffect, useMemo, useRef } from "react";
import {
  ArrowShapeUtil,
  DefaultShapeWrapper,
  FrameShapeUtil,
  Group2d,
  react,
  useEditor,
  useValue,
  type Editor,
  type FrameShapeUtilDisplayValues,
  type TLArrowShape,
  type TLFrameShape,
  type TLShape,
  type TLShapeId,
  type TLShapeWrapperProps,
} from "tldraw";
import { DISCOURSE_NODE_SHAPE, type DiscourseNodeShape, type GraphRelation } from "@dg/shared";
import { useGraph } from "./GraphProvider";
import { useCanvasUi } from "./CanvasUiContext";
import {
  focusState$,
  relationOverlayStyle,
  resolveSpotlight,
  setSelectedFocusNodes,
  shapeFocusRole,
  type FocusUiState,
  type ResolvedSpotlight,
} from "@/lib/focusState";
import type { GraphIndex } from "@/lib/graph";

/**
 * Custom FrameShapeUtil (same built-in type `'frame'`, zero sync-worker schema migration):
 * - Enables native frame colors (`showColors: true`) so Question Territories & Meta-Zones
 *   have distinct, readable screen-scaled headings even at 0.25x zoom-out.
 * - Disables child clipping on `meta.dgTerritoryFrame` frames so expanding an EVD card
 *   ("Show more" / Figure / Quality) is never sliced off at the bottom border.
 * - Applies refined palette tints for territory, shared-bridge, synthesis, action, and
 *   subdued execution-wing frames.
 */
class BaseDgFrameShapeUtil extends FrameShapeUtil {
  static override type = "frame" as const;

  override shouldClipChild(child: TLShape): boolean {
    if (child.type === "arrow") return false;
    if (typeof child.parentId === "string" && child.parentId.startsWith("shape:")) {
      const parent = this.editor.getShape(child.parentId as TLShapeId);
      if (parent && parent.meta?.dgTerritoryFrame === true) return false;
    }
    return super.shouldClipChild(child);
  }
}

const FRAME_KIND_PALETTE: Record<string, Partial<FrameShapeUtilDisplayValues>> = {
  territory: {
    showColorsFillColor: "rgba(255, 253, 247, 0.72)",
    showColorsStrokeColor: "#D6C7A9",
    showColorsHeadingFillColor: "#FEF3C7",
    showColorsHeadingStrokeColor: "#D97706",
    showColorsHeadingTextColor: "#78350F",
  },
  bridge: {
    showColorsFillColor: "rgba(245, 243, 255, 0.72)",
    showColorsStrokeColor: "#A78BFA",
    showColorsHeadingFillColor: "#EDE9FE",
    showColorsHeadingStrokeColor: "#7C3AED",
    showColorsHeadingTextColor: "#4C1D95",
  },
  synthesis: {
    showColorsFillColor: "rgba(240, 253, 244, 0.72)",
    showColorsStrokeColor: "#86EFAC",
    showColorsHeadingFillColor: "#DCFCE7",
    showColorsHeadingStrokeColor: "#15803D",
    showColorsHeadingTextColor: "#14532D",
  },
  action: {
    showColorsFillColor: "rgba(238, 242, 255, 0.62)",
    showColorsStrokeColor: "#818CF8",
    showColorsHeadingFillColor: "#E0E7FF",
    showColorsHeadingStrokeColor: "#4F46E5",
    showColorsHeadingTextColor: "#312E81",
  },
  "execution-wing": {
    showColorsFillColor: "rgba(241, 245, 249, 0.68)",
    showColorsStrokeColor: "#CBD5E1",
    showColorsHeadingFillColor: "#E2E8F0",
    showColorsHeadingStrokeColor: "#64748B",
    showColorsHeadingTextColor: "#334155",
  },
  "infra-rail": {
    showColorsFillColor: "rgba(248, 250, 252, 0.85)",
    showColorsStrokeColor: "#94A3B8",
    showColorsHeadingFillColor: "#F1F5F9",
    showColorsHeadingStrokeColor: "#64748B",
    showColorsHeadingTextColor: "#334155",
  },
};

export const DgFrameShapeUtil = BaseDgFrameShapeUtil.configure({
  showColors: true,
  getCustomDisplayValues(_editor, shape: TLFrameShape) {
    if (shape.meta?.dgTerritoryFrame !== true) return {};
    const kind = typeof shape.meta.dgFrameKind === "string" ? shape.meta.dgFrameKind : "territory";
    return FRAME_KIND_PALETTE[kind] ?? {};
  },
});

/**
 * Custom ArrowShapeUtil (same built-in type `'arrow'`, zero sync-worker schema migration):
 * - Tightens `expandElbowLegLength` / `minElbowLegLength` so EpiFlow's river-routed vertical
 *   bus tracks have wider open gutters and clean vertical short hops (gapY >= 44px).
 * - Applies exact semantic hex colors, subtle stroke widths, and compact 11px labels ONLY
 *   on `meta.dgAutoArrow` arrows, leaving user-drawn arrows untouched.
 */
export const DgArrowShapeUtil = ArrowShapeUtil.configure({
  expandElbowLegLength: { s: 16, m: 20, l: 28, xl: 40 },
  minElbowLegLength: { s: 6, m: 8, l: 12, xl: 24 },
  getCustomDisplayValues(_editor, shape: TLArrowShape) {
    if (shape.meta?.dgAutoArrow !== true) return {};
    const out: Record<string, string | number> = {
      labelFontSize: typeof shape.meta.dgLabelFontSize === "number" ? shape.meta.dgLabelFontSize : 11,
      labelPadding: 3,
      labelBorderRadius: 4,
    };
    if (typeof shape.meta.dgStrokeHex === "string" && shape.meta.dgStrokeHex) {
      out.strokeColor = shape.meta.dgStrokeHex;
      out.labelColor = shape.meta.dgStrokeHex;
    }
    if (typeof shape.meta.dgStrokeWidth === "number" && shape.meta.dgStrokeWidth > 0) {
      out.strokeWidth = shape.meta.dgStrokeWidth;
    } else if (shape.meta.dgArrowTier === "secondary") {
      out.strokeWidth = 1.25;
    }
    return out;
  },
});

// Lightweight per-render spotlight cache so ~120 ShapeWrapper instances share one resolution pass.
let cachedSpotlightKey: {
  editor: Editor;
  index: GraphIndex | null;
  focus: FocusUiState;
  shapeCount: number;
  result: ResolvedSpotlight;
} | null = null;

function getSharedSpotlight(editor: Editor, index: GraphIndex | null, focus: FocusUiState): ResolvedSpotlight {
  const shapeCount = editor.getCurrentPageShapeIds().size;
  if (
    cachedSpotlightKey &&
    cachedSpotlightKey.editor === editor &&
    cachedSpotlightKey.index === index &&
    cachedSpotlightKey.focus === focus &&
    cachedSpotlightKey.shapeCount === shapeCount
  ) {
    return cachedSpotlightKey.result;
  }
  const result = resolveSpotlight(editor, index, focus);
  cachedSpotlightKey = { editor, index, focus, shapeCount, result };
  return result;
}

/**
 * Custom ShapeWrapper applying ephemeral Focus+Context dimming/elevation via CSS classes
 * without ever mutating tldraw shape records (zero undo history, zero CRDT sync noise).
 */
export const DiscourseShapeWrapper = forwardRef<HTMLDivElement, TLShapeWrapperProps>(
  function DiscourseShapeWrapper({ shape, isBackground, className, ...props }, ref) {
    const editor = useEditor();
    const { index } = useGraph();

    const focusClass = useValue(
      "dg-shape-focus-class",
      () => {
        const focus = focusState$.get();
        const spotlight = getSharedSpotlight(editor, index, focus);
        if (!spotlight.active) {
          if (shape.type === "arrow" && shape.meta?.dgAutoArrow === true && shape.meta?.dgArrowTier === "secondary") {
            return "dg-arrow-secondary";
          }
          return "";
        }
        const role = shapeFocusRole(shape, spotlight);
        if (shape.type === DISCOURSE_NODE_SHAPE) {
          if (role === "focus") return "dg-focus-node";
          if (role === "neighbor") return "dg-neighbor-node";
          if (role === "dim") return "dg-dim";
          return "";
        }
        if (shape.type === "arrow" && shape.meta?.dgAutoArrow === true) {
          return role === "focus" ? "dg-focus-arrow" : "dg-dim-arrow";
        }
        if (
          (shape.type === "frame" && shape.meta?.dgTerritoryFrame === true) ||
          shape.meta?.dgAutoCallout === true ||
          shape.meta?.dgStageHeader === true
        ) {
          return role === "dim" ? "dg-dim-frame" : "";
        }
        return "";
      },
      [editor, index, shape],
    );

    const extraDataAttrs: Record<string, string | undefined> = {};
    if (shape.type === "frame" && shape.meta?.dgTerritoryFrame === true) {
      extraDataAttrs["data-dg-frame-kind"] =
        typeof shape.meta.dgFrameKind === "string" ? shape.meta.dgFrameKind : "territory";
    } else if (shape.meta?.dgAutoCallout === true) {
      extraDataAttrs["data-dg-decor"] = "callout";
    } else if (shape.meta?.dgStageHeader === true) {
      extraDataAttrs["data-dg-decor"] = "stage-header";
    }

    const mergedClass = [className, focusClass].filter(Boolean).join(" ") || undefined;

    return (
      <DefaultShapeWrapper
        ref={ref}
        shape={shape}
        isBackground={isBackground}
        className={mergedClass}
        {...extraDataAttrs}
        {...props}
      />
    );
  },
);

/**
 * Sync tldraw's current canvas selection (AND sidebar node opens) to `focusState$` so clicking
 * either a canvas card or a node in the Explore sidebar activates the Focus+Context spotlight,
 * while clicking empty canvas or pressing Escape cleanly clears it.
 */
export function SelectionFocusSync({ editor }: { editor: Editor | null }) {
  const { openNodeId } = useCanvasUi();
  const prevOpenNodeRef = useRef<string | null>(null);

  useEffect(() => {
    if (!editor) return;
    return react("dg-selection-focus-sync", () => {
      const selectedIds = editor.getSelectedShapeIds();
      const nodeIds: string[] = [];
      for (const sid of selectedIds) {
        const shape = editor.getShape(sid);
        if (shape && shape.type === DISCOURSE_NODE_SHAPE) {
          const nid = (shape as DiscourseNodeShape).props.nodeId;
          if (nid && !nodeIds.includes(nid)) nodeIds.push(nid);
        }
      }
      setSelectedFocusNodes(nodeIds);
    });
  }, [editor]);

  // When a user opens a node from the Explore sidebar or clicks "Open", select its placed card
  // on canvas so Spotlight activates immediately (and remains cleanly dismissible via Esc/canvas click).
  useEffect(() => {
    if (!editor) return;
    if (!openNodeId || openNodeId === prevOpenNodeRef.current) {
      prevOpenNodeRef.current = openNodeId;
      return;
    }
    prevOpenNodeRef.current = openNodeId;
    const placed = editor
      .getCurrentPageShapes()
      .find((s): s is DiscourseNodeShape => s.type === DISCOURSE_NODE_SHAPE && s.props.nodeId === openNodeId);
    if (placed && !editor.getSelectedShapeIds().includes(placed.id)) {
      editor.select(placed.id);
    }
  }, [editor, openNodeId]);

  return null;
}

interface CubicGeometry {
  d: string;
  midX: number;
  midY: number;
}

function buildCubicEdge(
  src: { minX: number; maxX: number; minY: number; maxY: number; midX: number; midY: number },
  dst: { minX: number; maxX: number; minY: number; maxY: number; midX: number; midY: number },
  curveSign = 1,
  srcPortFrac = 0.5,
  dstPortFrac = 0.5,
): CubicGeometry {
  const dx = dst.midX - src.midX;
  const dy = dst.midY - src.midY;

  let sx: number;
  let sy: number;
  let ex: number;
  let ey: number;
  let cx1: number;
  let cy1: number;
  let cx2: number;
  let cy2: number;

  if (Math.abs(dx) >= Math.abs(dy) * 0.4) {
    // Horizontal cubic S-curve or gentle arch across open vertical gutter
    const goingRight = dx >= 0;
    sx = goingRight ? src.maxX + 2 : src.minX - 2;
    sy = src.minY + (src.maxY - src.minY) * srcPortFrac;
    ex = goingRight ? dst.minX - 6 : dst.maxX + 6;
    ey = dst.minY + (dst.maxY - dst.minY) * dstPortFrac;
    const hDist = Math.abs(ex - sx);
    const span = Math.max(44, Math.min(hDist * 0.48, 160));
    const arch =
      Math.abs(ey - sy) < 32 && hDist > 260
        ? -Math.min(96, Math.max(42, hDist * 0.12)) * curveSign
        : 0;
    cx1 = goingRight ? sx + span : sx - span;
    cy1 = sy + arch;
    cx2 = goingRight ? ex - span : ex + span;
    cy2 = ey + arch;
  } else {
    // Vertical cubic curve
    const goingDown = dy >= 0;
    sx = src.minX + (src.maxX - src.minX) * srcPortFrac;
    sy = goingDown ? src.maxY + 2 : src.minY - 2;
    ex = dst.minX + (dst.maxX - dst.minX) * dstPortFrac;
    ey = goingDown ? dst.minY - 6 : dst.maxY + 6;
    const span = Math.max(52, Math.abs(ey - sy) * 0.42);
    const bow = Math.abs(ex - sx) < 35 ? 60 * curveSign : 0;
    cx1 = sx + bow;
    cy1 = goingDown ? sy + span : sy - span;
    cx2 = ex + bow;
    cy2 = goingDown ? ey - span : ey + span;
  }

  // Exact cubic Bezier midpoint at t = 0.5
  const midX = 0.125 * sx + 0.375 * cx1 + 0.375 * cx2 + 0.125 * ex;
  const midY = 0.125 * sy + 0.375 * cy1 + 0.375 * cy2 + 0.125 * ey;

  return {
    d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
    midX,
    midY,
  };
}

interface PillBadge {
  key: string;
  x: number;
  y: number;
  label: string;
  color: string;
}

/**
 * Page-space SVG overlay rendered in tldraw's `InFrontOfTheCanvas` slot ONLY while a card is
 * hovered or selected:
 * 1. Draws smooth cubic Bezier rays for hidden-at-rest secondary relations (`request_target`,
 *    `addresses`, Top-Rail `used`, cross-wing `observation_base`/`grounds`) with fanned ports.
 * 2. Draws crisp verb pill badges along focused native arrows when `Labels` is Off (avoiding
 *    tldraw's `ArrowClipPath` stroke cutouts on unfocused lines).
 * 3. Shows a lightweight dismissible status chip when a card is clicked/selected.
 */
export function FocusEdgeOverlay() {
  const editor = useEditor();
  const { index } = useGraph();

  const overlayData = useValue(
    "dg-focus-overlay",
    () => {
      const focus = focusState$.get();
      if (focus.selectedNodeIds.length === 0 && !focus.hoveredNodeId) return null;
      const spotlight = getSharedSpotlight(editor, index, focus);
      if (!spotlight.active || !index) return null;

      const camera = editor.getCamera();
      const secondaryEdges: Array<{
        rel: GraphRelation;
        geom: CubicGeometry;
        stroke: string;
        dash: string | undefined;
        strokeWidth: number;
        label: string;
      }> = [];

      const pills: PillBadge[] = [];

      // Resolve bounds first so converging/diverging secondary rays fan evenly along shared edges
      const resolvedSec: Array<{
        rel: GraphRelation;
        srcBounds: { minX: number; maxX: number; minY: number; maxY: number; midX: number; midY: number };
        dstBounds: { minX: number; maxX: number; minY: number; maxY: number; midX: number; midY: number };
      }> = [];
      for (const rel of spotlight.secondaryOverlayRels) {
        const srcShapeId = spotlight.shapeIdByNodeId.get(rel.source);
        const dstShapeId = spotlight.shapeIdByNodeId.get(rel.destination);
        if (!srcShapeId || !dstShapeId) continue;
        const srcBounds = editor.getShapePageBounds(srcShapeId);
        const dstBounds = editor.getShapePageBounds(dstShapeId);
        if (!srcBounds || !dstBounds) continue;
        resolvedSec.push({ rel, srcBounds, dstBounds });
      }

      const dstGroups = new Map<string, Array<{ relId: string; sortKey: number }>>();
      const srcGroups = new Map<string, Array<{ relId: string; sortKey: number }>>();
      for (const item of resolvedSec) {
        const dg = dstGroups.get(item.rel.destination) ?? [];
        dg.push({ relId: item.rel.id, sortKey: item.srcBounds.midY });
        dstGroups.set(item.rel.destination, dg);
        const sg = srcGroups.get(item.rel.source) ?? [];
        sg.push({ relId: item.rel.id, sortKey: item.dstBounds.midY });
        srcGroups.set(item.rel.source, sg);
      }

      const fanFrac = (group: Array<{ relId: string; sortKey: number }> | undefined, relId: string): number => {
        if (!group || group.length <= 1) return 0.5;
        const sorted = [...group].sort((a, b) => a.sortKey - b.sortKey);
        const pos = sorted.findIndex((x) => x.relId === relId);
        if (pos < 0) return 0.5;
        return 0.24 + (pos / (sorted.length - 1)) * 0.58;
      };

      const pillScale = Math.min(1.22, Math.max(0.84, 0.92 / Math.max(camera.z, 0.72)));

      const formatDirectionalPillLabel = (
        label: string,
        src: { midX: number; midY: number } | null | undefined,
        dst: { midX: number; midY: number } | null | undefined,
      ): string => {
        if (!src || !dst) return label;
        const dx = dst.midX - src.midX;
        const dy = dst.midY - src.midY;
        if (Math.abs(dx) >= Math.abs(dy) * 0.45) {
          return dx >= 0 ? `${label} →` : `← ${label}`;
        }
        return dy >= 0 ? `↓ ${label}` : `↑ ${label}`;
      };

      const clampPillToGutter = (
        x: number,
        label: string,
        a: { minX: number; maxX: number } | null | undefined,
        b: { minX: number; maxX: number } | null | undefined,
      ): number => {
        if (!a || !b) return x;
        const leftB = a.maxX <= b.minX ? a : b.maxX <= a.minX ? b : null;
        const rightB = leftB === a ? b : leftB === b ? a : null;
        if (!leftB || !rightB) return x;
        const gap = rightB.minX - leftB.maxX;
        if (gap <= 12) return x;
        const estW = Math.max(52, label.length * 6.6 + 16);
        const halfW = (estW * pillScale) / 2 + 12;
        if (gap <= halfW * 2) {
          return (leftB.maxX + rightB.minX) / 2;
        }
        return Math.min(rightB.minX - halfW, Math.max(leftB.maxX + halfW, x));
      };

      resolvedSec.forEach(({ rel, srcBounds, dstBounds }, idx) => {
        const st = relationOverlayStyle(rel, index);
        const dirLabel = formatDirectionalPillLabel(st.label, srcBounds, dstBounds);
        const srcFrac = fanFrac(srcGroups.get(rel.source), rel.id);
        const dstFrac = fanFrac(dstGroups.get(rel.destination), rel.id);
        const geom = buildCubicEdge(srcBounds, dstBounds, idx % 2 === 0 ? 1 : -1, srcFrac, dstFrac);
        secondaryEdges.push({
          rel,
          geom,
          stroke: st.stroke,
          dash: st.dash,
          strokeWidth: st.strokeWidth,
          label: dirLabel,
        });
        pills.push({
          key: `sec-${rel.id}`,
          x: clampPillToGutter(geom.midX, dirLabel, srcBounds, dstBounds),
          y: geom.midY,
          label: dirLabel,
          color: st.stroke,
        });
      });

      // When native arrow labels are Off, surface crisp verb pills on focused native arrows
      if (!focus.showLabels) {
        for (const arrowId of spotlight.focusedNativeArrowIds) {
          const shape = editor.getShape(arrowId);
          if (!shape || shape.type !== "arrow") continue;
          const relId = typeof shape.meta?.dgRelId === "string" ? shape.meta.dgRelId : null;
          const relType = typeof shape.meta?.dgRelType === "string" ? shape.meta.dgRelType : null;
          const rel = relId ? index.data.relations.find((r) => r.id === relId) : undefined;
          const st = rel
            ? relationOverlayStyle(rel, index)
            : {
                stroke: typeof shape.meta?.dgStrokeHex === "string" ? shape.meta.dgStrokeHex : "#475569",
                label: relType ?? "relates",
              };

          const srcShapeId = rel ? spotlight.shapeIdByNodeId.get(rel.source) : undefined;
          const dstShapeId = rel ? spotlight.shapeIdByNodeId.get(rel.destination) : undefined;
          const srcBounds = srcShapeId ? editor.getShapePageBounds(srcShapeId) : null;
          const dstBounds = dstShapeId ? editor.getShapePageBounds(dstShapeId) : null;
          const dirLabel = formatDirectionalPillLabel(st.label, srcBounds, dstBounds);

          const geom = editor.getShapeGeometry(shape);
          const bodyGeom = geom instanceof Group2d && geom.children.length > 0 ? geom.children[0] : geom;
          const pageTransform = editor.getShapePageTransform(shape.id);

          // Sample along the actual arrow path to find the point furthest from BOTH connected cards
          let bestPt = pageTransform.applyToPoint(bodyGeom.interpolateAlongEdge(0.5));
          if (srcBounds && dstBounds) {
            const leftB = srcBounds.maxX <= dstBounds.minX ? srcBounds : dstBounds.maxX <= srcBounds.minX ? dstBounds : null;
            const rightB = leftB === srcBounds ? dstBounds : leftB === dstBounds ? srcBounds : null;
            if (leftB && rightB && rightB.minX - leftB.maxX > 20) {
              let bestClearance = -Infinity;
              for (let step = 0; step <= 14; step++) {
                const t = 0.15 + (step / 14) * 0.7;
                const cand = pageTransform.applyToPoint(bodyGeom.interpolateAlongEdge(t));
                const clearance = Math.min(cand.x - leftB.maxX, rightB.minX - cand.x);
                // Slight tie-breaker toward t = 0.5 when clearance is equal
                const score = clearance - Math.abs(t - 0.5) * 4;
                if (score > bestClearance) {
                  bestClearance = score;
                  bestPt = cand;
                }
              }
            }
          }

          pills.push({
            key: `nat-${arrowId}`,
            x: clampPillToGutter(bestPt.x, dirLabel, srcBounds, dstBounds),
            y: bestPt.y,
            label: dirLabel,
            color: st.stroke,
          });
        }
      }

      // Declutter overlapping verb pills on dense hubs (e.g. 4 EVD arrows entering CLM-2).
      const minDx = 68 * pillScale;
      const minDy = 24 * pillScale;
      pills.sort((a, b) => a.y - b.y || a.x - b.x);
      for (let i = 1; i < pills.length; i++) {
        for (let j = 0; j < i; j++) {
          if (Math.abs(pills[i].x - pills[j].x) < minDx && Math.abs(pills[i].y - pills[j].y) < minDy) {
            pills[i].y = pills[j].y + minDy;
          }
        }
      }

      const anchorList = [...spotlight.anchorNodeIds];
      return {
        camera,
        pillScale,
        secondaryEdges,
        pills,
        isSelection: spotlight.isSelection,
        anchorLabel: anchorList.length === 1 ? anchorList[0] : `${anchorList.length} nodes`,
        linkedCount: Math.max(0, spotlight.visibleNodeIds.size - anchorList.length),
      };
    },
    [editor, index],
  );

  // Deduplicate arrowheads by unique hex color so each stroke gets an exact matching marker
  const markerColors = useMemo(() => {
    if (!overlayData) return [];
    const seen = new Set<string>();
    for (const e of overlayData.secondaryEdges) seen.add(e.stroke);
    return [...seen];
  }, [overlayData]);

  if (!overlayData) return null;

  const { camera, pillScale: clampedPillScale, secondaryEdges, pills, isSelection, anchorLabel, linkedCount } =
    overlayData;

  return (
    <>
      <svg
        aria-hidden="true"
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          overflow: "visible",
          pointerEvents: "none",
        }}
      >
        <defs>
          {markerColors.map((hex) => {
            const safeId = `dg-ov-arrow-${hex.replace(/[^a-zA-Z0-9]/g, "")}`;
            return (
              <marker
                key={safeId}
                id={safeId}
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.2 L 9 5 L 0 8.8 z" fill={hex} />
              </marker>
            );
          })}
        </defs>

        <g transform={`scale(${camera.z}) translate(${camera.x}, ${camera.y})`}>
          {secondaryEdges.map(({ rel, geom, stroke, dash, strokeWidth }) => {
            const markerId = `dg-ov-arrow-${stroke.replace(/[^a-zA-Z0-9]/g, "")}`;
            return (
              <g key={rel.id}>
                <path
                  d={geom.d}
                  fill="none"
                  stroke="rgba(255,255,255,0.88)"
                  strokeWidth={strokeWidth + 3.5}
                  strokeLinecap="round"
                />
                <path
                  d={geom.d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeDasharray={dash}
                  strokeLinecap="round"
                  markerEnd={`url(#${markerId})`}
                />
              </g>
            );
          })}

          {pills.map((p) => {
            const estW = Math.max(54, p.label.length * 6.6 + 18);
            const h = 19;
            return (
              <g
                key={p.key}
                transform={`translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)}) scale(${clampedPillScale.toFixed(3)})`}
              >
                <rect
                  x={-estW / 2}
                  y={-h / 2}
                  width={estW}
                  height={h}
                  rx={9}
                  fill="rgba(255,255,255,0.96)"
                  stroke={p.color}
                  strokeWidth={1.25}
                />
                <text
                  x={0}
                  y={0.5}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={p.color}
                  fontSize={10.5}
                  fontWeight={650}
                  fontFamily="ui-sans-serif, system-ui, sans-serif"
                >
                  {p.label}
                </text>
              </g>
            );
          })}
        </g>
      </svg>

      {isSelection && (
        <div
          className="pointer-events-auto absolute bottom-16 left-1/2 z-[300] flex -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--dg-line)] bg-white/95 px-3 py-1 text-xs text-[var(--dg-ink)] shadow-sm backdrop-blur"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="h-2 w-2 rounded-full bg-[var(--dg-accent)]" />
          <span className="font-semibold">{anchorLabel}</span>
          <span className="text-[var(--dg-muted)]">
            · {linkedCount} linked {linkedCount === 1 ? "card" : "cards"}
          </span>
          <button
            type="button"
            onClick={() => editor.selectNone()}
            className="ml-1 rounded-full border border-[var(--dg-line)] px-2 py-0.5 text-[11px] font-medium text-[var(--dg-muted)] hover:bg-[var(--dg-bg)] hover:text-[var(--dg-ink)]"
          >
            Clear
          </button>
        </div>
      )}
    </>
  );
}
