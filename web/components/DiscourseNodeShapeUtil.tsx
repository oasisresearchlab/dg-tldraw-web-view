"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  BaseBoxShapeUtil,
  HTMLContainer,
  resizeBox,
  stopEventPropagation,
  useEditor,
  useValue,
  type TLResizeInfo,
} from "tldraw";
import {
  DEFAULT_NODE_SHAPE_SIZE,
  DISCOURSE_NODE_SHAPE,
  defaultNodeShapeSize,
  type GroundingImage,
  discourseNodeShapeMigrations,
  discourseNodeShapeProps,
  type DiscourseNodeShape,
} from "@dg/shared";
import { readQuality, TONE_COLOR, type Quality, type QualityRow, type Tone } from "@/lib/quality";
import { Lightbox } from "./Lightbox";
import { sourceOf } from "@/lib/graph";
import { useGraph } from "./GraphProvider";
import { openNodeFromShapeUtil, useCanvasUi } from "./CanvasUiContext";
import { clearHoveredFocusNode, setHoveredFocusNode } from "@/lib/focusState";
import type { DgCardTier } from "@/lib/epiflowLayout";

export class DiscourseNodeShapeUtil extends BaseBoxShapeUtil<DiscourseNodeShape> {
  static override type = DISCOURSE_NODE_SHAPE;
  static override props = discourseNodeShapeProps;
  static override migrations = discourseNodeShapeMigrations;

  getDefaultProps(): DiscourseNodeShape["props"] {
    return {
      ...DEFAULT_NODE_SHAPE_SIZE,
      nodeId: "",
      title: "Untitled node",
      nodeType: "",
      typeLabel: "Node",
      color: "#374151",
      expanded: false,
      showFigure: false,
      figureIndex: 0,
      showQuality: false,
    };
  }

  override canEdit() {
    return false;
  }
  override canResize() {
    return true;
  }
  override isAspectRatioLocked() {
    return false;
  }
  override onResize(shape: DiscourseNodeShape, info: TLResizeInfo<DiscourseNodeShape>) {
    return resizeBox(shape, info);
  }
  override onDoubleClick(shape: DiscourseNodeShape) {
    if (shape.props.nodeId) openNodeFromShapeUtil(shape.props.nodeId);
  }

  component(shape: DiscourseNodeShape) {
    return <DiscourseNodeCard shape={shape} />;
  }

  getIndicatorPath(shape: DiscourseNodeShape) {
    const path = new Path2D();
    path.roundRect(0, 0, shape.props.w, shape.props.h, 10);
    return path;
  }
}

/** Tables and figures first, then quote crops: the figure toggle cycles through them in this order. */
const KIND_ORDER: Record<GroundingImage["kind"], number> = { table: 0, figure: 0, other: 1, quote: 2 };
const KIND_LABEL: Record<GroundingImage["kind"], string> = {
  table: "Table",
  figure: "Figure",
  other: "Image",
  quote: "Quote",
};

const EVD_CALM_TEAL = "#3B6E75";
const CONTESTED_CRIMSON = "#B91C1C";
const LEGACY_EVD_REDS = new Set(["#b8443c", "#c0392b", "#b91c1c", "#dc2626"]);

const btnStyle = (color: string): React.CSSProperties => ({
  border: `1px solid ${color}55`,
  background: "#fff",
  color,
  borderRadius: 4,
  fontSize: 10.5,
  lineHeight: "15px",
  padding: "0 5px",
  cursor: "pointer",
  whiteSpace: "nowrap",
});

const pillStyle = (fg: string, bg: string, border: string): React.CSSProperties => ({
  display: "inline-flex",
  alignItems: "center",
  gap: 3,
  fontSize: 10,
  fontWeight: 600,
  lineHeight: "15px",
  padding: "0 6px",
  borderRadius: 999,
  color: fg,
  background: bg,
  border: `1px solid ${border}`,
  whiteSpace: "nowrap",
});

