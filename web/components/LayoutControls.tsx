"use client";

import { useEffect, useRef, useState } from "react";
import type { Editor } from "tldraw";
import {
  DEFAULT_LAYOUT_PRESET,
  LAYOUT_PRESETS,
  applyLayoutPreset,
  fitCanvasWithInset,
  getAvailablePresets,
  getPreset,
  getRecommendedTaskScope,
  getTaskScopes,
  relayoutCurrentCards,
  syncRelationArrows,
  type LayoutAlgorithmId,
  type LayoutPresetId,
} from "@/lib/epiflowLayout";
import { setFocusLayoutContext } from "@/lib/focusState";
import { useGraph } from "./GraphProvider";

function readUrlParam(name: string): string | null {
  try {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get(name);
  } catch {
    return null;
  }
}

/**
 * Floating single-row EpiFlow layout bar + automatic initial-view seeder for empty canvases.
 * Adapts available presets to the imported graph's schema and adds Task Scoping automatically
 * on large corpora (>90 nodes, e.g., LIVES) to keep initial canvases within working-memory budgets.
 */
export function LayoutControls({ editor, roomId }: { editor: Editor | null; roomId: string }) {
  const { index } = useGraph();
  const [urlPreset] = useState<string | null>(() => readUrlParam("preset"));
  const [urlAlgo] = useState<string | null>(() => readUrlParam("algo"));
  const [urlTask] = useState<string | null>(() => readUrlParam("task"));

  const availablePresets = index ? getAvailablePresets(index) : LAYOUT_PRESETS;
  const taskScopes = index && index.data.nodes.length > 90 ? getTaskScopes(index) : [];

  const initialPreset: LayoutPresetId =
    urlPreset && LAYOUT_PRESETS.some((p) => p.id === urlPreset)
      ? (urlPreset as LayoutPresetId)
      : DEFAULT_LAYOUT_PRESET;
  const initialAlgo: LayoutAlgorithmId = urlAlgo === "smacof" ? "smacof" : "epiflow";

  const [presetId, setPresetId] = useState<LayoutPresetId>(initialPreset);
  const [algorithm, setAlgorithm] = useState<LayoutAlgorithmId>(initialAlgo);
  const [taskId, setTaskId] = useState<string | null>(urlTask);
  const [showAllLinks, setShowAllLinks] = useState(false);
  const [showLabels, setShowLabels] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const seededRoomRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Dismiss the layout help popover on Escape or outside click.
  useEffect(() => {
    if (!showHelp) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowHelp(false);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowHelp(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [showHelp]);

  // Keep ephemeral Spotlight context aligned with active preset & toggles.
  useEffect(() => {
    setFocusLayoutContext({ presetId, showAllLinks, showLabels });
  }, [presetId, showAllLinks, showLabels]);

  // Auto-seed an empty canvas with the structured Inquiry & Argument Map once editor + graph.json load.
  useEffect(() => {
    if (!editor || !index) return;
    if (seededRoomRef.current === roomId) return;
    if (urlPreset === "blank") {
      seededRoomRef.current = roomId;
      return;
    }

    const timer = window.setTimeout(() => {
      if (seededRoomRef.current === roomId) return;
      seededRoomRef.current = roomId;
      if (editor.getCurrentPageShapes().length > 0) return;

      const resolvedTask = urlTask ?? getRecommendedTaskScope(index);
      setTaskId(resolvedTask);
      const { nodesPlaced, arrowsCreated } = applyLayoutPreset(editor, index, initialPreset, {
        algorithm: initialAlgo,
        taskId: resolvedTask,
        showArrows: true,
        showAllLinks: false,
        showLabels: false,
        replaceExisting: false,
        recordHistory: false,
      });
      setPresetId(initialPreset);
      setAlgorithm(initialAlgo);
      setStatusNote(`${nodesPlaced}c · ${arrowsCreated}a`);
    }, 180);

    return () => window.clearTimeout(timer);
  }, [editor, index, roomId, initialPreset, initialAlgo, urlPreset, urlTask]);

  const handleSelectPreset = (nextId: LayoutPresetId) => {
    setPresetId(nextId);
    if (!editor || !index) return;
    const { nodesPlaced, arrowsCreated } = applyLayoutPreset(editor, index, nextId, {
      algorithm,
      taskId,
      showArrows: true,
      showAllLinks,
      showLabels,
      replaceExisting: true,
      recordHistory: true,
    });
    setStatusNote(`${nodesPlaced}c · ${arrowsCreated}a`);
  };

  const handleSelectTask = (nextTask: string) => {
    const resolved = nextTask || null;
    setTaskId(resolved);
    if (!editor || !index) return;
    const { nodesPlaced, arrowsCreated } = applyLayoutPreset(editor, index, presetId, {
      algorithm,
      taskId: resolved,
      showArrows: true,
      showAllLinks,
      showLabels,
      replaceExisting: true,
      recordHistory: true,
    });
    setStatusNote(`${nodesPlaced}c · ${arrowsCreated}a`);
  };

  const handleSelectAlgorithm = (nextAlgo: LayoutAlgorithmId) => {
    setAlgorithm(nextAlgo);
    if (!editor || !index) return;
    const { nodesPlaced, arrowsCreated } = applyLayoutPreset(editor, index, presetId, {
      algorithm: nextAlgo,
      taskId,
      showArrows: true,
      showAllLinks,
      showLabels,
      replaceExisting: true,
      recordHistory: true,
    });
    setStatusNote(`${nodesPlaced}c · ${arrowsCreated}a`);
  };

  const handleRelayout = () => {
    if (!editor || !index) return;
    const { nodesMoved, arrowsCreated } = relayoutCurrentCards(editor, index, presetId, {
      algorithm,
      showArrows: true,
      showAllLinks,
      showLabels,
    });
    if (nodesMoved === 0) {
      handleSelectPreset(presetId);
    } else {
      setStatusNote(`${nodesMoved}c · ${arrowsCreated}a`);
    }
  };

  const handleToggleAllLinks = () => {
    const next = !showAllLinks;
    setShowAllLinks(next);
    if (!editor || !index) return;
    editor.run(() => {
      const count = syncRelationArrows(editor, index, {
        presetId,
        showAllLinks: next,
        showLabels,
      });
      setStatusNote(`${count}a`);
    });
  };

  const handleToggleLabels = () => {
    const next = !showLabels;
    setShowLabels(next);
    if (!editor || !index) return;
    editor.run(() => {
      syncRelationArrows(editor, index, {
        presetId,
        showAllLinks,
        showLabels: next,
      });
    });
  };

  const handleFit = () => {
    if (editor) fitCanvasWithInset(editor, 300);
  };

  if (!editor || !index) return null;

  return (
    <div
      ref={containerRef}
      className="pointer-events-none absolute inset-x-0 top-2.5 z-[300] flex flex-col items-center pl-[218px] pr-[162px]"
      aria-label="Discourse layout controls"
    >
      <div className="pointer-events-auto flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto whitespace-nowrap rounded-lg border border-[var(--dg-line)] bg-white/95 px-1.5 py-1 text-[11px] shadow-sm backdrop-blur">
        {taskScopes.length > 0 && (
          <select
            aria-label="Task scope"
            value={taskId ?? ""}
            onChange={(e) => handleSelectTask(e.target.value)}
            className="max-w-[106px] shrink truncate rounded border border-[var(--dg-line)] bg-[var(--dg-bg)] px-1 py-0.5 text-[11px] font-medium text-[var(--dg-ink)] outline-none focus:border-[var(--dg-accent)]"
            title="Scope the canvas to a single research task on large corpora"
          >
            {taskScopes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label} ({t.nodeCount})
              </option>
            ))}
            <option value="">Top hubs across corpus</option>
          </select>
        )}

        <select
          aria-label="Discourse layout preset"
          value={presetId}
          onChange={(e) => handleSelectPreset(e.target.value as LayoutPresetId)}
          className="max-w-[116px] shrink truncate rounded border border-[var(--dg-line)] bg-[var(--dg-bg)] px-1 py-0.5 text-[11px] font-medium text-[var(--dg-ink)] outline-none focus:border-[var(--dg-accent)]"
          title={(availablePresets.find((p) => p.id === presetId) ?? getPreset(presetId)).description}
        >
          {availablePresets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.shortLabel}
            </option>
          ))}
        </select>

        <select
          aria-label="Layout mode"
          value={algorithm}
          onChange={(e) => handleSelectAlgorithm(e.target.value as LayoutAlgorithmId)}
          className="max-w-[138px] shrink truncate rounded border border-[var(--dg-line)] bg-white px-1 py-0.5 text-[11px] font-medium text-[var(--dg-ink)] outline-none focus:border-[var(--dg-accent)]"
          title="Swimlanes (EpiFlow) groups cards into Question/Source frames left-to-right; Force (SMACOF) clusters linked cards organically"
        >
          <option value="epiflow">Swimlanes (EpiFlow)</option>
          <option value="smacof">Force (SMACOF)</option>
        </select>

        <button
          type="button"
          onClick={handleRelayout}
          className="rounded border border-[var(--dg-line)] bg-white px-1.5 py-0.5 text-[11px] font-medium text-[var(--dg-ink)] hover:bg-[var(--dg-bg)]"
          title="Re-run the active layout mode on the cards currently on the canvas"
        >
          Re-layout
        </button>

        <button
          type="button"
          aria-pressed={showAllLinks}
          onClick={handleToggleAllLinks}
          className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${
            showAllLinks
              ? "border-[var(--dg-ink)] bg-[var(--dg-ink)] text-white"
              : "border-[var(--dg-line)] bg-white text-[var(--dg-muted)] hover:text-[var(--dg-ink)]"
          }`}
          title="Show all secondary links permanently instead of revealing them on hover/selection"
        >
          All links
        </button>

        <button
          type="button"
          aria-pressed={showLabels}
          onClick={handleToggleLabels}
          className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${
            showLabels
              ? "border-[var(--dg-accent)] bg-[var(--dg-accent)]/10 text-[var(--dg-accent)]"
              : "border-[var(--dg-line)] bg-white text-[var(--dg-muted)] hover:text-[var(--dg-ink)]"
          }`}
          title="Show relation labels on all arrows (off by default: hover or click a card for verb pills)"
        >
          Labels
        </button>

        <button
          type="button"
          onClick={handleFit}
          className="rounded border border-[var(--dg-line)] bg-white px-1.5 py-0.5 text-[11px] font-medium text-[var(--dg-ink)] hover:bg-[var(--dg-bg)]"
          title="Zoom to fit all shapes"
        >
          Fit
        </button>

        <button
          type="button"
          aria-expanded={showHelp}
          aria-label="Explain layout modes and focus spotlight"
          onClick={() => setShowHelp((v) => !v)}
          className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${
            showHelp
              ? "border-[var(--dg-accent)] bg-[var(--dg-accent)] text-white"
              : "border-[var(--dg-line)] bg-white text-[var(--dg-muted)] hover:text-[var(--dg-ink)]"
          }`}
          title="Explain Swimlanes (EpiFlow), Force (SMACOF), and Focus Spotlight"
        >
          ?
        </button>

        {statusNote && (
          <span className="hidden border-l border-[var(--dg-line)] pl-1.5 font-mono text-[11px] text-[var(--dg-muted)] 2xl:inline">
            {statusNote}
          </span>
        )}
      </div>

      {showHelp && (
        <div
          role="dialog"
          aria-label="Layout and focus guide"
          className="pointer-events-auto mt-1.5 w-[350px] max-w-full rounded-lg border border-[var(--dg-line)] bg-white/95 p-3 text-xs leading-relaxed text-[var(--dg-ink)] shadow-lg backdrop-blur"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--dg-line)] pb-1.5">
            <span className="font-semibold">Layout &amp; Focus Guide</span>
            <button
              type="button"
              onClick={() => setShowHelp(false)}
              aria-label="Close guide"
              className="rounded px-1 text-[var(--dg-muted)] hover:bg-[var(--dg-bg)] hover:text-[var(--dg-ink)]"
            >
              ×
            </button>
          </div>
          <dl className="mt-2 space-y-2">
            <div>
              <dt className="font-semibold text-[var(--dg-ink)]">Swimlanes (EpiFlow · default)</dt>
              <dd className="text-[var(--dg-muted)]">
                Groups cards into Question (or Source) frames flowing left-to-right in causal order (Evidence → Claims →
                Questions), routing orthogonal arrows along open gutters so lines avoid crossing card text.
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-[var(--dg-ink)]">Force (SMACOF)</dt>
              <dd className="text-[var(--dg-muted)]">
                Clusters connected cards organically using stress-majorization without frames — useful for inspecting
                overall graph topology alongside Swimlanes.
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-[var(--dg-ink)]">Focus Spotlight</dt>
              <dd className="text-[var(--dg-muted)]">
                Hover or click any card to dim unrelated cards and reveal hidden cross-links and relation labels.
                Local to your screen — never pollutes undo history or shared sync.
              </dd>
            </div>
          </dl>
        </div>
      )}
    </div>
  );
}