function inferTier(
  nodeType: string,
  baseType: string | null | undefined,
  metaTier: unknown,
  isSynthesis: boolean,
  isProposedStudy: boolean,
): DgCardTier {
  if (
    metaTier === "driver" ||
    metaTier === "synthesis" ||
    metaTier === "claim" ||
    metaTier === "evidence" ||
    metaTier === "action" ||
    metaTier === "process" ||
    metaTier === "artifact"
  ) {
    return metaTier;
  }
  if (nodeType === "QUE" || baseType?.endsWith("#Question")) return "driver";
  if (nodeType === "EVD" || baseType?.endsWith("#Evidence")) return "evidence";
  if (nodeType === "CLM" || baseType?.endsWith("#Claim")) return isSynthesis ? "synthesis" : "claim";
  if (nodeType === "REQ" || isProposedStudy) return "action";
  if (nodeType === "SRC" || baseType?.endsWith("#Source")) return "artifact";
  return "process";
}

function DiscourseNodeCard({ shape }: { shape: DiscourseNodeShape }) {
  const editor = useEditor();
  const { index } = useGraph();
  const { openNode, openNodeId } = useCanvasUi();
  const { w, h, nodeId, expanded, showFigure, figureIndex, showQuality } = shape.props;
  const meta = shape.meta ?? {};

  // Semantic Zoom LOD (H9): only re-renders on crossing the 0.42 zoom threshold.
  const isMacroZoom = useValue("dg-macro-lod", () => editor.getEfficientZoomLevel() < 0.42, [editor]);

  // Prefer live data from the node store; fall back to the snapshot in the shape.
  const node = index?.nodesById.get(nodeId);
  const type = node ? index?.typesById.get(node.type) : undefined;
  const nodeType = node?.type ?? shape.props.nodeType;
  const text = node?.label ?? shape.props.title;
  const typeLabel = type?.label ?? shape.props.typeLabel;
  const rawColor = type?.color ?? shape.props.color;
  const missing = Boolean(index && nodeId && !node);
  const isOpen = openNodeId === nodeId;
  const isEvd = nodeType === "EVD" || Boolean(type?.baseType?.endsWith("#Evidence"));
  const isProposedStudy = node?.extras.studyRole === "proposed";

  // Live topological signals (100% general across any imported JSON-LD)
  const signals = useMemo(() => {
    if (!index || !nodeId) {
      return {
        supportIn: 0,
        opposeIn: 0,
        clmSupportIn: 0,
        evdSupportIn: 0,
        clmSupportOut: 0,
        addressedQues: [] as string[],
        targetingReqs: [] as string[],
        reqTargetIds: [] as string[],
        claimsUnderQue: 0,
        contestedUnderQue: 0,
        stepBadge: null as string | null,
        usedBySteps: 0,
      };
    }
    const inc = index.incoming.get(nodeId) ?? [];
    const out = index.outgoing.get(nodeId) ?? [];
    let supportIn = 0;
    let opposeIn = 0;
    let clmSupportIn = 0;
    let evdSupportIn = 0;
    let clmSupportOut = 0;
    const addressedQues: string[] = [];
    const targetingReqs: string[] = [];
    const reqTargetIds: string[] = [];
    let claimsUnderQue = 0;
    let contestedUnderQue = 0;
    let stepBadge: string | null = null;
    let usedBySteps = 0;

    for (const r of inc) {
      const src = index.nodesById.get(r.source);
      if (r.type === "supports") {
        supportIn++;
        if (src?.type === "CLM") clmSupportIn++;
        if (src?.type === "EVD") evdSupportIn++;
      } else if (r.type === "opposes") {
        opposeIn++;
      } else if (r.type === "request_target") {
        if (!targetingReqs.includes(r.source)) targetingReqs.push(r.source);
      } else if (r.type === "addresses" && src?.type === "CLM") {
        claimsUnderQue++;
        const srcInc = index.incoming.get(src.id) ?? [];
        if ((src.status && /^contested/i.test(src.status)) || srcInc.some((x) => x.type === "opposes")) {
          contestedUnderQue++;
        }
      } else if (r.type === "grounds" && src) {
        const sn = src.extras.stepNumber;
        if (typeof sn === "number") stepBadge = `Step ${sn}`;
      } else if (r.type === "used" && src?.type === "STU") {
        usedBySteps++;
      }
    }

    for (const r of out) {
      const dst = index.nodesById.get(r.destination);
      if (r.type === "supports" && dst?.type === "CLM") clmSupportOut++;
      else if (r.type === "addresses" && dst?.type === "QUE") {
        if (!addressedQues.includes(r.destination)) addressedQues.push(r.destination);
      } else if (r.type === "request_target") {
        if (!reqTargetIds.includes(r.destination)) reqTargetIds.push(r.destination);
      }
    }
    reqTargetIds.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    return {
      supportIn,
      opposeIn,
      clmSupportIn,
      evdSupportIn,
      clmSupportOut,
      addressedQues,
      targetingReqs,
      reqTargetIds,
      claimsUnderQue,
      contestedUnderQue,
      stepBadge,
      usedBySteps,
    };
  }, [index, nodeId]);

  const isSynthesis =
    meta.dgIsSynthesis === true ||
    (nodeType === "CLM" && signals.clmSupportIn > 0 && signals.evdSupportIn === 0);
  // Trust layout-assigned dgIsApex strictly on auto-laid-out cards so only the unique frontier gets ★★.
  const isApex =
    meta.dgAutoNode === true
      ? meta.dgIsApex === true
      : isSynthesis && signals.clmSupportOut === 0 && signals.clmSupportIn >= 2;
  const tier = inferTier(nodeType, type?.baseType, meta.dgTier, isSynthesis, isProposedStudy);

  // H4: Reserve crimson exclusively for Contested claims; calm EVD to slate-teal even on legacy JSON-LD.
  const isContested =
    nodeType === "CLM" &&
    (Boolean(node?.status && /^contested/i.test(node.status)) || signals.opposeIn > 0);
  const baseColor = isEvd && LEGACY_EVD_REDS.has(rawColor.toLowerCase()) ? EVD_CALM_TEAL : rawColor;
  const cardColor = isContested
    ? CONTESTED_CRIMSON
    : tier === "driver"
      ? "#A16207"
      : isApex
        ? "#0F766E"
        : tier === "synthesis"
          ? "#15803D"
          : tier === "action"
            ? "#4338CA"
            : baseColor;

  const territories: string[] = Array.isArray(meta.dgTerritories)
    ? (meta.dgTerritories as string[])
    : signals.addressedQues;
  const isBridge = meta.dgIsBridge === true || territories.length > 1;
  const stepBadge = typeof meta.dgStepBadge === "string" ? meta.dgStepBadge : signals.stepBadge;
  const usedByCount = typeof meta.dgUsedByCount === "number" ? meta.dgUsedByCount : signals.usedBySteps;

  const source = useMemo(() => (index && isEvd ? sourceOf(index, nodeId) : undefined), [index, isEvd, nodeId]);
  const citekey = (node?.extras.citekey ?? source?.extras.citekey) as string | undefined;
  const figures = useMemo(
    () => [...(node?.grounding ?? [])].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]),
    [node],
  );
  const figure = showFigure && figures.length ? figures[figureIndex % figures.length] : null;
  const quality = useMemo(() => (isEvd ? readQuality(node) : null), [isEvd, node]);
  const autoHeight = expanded || Boolean(figure) || showQuality;
  const compact = !autoHeight && h < 72;

  // Remember the initial collapsed height set by EpiFlow so collapsing returns cleanly to layout height.
  const collapsedHeightRef = useRef<number>(autoHeight ? defaultNodeShapeSize(nodeType).h : h);
  useLayoutEffect(() => {
    if (!autoHeight && h > 0) {
      collapsedHeightRef.current = h;
    }
  }, [autoHeight, h]);

  const contentRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const fitHere = useRef(false);
  const [overflowing, setOverflowing] = useState(false);
  const [zoomed, setZoomed] = useState<GroundingImage | null>(null);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const measure = () => {
      if (autoHeight) {
        const want = Math.ceil(el.offsetHeight);
        const current = editor.getShape<DiscourseNodeShape>(shape.id);
        if (!current) return;
        const diff = want - current.props.h;
        if ((fitHere.current && Math.abs(diff) > 1) || diff > 2) {
          editor.updateShape<DiscourseNodeShape>({ id: shape.id, type: DISCOURSE_NODE_SHAPE, props: { h: want } });
          fitHere.current = false;
        }
      } else {
        const b = bodyRef.current;
        setOverflowing(Boolean(b && b.scrollHeight > b.clientHeight + 1));
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (bodyRef.current) ro.observe(bodyRef.current);
    return () => ro.disconnect();
  }, [autoHeight, editor, shape.id, text, w, figure?.url, showQuality, isMacroZoom]);

  const update = (props: Partial<DiscourseNodeShape["props"]>) => {
    fitHere.current = true;
    editor.updateShape<DiscourseNodeShape>({ id: shape.id, type: DISCOURSE_NODE_SHAPE, props });
  };
  const collapsedH = () => collapsedHeightRef.current || defaultNodeShapeSize(shape.props.nodeType).h;
  const toggleExpanded = () =>
    update(expanded ? { expanded: false, ...(showFigure || showQuality ? {} : { h: collapsedH() }) } : { expanded: true });
  const toggleFigure = () =>
    update(showFigure ? { showFigure: false, ...(expanded || showQuality ? {} : { h: collapsedH() }) } : { showFigure: true });
  const toggleQuality = () =>
    update(showQuality ? { showQuality: false, ...(expanded || showFigure ? {} : { h: collapsedH() }) } : { showQuality: true });

  const stop = {
    onPointerDown: stopEventPropagation,
    onPointerUp: stopEventPropagation,
    onDoubleClick: stopEventPropagation,
  };

  // Typography & visual salience proportional to epistemic tier (H3 + H9), calibrated so
  // full Driving Questions and Claim sentences finish cleanly without mid-sentence clipping.
  const isHero = tier === "driver" || tier === "synthesis" || isContested;
  const fontSize = isMacroZoom
    ? tier === "driver"
      ? 14.5
      : isApex
        ? 15
        : tier === "synthesis" || isContested
          ? 14
          : tier === "claim" || tier === "action"
            ? 13.5
            : 12
    : tier === "driver"
      ? 13.5
      : tier === "synthesis"
        ? 13
        : tier === "evidence"
          ? 11.5
          : w < 245
            ? 11.5
            : 12.5;

  const fontWeight =
    tier === "driver" || isApex
      ? 700
      : tier === "synthesis" || isContested
        ? 650
        : tier === "claim" || (isMacroZoom && tier === "action")
          ? 580
          : 450;

  const borderWidth = isHero ? 2.5 : tier === "evidence" ? 1.5 : 2;
  const borderStyle = isProposedStudy ? "dashed" : "solid";

  const cardBackground = isContested
    ? "#FEF2F2"
    : tier === "driver"
      ? "#FFFDF5"
      : isApex
        ? "#F0FDFA"
        : tier === "synthesis"
          ? "#F7FEF9"
          : tier === "evidence"
            ? "#FBFCFD"
            : "#FFFFFF";

  const cardShadow = isOpen
    ? `0 0 0 3px ${cardColor}44, 0 4px 14px rgba(0,0,0,0.10)`
    : isContested
      ? "0 3px 10px rgba(185,28,28,0.14)"
      : isApex
        ? "0 4px 14px rgba(15,118,110,0.16)"
        : tier === "driver" || tier === "synthesis"
          ? "0 2px 8px rgba(0,0,0,0.08)"
          : "0 1px 2px rgba(0,0,0,0.05)";

  // Compact EVD uses a subdued tinted strip instead of a heavy solid header so Questions & Claims dominate visually.
  const softHeader = tier === "evidence" || tier === "artifact" || tier === "process";

  // Build concise tactile micro-pills for hidden-at-rest links & tallies (H7 + H10)
  const microPills: React.ReactNode[] = [];
  if (!isMacroZoom && !compact) {
    if (tier === "driver" && signals.claimsUnderQue > 0) {
      microPills.push(
        <span key="q-cnt" style={pillStyle("#78350F", "#FEF3C7", "#FCD34D")}>
          {signals.claimsUnderQue} {signals.claimsUnderQue === 1 ? "claim" : "claims"}
          {signals.contestedUnderQue > 0 ? ` · ${signals.contestedUnderQue} contested` : ""}
        </span>,
      );
    }
    if (tier === "synthesis" || tier === "claim") {
      if (signals.supportIn > 0) {
        microPills.push(
          <span key="sup" style={pillStyle("#14532D", "#DCFCE7", "#86EFAC")}>
            +{signals.supportIn}
          </span>,
        );
      }
      if (signals.opposeIn > 0) {
        microPills.push(
          <span key="opp" style={pillStyle("#991B1B", "#FEE2E2", "#FCA5A5")}>
            −{signals.opposeIn} opposes
          </span>,
        );
      }
      if (isBridge && territories.length > 1) {
        microPills.push(
          <span
            key="bridge"
            title={`Shared bridge across ${territories.join(", ")}`}
            style={pillStyle("#5B21B6", "#EDE9FE", "#C4B5FD")}
          >
            ⇄ {territories.join(" · ")}
          </span>,
        );
      }
      if (signals.targetingReqs.length > 0) {
        const reqLabel =
          signals.targetingReqs.length === 1
            ? `↗ ${signals.targetingReqs[0]}`
            : `↗ ${signals.targetingReqs.length} reqs`;
        microPills.push(
          <span key="req" title={`Targeted by ${signals.targetingReqs.join(", ")}`} style={pillStyle("#3730A3", "#E0E7FF", "#A5B4FC")}>
            {reqLabel}
          </span>,
        );
      }
    }
    if (tier === "action") {
      if (signals.reqTargetIds.length > 0) {
        const shown = signals.reqTargetIds.slice(0, 3).join(" · ");
        const extra = signals.reqTargetIds.length > 3 ? ` +${signals.reqTargetIds.length - 3}` : "";
        microPills.push(
          <span
            key="req-t"
            title={`Targets ${signals.reqTargetIds.join(", ")}`}
            style={pillStyle("#3730A3", "#E0E7FF", "#A5B4FC")}
          >
            ← {shown}{extra}
          </span>,
        );
      } else if (isProposedStudy) {
        microPills.push(
          <span key="prop" style={pillStyle("#3730A3", "#EEF2FF", "#C7D2FE")}>
            Proposed study
          </span>,
        );
      }
    }
    if (tier === "artifact" && usedByCount >= 2) {
      microPills.push(
        <span key="used" style={pillStyle("#9A3412", "#FFEDD5", "#FDBA74")}>
          Used by {usedByCount} steps
        </span>,
      );
    }
  }

  const headerEyebrow = isApex
    ? "★★ Frontier"
    : tier === "synthesis"
      ? "★ Synthesis"
      : isContested
        ? `${typeLabel} · Contested`
        : isProposedStudy
          ? "Next Study"
          : typeLabel;

  return (
    <HTMLContainer
      onPointerEnter={() => nodeId && setHoveredFocusNode(nodeId)}
      onPointerLeave={() => nodeId && clearHoveredFocusNode(nodeId)}
      style={{
        width: w,
        height: h,
        pointerEvents: "all",
        background: cardBackground,
        border: `${borderWidth}px ${borderStyle} ${cardColor}`,
        boxShadow: cardShadow,
        borderRadius: tier === "driver" || isApex ? 12 : 10,
        overflow: "hidden",
        color: "#1f2a24",
        fontFamily: "ui-sans-serif, system-ui, sans-serif",
      }}
    >
      <div
        ref={contentRef}
        style={{ display: "flex", flexDirection: "column", height: autoHeight ? "auto" : "100%" }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 5,
            flexShrink: 0,
            padding: compact || tier === "evidence" ? "3px 8px" : "4px 9px",
            background: softHeader ? `${cardColor}14` : cardColor,
            borderBottom: softHeader ? `1px solid ${cardColor}30` : "none",
            color: softHeader ? cardColor : "#fff",
            fontSize: isMacroZoom && isHero ? 11.5 : 10.5,
            fontWeight: 700,
            letterSpacing: "0.04em",
            textTransform: "uppercase",
          }}
        >
          <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {headerEyebrow}
            {missing && <span style={{ marginLeft: 5, opacity: 0.75 }}>· not in store</span>}
          </span>
          <span style={{ opacity: softHeader ? 0.8 : 0.88, fontWeight: 600, textTransform: "none", letterSpacing: 0 }}>
            {nodeId}
          </span>
          {!isMacroZoom && (
            <button
              type="button"
              {...stop}
              onClick={(e) => {
                e.stopPropagation();
                if (nodeId) openNode(nodeId);
              }}
              title="Open in the side panel"
              style={{
                border: softHeader ? `1px solid ${cardColor}44` : "1px solid rgba(255,255,255,0.55)",
                background: softHeader ? "#fff" : "rgba(255,255,255,0.16)",
                color: softHeader ? cardColor : "#fff",
                borderRadius: 4,
                fontSize: 10,
                padding: "0px 5px",
                lineHeight: "15px",
                cursor: "pointer",
                textTransform: "none",
                letterSpacing: 0,
              }}
            >
              Open
            </button>
          )}
        </div>

        {!compact && (
          <div
            ref={bodyRef}
            style={{
              flex: autoHeight ? "none" : "1 1 0",
              minHeight: 0,
              overflow: "hidden",
              padding: tier === "evidence" ? "4px 8px 3px" : "5px 9px 3px",
              fontSize,
              fontWeight,
              lineHeight: isMacroZoom ? 1.24 : 1.26,
              color: tier === "evidence" && isMacroZoom ? "#475569" : "#1f2a24",
              overflowWrap: "anywhere",
              ...(overflowing && !autoHeight
                ? { maskImage: "linear-gradient(to bottom, #000 calc(100% - 1.15em), transparent)" }
                : {}),
            }}
          >
            {text}
          </div>
        )}

        {microPills.length > 0 && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 4,
              padding: "2px 8px 4px",
              flexShrink: 0,
            }}
          >
            {microPills}
            {((overflowing && !autoHeight) || expanded) && (
              <button
                type="button"
                className="dg-hover-underline"
                {...stop}
                onClick={toggleExpanded}
                style={{
                  ...btnStyle("#6b7280"),
                  marginLeft: "auto",
                  border: "none",
                  background: "none",
                  padding: 0,
                }}
              >
                {expanded ? "Hide" : "More"}
              </button>
            )}
          </div>
        )}

        {microPills.length === 0 && !isEvd && !isMacroZoom && !compact && ((overflowing && !autoHeight) || expanded) && (
          <div style={{ display: "flex", justifyContent: "flex-end", padding: "0 8px 4px", flexShrink: 0 }}>
            <button
              type="button"
              className="dg-hover-underline"
              {...stop}
              onClick={toggleExpanded}
              style={{ ...btnStyle("#6b7280"), border: "none", background: "none", padding: 0 }}
            >
              {expanded ? "Hide" : "More"}
            </button>
          </div>
        )}

        {isEvd && !compact && !isMacroZoom && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 5,
              flexShrink: 0,
              padding: "3px 8px",
              borderTop: `1px solid ${cardColor}26`,
              background: `${cardColor}0a`,
              color: cardColor,
              fontSize: 10.5,
            }}
          >
            {stepBadge && (
              <span style={{ fontWeight: 700, opacity: 0.9, whiteSpace: "nowrap" }}>{stepBadge} ·</span>
            )}
            {citekey ? (
              <button
                type="button"
                className={source ? "dg-hover-underline" : undefined}
                {...stop}
                onClick={() => source && openNode(source.id)}
                disabled={!source}
                title={source ? `Open ${source.id} in the side panel` : "Artifact not in the node store"}
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: "none",
                  background: "none",
                  padding: 0,
                  color: cardColor,
                  fontSize: 10.5,
                  textAlign: "left",
                  cursor: source ? "pointer" : "default",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                @{citekey}
              </button>
            ) : (
              <span style={{ flex: 1, opacity: 0.6 }}>{source?.id ?? "provenance"}</span>
            )}
            {((overflowing && !autoHeight) || expanded) && (
              <button
                type="button"
                className="dg-hover-underline"
                {...stop}
                onClick={toggleExpanded}
                style={{
                  ...btnStyle("#64748b"),
                  border: "none",
                  background: "none",
                  padding: 0,
                }}
              >
                {expanded ? "Hide" : "More"}
              </button>
            )}
            {figures.length > 0 && (
              <button
                type="button"
                {...stop}
                onClick={toggleFigure}
                title={showFigure ? "Hide the snapshot" : "Show the grounding snapshot"}
                style={btnStyle(cardColor)}
              >
                {showFigure ? "▾" : "▸"} {KIND_LABEL[figures[0].kind]}
              </button>
            )}
          </div>
        )}

        {quality && !compact && !isMacroZoom && (
          <QualityStrip quality={quality} open={showQuality} onToggle={toggleQuality} stop={stop} />
        )}
        {quality && showQuality && !isMacroZoom && <QualityGrid quality={quality} />}

        {figure && !isMacroZoom && (
          <div style={{ borderTop: "1px solid #e5e1d8", background: "#fafaf8", padding: 6, flexShrink: 0 }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- remote image from the source site, sized by the card */}
            <img
              src={figure.url}
              alt={figure.caption ?? figure.label}
              draggable={false}
              {...stop}
              onClick={() => setZoomed(figure)}
              title="Click to enlarge"
              style={{
                display: "block",
                width: "100%",
                border: "1px solid #e5e1d8",
                borderRadius: 4,
                background: "#fff",
                cursor: "zoom-in",
              }}
            />
            <div style={{ display: "flex", gap: 8, alignItems: "baseline", marginTop: 4, fontSize: 11, color: "#6b7280" }}>
              <span style={{ flex: 1 }}>{figure.label.replace(/^./, (c) => c.toUpperCase())} · click to enlarge</span>
              {figures.length > 1 && (
                <button
                  type="button"
                  {...stop}
                  onClick={() => update({ figureIndex: (figureIndex + 1) % figures.length })}
                  style={{ ...btnStyle("#6b7280") }}
                >
                  Next ({(figureIndex % figures.length) + 1}/{figures.length})
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      {zoomed && <Lightbox image={zoomed} onClose={() => setZoomed(null)} />}
    </HTMLContainer>
  );
}

function Dot({ tone, size = 8 }: { tone: Tone; size?: number }) {
  return (
    <span
      style={{
        display: "inline-block",
        width: size,
        height: size,
        borderRadius: "50%",
        background: TONE_COLOR[tone],
        flexShrink: 0,
      }}
    />
  );
}

const tip = (r: QualityRow) => `${r.label}: ${r.status}`;

/** Headline signals (TRIPOD, Open data, AI check) and the shared Quality toggle. */
function QualityStrip({
  quality,
  open,
  onToggle,
  stop,
}: {
  quality: Quality;
  open: boolean;
  onToggle: () => void;
  stop: Record<string, (e: React.PointerEvent | React.MouseEvent) => void>;
}) {
  const ink = "#4b5563";
  const item = (r: QualityRow, label: React.ReactNode) => (
    <span title={tip(r)} style={{ display: "inline-flex", alignItems: "center", gap: 4, whiteSpace: "nowrap" }}>
      {label}
      <Dot tone={r.tone} />
    </span>
  );
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        flexShrink: 0,
        padding: "4px 10px",
        borderTop: "1px solid #e5e1d8",
        background: "#fafaf8",
        color: ink,
        fontSize: 11,
      }}
    >
      {quality.tripod && item(quality.tripod, <>TRIPOD {quality.tripodPct != null ? `${quality.tripodPct}%` : ""}</>)}
      {item(quality.openData, "Open data")}
      {item(quality.aiCheck, "AI check")}
      <span style={{ flex: 1 }} />
      <button
        type="button"
        {...stop}
        onClick={onToggle}
        title={open ? "Hide quality signals" : "Show quality signals"}
        style={btnStyle(ink)}
      >
        {open ? "▾" : "▸"} Quality
      </button>
    </div>
  );
}

/** Validity / Design / Analyses signals as dots. Hover for the value; the Node tab has the detail. */
function QualityGrid({ quality }: { quality: Quality }) {
  return (
    <div
      style={{
        borderTop: "1px solid #e5e1d8",
        background: "#fafaf8",
        padding: "4px 10px 8px",
        fontSize: 11,
        color: "#374151",
        flexShrink: 0,
      }}
    >
      {quality.rigor.map((g) => (
        <div key={g.subgroup} style={{ display: "flex", gap: 8, alignItems: "baseline", marginTop: 4 }}>
          <span style={{ width: 56, flexShrink: 0, color: "#6b7280", fontWeight: 600 }}>{g.subgroup}</span>
          <span style={{ display: "flex", flexWrap: "wrap", gap: "2px 10px" }}>
            {g.rows.map((r) => (
              <span key={r.key} title={tip(r)} style={{ display: "inline-flex", alignItems: "center", gap: 4, whiteSpace: "nowrap" }}>
                <Dot tone={r.tone} size={7} />
                {SHORT[r.key] ?? r.label}
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Short names for the card grid; full names are in the tooltip and the Node tab. */
const SHORT: Record<string, string> = {
  "construct-validity": "construct",
  "internal-validity": "internal",
  "external-validity": "external",
  "statistical-rigor": "stat. concl.",
  "data-leakage": "leakage",
  "baseline-adequacy": "baseline",
  "train-dev-test": "split",
  "human-baseline": "human base.",
  "prompt-engineering": "prompting",
  "ablation-experiments": "ablation",
  "confidence-intervals": "intervals",
  "multiple-comparisons": "mult. comp.",
  "chance-corrected-metrics": "chance-corr.",
  "statistical-power": "power",
};
