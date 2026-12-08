import {
  Box,
  createBindingId,
  createShapeId,
  toRichText,
  type Editor,
  type JsonObject,
  type TLArrowBinding,
  type TLArrowShape,
  type TLArrowShapeArrowheadStyle,
  type TLDefaultColorStyle,
  type TLDefaultDashStyle,
  type TLDefaultSizeStyle,
  type TLFrameShape,
  type TLGeoShape,
  type TLParentId,
  type TLShapeId,
  type TLTextShape,
} from "tldraw";
import {
  DISCOURSE_NODE_SHAPE,
  type DiscourseNodeShape,
  type GraphNode,
  type GraphRelation,
} from "@dg/shared";
import type { GraphIndex } from "./graph";

// ============================================================================
// PUBLIC CONTRACT TYPES & PRESETS
// ============================================================================

export type LayoutPresetId = "argument-force" | "disputes-frontier" | "execution-spine" | "full-graph";
export type ForcePresetId = LayoutPresetId;
export type LayoutAlgorithmId = "epiflow" | "smacof";

export type DgCardTier = "driver" | "synthesis" | "claim" | "evidence" | "action" | "process" | "artifact";

export interface LayoutPresetMeta {
  id: LayoutPresetId;
  label: string;
  shortLabel: string;
  description: string;
  /** Backwards-compatible relation set for legacy callers. */
  relationTypes: Set<string>;
}

export interface ArrowRoutingSpec {
  kind: "elbow" | "arc";
  startAnchor: { x: number; y: number };
  endAnchor: { x: number; y: number };
  elbowMidPoint?: number;
  bend?: number;
  labelPosition?: number;
}

export interface ApplyLayoutOptions {
  algorithm?: LayoutAlgorithmId;
  showArrows?: boolean;
  showAllLinks?: boolean;
  showLabels?: boolean;
  replaceExisting?: boolean;
  recordHistory?: boolean;
  /** Optional task scope id (used automatically on large corpora > 90 nodes like LIVES). */
  taskId?: string | null;
}

export interface TaskScopeMeta {
  id: string;
  label: string;
  nodeCount: number;
}

const ARGUMENT_RELS = new Set(["supports", "opposes", "addresses", "request_target", "request_for"]);
const SPINE_RELS = new Set(["next", "follows", "used", "generated", "observation_base", "derivedFrom", "qualifies"]);
const ALL_VISUAL_RELS = new Set([
  "supports",
  "opposes",
  "addresses",
  "next",
  "follows",
  "used",
  "generated",
  "observation_base",
  "derivedFrom",
  "qualifies",
  "request_target",
  "request_for",
]);

/** Matches `DgArrowShapeUtil.configure({ expandElbowLegLength })` in CustomTldrawUtils.tsx. */
const EXPAND_ELBOW_LEG: Record<TLDefaultSizeStyle, number> = {
  s: 16,
  m: 20,
  l: 28,
  xl: 40,
};

export const LAYOUT_PRESETS: LayoutPresetMeta[] = [
  {
    id: "argument-force",
    label: "Inquiry & Argument Map",
    shortLabel: "Inquiry Map",
    description:
      "Question-anchored swimlanes organizing Evidence, Empirical Claims & Disputes, Cross-Cutting Synthesis, and Proposed Follow-On Work.",
    relationTypes: ARGUMENT_RELS,
  },
  {
    id: "disputes-frontier",
    label: "Disputes & Research Frontier",
    shortLabel: "Disputes & Frontier",
    description:
      "Focused view of contested claim diptychs (opposes), their grounding evidence, synthesis frontier, and open action requests.",
    relationTypes: ARGUMENT_RELS,
  },
  {
    id: "execution-spine",
    label: "Execution & Provenance Spine",
    shortLabel: "Execution Spine",
    description:
      "Chronological experimental steps paired with protocols, local artifacts, evidence outputs, and a top rail for shared run-level inputs.",
    relationTypes: SPINE_RELS,
  },
  {
    id: "full-graph",
    label: "Complete Unified Atlas",
    shortLabel: "Unified Atlas",
    description:
      "Complete left-to-right atlas uniting Provenance/Sources with the full Inquiry, Synthesis, and Open Frontier Map.",
    relationTypes: ALL_VISUAL_RELS,
  },
];

export const FORCE_LAYOUT_PRESETS = LAYOUT_PRESETS;
export const DEFAULT_LAYOUT_PRESET: LayoutPresetId = "argument-force";
export const DEFAULT_FORCE_PRESET: LayoutPresetId = DEFAULT_LAYOUT_PRESET;

export function getPreset(id: string | null | undefined): LayoutPresetMeta {
  return LAYOUT_PRESETS.find((p) => p.id === id) ?? LAYOUT_PRESETS[0];
}

// ============================================================================
// GENERAL SCHEMA-AGNOSTIC ROLE HELPERS (ZERO HARDCODED NODE IDs)
// ============================================================================

type SemanticRole = "QUE" | "CLM" | "EVD" | "CVT" | "REQ" | "STU_STEP" | "STU_PROPOSED" | "STU_PARENT" | "PRO" | "SRC";

function roleOfNode(node: GraphNode, index: GraphIndex): SemanticRole {
  const t = index.typesById.get(node.type);
  const base = t?.baseType ?? "";
  const lbl = (t?.label ?? "").toLowerCase();
  if (node.type === "QUE" || base.endsWith("#Question")) return "QUE";
  if (node.type === "CLM" || base.endsWith("#Claim")) return "CLM";
  if (node.type === "EVD" || base.endsWith("#Evidence")) return "EVD";
  if (node.type === "CVT" || lbl.includes("caveat")) return "CVT";
  if (node.type === "REQ") return "REQ";
  if (node.type === "PRO") return "PRO";
  if (node.type === "SRC" || base.endsWith("#Source")) return "SRC";
  if (node.type === "STU") {
    if (node.extras?.studyRole === "parent") return "STU_PARENT";
    if (node.extras?.studyRole === "proposed") return "STU_PROPOSED";
    return "STU_STEP";
  }
  // Pure topology fallback for arbitrary non-MIRA schemas
  const inCount = (index.incoming.get(node.id) ?? []).length;
  const outCount = (index.outgoing.get(node.id) ?? []).length;
  if (outCount === 0 && inCount >= 2) return "QUE";
  if (inCount === 0 && outCount >= 1) return "EVD";
  return "CLM";
}

function isStepStudy(n: GraphNode, index: GraphIndex): boolean {
  return roleOfNode(n, index) === "STU_STEP";
}

function isProposedStudy(n: GraphNode, index: GraphIndex): boolean {
  return roleOfNode(n, index) === "STU_PROPOSED";
}

function isParentStudy(n: GraphNode, index: GraphIndex): boolean {
  return roleOfNode(n, index) === "STU_PARENT";
}

/** Schema-adaptive presets: only surfaces lenses supported by the imported graph's actual node/relation types. */
export function getAvailablePresets(index: GraphIndex): LayoutPresetMeta[] {
  const hasOpposes = index.data.relations.some((r) => r.type === "opposes");
  const hasReqs = index.data.nodes.some((n) => roleOfNode(n, index) === "REQ");
  const hasSteps = index.data.nodes.some((n) => isStepStudy(n, index) || roleOfNode(n, index) === "PRO");
  const hasCaveats = index.data.nodes.some((n) => roleOfNode(n, index) === "CVT");
  const hasSources = index.data.nodes.some((n) => roleOfNode(n, index) === "SRC");

  const inquiryPreset: LayoutPresetMeta =
    hasOpposes || hasReqs
      ? LAYOUT_PRESETS[0]
      : {
          ...LAYOUT_PRESETS[0],
          description: hasCaveats
            ? "Question-anchored swimlanes organizing Evidence, Empirical Claims, Cross-Cutting Synthesis, and qualifying Caveats."
            : "Question-anchored swimlanes organizing Evidence, Empirical Claims, and Cross-Cutting Synthesis.",
        };

  const out: LayoutPresetMeta[] = [inquiryPreset];
  if (hasOpposes || hasReqs) {
    out.push(LAYOUT_PRESETS[1]);
  }
  if (hasSteps) {
    out.push(LAYOUT_PRESETS[2]);
  } else if (hasSources || hasCaveats) {
    out.push({
      ...LAYOUT_PRESETS[2],
      label: hasCaveats ? "Sources, Evidence & Caveats" : "Sources & Evidence Provenance",
      shortLabel: hasCaveats ? "Sources & Caveats" : "Provenance",
      description:
        "Source-anchored provenance swimlanes linking primary Sources to derived Evidence and qualifying Caveats.",
    });
  }
  const unifiedPreset: LayoutPresetMeta =
    hasOpposes || hasReqs
      ? LAYOUT_PRESETS[3]
      : {
          ...LAYOUT_PRESETS[3],
          description: hasCaveats
            ? "Complete left-to-right view uniting Sources, Evidence, Caveats, Claims, and Driving Questions."
            : "Complete left-to-right view uniting Sources, Evidence, Claims, and Driving Questions.",
        };
  out.push(unifiedPreset);
  return out;
}

/** Expand a task's tagged seed nodes by 1-hop epistemic closure (supports -> CLM, derivedFrom -> SRC, qualifies <- CVT). */
export function collectTaskClosureIds(index: GraphIndex, taskId: string): Set<string> {
  const keep = new Set<string>();
  for (const n of index.data.nodes) {
    if (n.tasks.includes(taskId)) keep.add(n.id);
  }
  // 1-hop closure so EVD/QUE task tags pull in their supported Claims, Sources, and Caveats
  for (const r of index.data.relations) {
    if (keep.has(r.source) && (r.type === "supports" || r.type === "opposes" || r.type === "derivedFrom" || r.type === "observation_base")) {
      keep.add(r.destination);
    }
    if (keep.has(r.destination) && (r.type === "addresses" || r.type === "qualifies" || r.type === "grounds")) {
      keep.add(r.source);
    }
  }
  return keep;
}

/** Available task scopes for large corpora (>90 nodes) so initial views stay within human working-memory budgets. */
export function getTaskScopes(index: GraphIndex): TaskScopeMeta[] {
  if (!index.data.tasks.length) return [];
  const scopes: TaskScopeMeta[] = [];
  for (const t of index.data.tasks) {
    const closure = collectTaskClosureIds(index, t.id);
    if (closure.size >= 4) {
      scopes.push({ id: t.id, label: t.label, nodeCount: closure.size });
    }
  }
  return scopes;
}

/** For large corpora (>90 nodes), recommend a clean mid-size task (25–85 nodes) instead of dumping 600+ cards at mount. */
export function getRecommendedTaskScope(index: GraphIndex): string | null {
  if (index.data.nodes.length <= 90) return null;
  const scopes = getTaskScopes(index);
  if (!scopes.length) return null;
  const sweet = scopes
    .filter((s) => s.nodeCount >= 24 && s.nodeCount <= 90)
    .sort((a, b) => Math.abs(a.nodeCount - 50) - Math.abs(b.nodeCount - 50));
  return (sweet[0] ?? scopes[0]).id;
}

function selectNodesForPreset(index: GraphIndex, presetId: LayoutPresetId, taskId?: string | null): GraphNode[] {
  let pool = index.data.nodes.filter((n) => !isParentStudy(n, index));
  if (taskId) {
    const closure = collectTaskClosureIds(index, taskId);
    const scoped = pool.filter((n) => closure.has(n.id));
    if (scoped.length) pool = scoped;
  }

  const MAX_CANVAS_NODES = 160;
  const capIfHuge = (list: GraphNode[]): GraphNode[] => {
    if (list.length <= MAX_CANVAS_NODES) return list;
    // Keep highest-connectivity subgraph when user explicitly requests an unscoped giant corpus
    return [...list]
      .sort((a, b) => {
        const da = (index.incoming.get(a.id)?.length ?? 0) + (index.outgoing.get(a.id)?.length ?? 0);
        const db = (index.incoming.get(b.id)?.length ?? 0) + (index.outgoing.get(b.id)?.length ?? 0);
        return db - da;
      })
      .slice(0, MAX_CANVAS_NODES);
  };

  if (presetId === "argument-force") {
    const core = pool.filter((n) => {
      const r = roleOfNode(n, index);
      return r === "QUE" || r === "CLM" || r === "EVD" || r === "REQ" || r === "STU_PROPOSED";
    });
    return capIfHuge(core.length ? core : pool.slice(0, 80));
  }
  if (presetId === "execution-spine") {
    const hasSteps = pool.some((n) => isStepStudy(n, index) || roleOfNode(n, index) === "PRO");
    const picked = pool.filter((n) => {
      const r = roleOfNode(n, index);
      if (hasSteps) return r === "PRO" || r === "STU_STEP" || r === "SRC" || r === "EVD";
      return r === "SRC" || r === "EVD" || r === "CVT";
    });
    return capIfHuge(picked.length ? picked : pool.slice(0, 80));
  }
  if (presetId === "disputes-frontier") {
    const globalStruct = discoverGlobalStructure(index);
    const keep = new Set<string>();
    const poolIds = new Set(pool.map((n) => n.id));
    for (const r of index.data.relations) {
      if (r.type === "opposes" && poolIds.has(r.source) && poolIds.has(r.destination)) {
        keep.add(r.source);
        keep.add(r.destination);
      }
    }
    for (const n of pool) {
      const role = roleOfNode(n, index);
      if (role === "REQ" || globalStruct.synthesisClaims.has(n.id)) keep.add(n.id);
    }
    for (const id of [...keep]) {
      for (const r of index.incoming.get(id) ?? []) {
        if ((r.type === "supports" || r.type === "opposes") && poolIds.has(r.source)) keep.add(r.source);
      }
      for (const r of index.outgoing.get(id) ?? []) {
        if ((r.type === "addresses" || r.type === "request_for") && poolIds.has(r.destination)) keep.add(r.destination);
      }
    }
    const picked = pool.filter((n) => keep.has(n.id));
    return capIfHuge(picked.length ? picked : pool.slice(0, 40));
  }
  // full-graph: all non-parent nodes (excluding verbose CVT noise unless small, keeping SRC + QUE + CLM + EVD + PRO + STU + REQ)
  const withoutVerboseCvt = pool.length > 80 ? pool.filter((n) => roleOfNode(n, index) !== "CVT") : pool;
  return capIfHuge(withoutVerboseCvt.length ? withoutVerboseCvt : pool);
}

// ============================================================================
// STAGE 1: GLOBAL-INDEX EPISTEMIC ROLE & MOTIF DISCOVERY (ZERO HARDCODING)
// Always runs on the full GraphIndex so filtered presets preserve true roles!
// ============================================================================

interface EmpiricalUnit {
  id: string;
  members: string[];
  isDispute: boolean;
  empQues: string[];
  evds: string[];
}

interface GlobalEpistemicStructure {
  empiricalQues: string[];
  metaQues: string[];
  synthesisClaims: Set<string>;
  apexClaims: Set<string>;
  empiricalClaims: Set<string>;
  disputeDyads: string[][];
  disputePartner: Map<string, string>;
  bridgeClaims: Set<string>;
  nodeTerritories: Map<string, string[]>;
  sharedFixtures: Set<string>;
  orphanSrcs: Set<string>;
  usedByCount: Map<string, number>;
  evdStepBadge: Map<string, string>;
}

function discoverGlobalStructure(index: GraphIndex): GlobalEpistemicStructure {
  const nodes = index.data.nodes.filter((n) => !isParentStudy(n, index));
  const idSet = new Set(nodes.map((n) => n.id));
  const rels = index.data.relations.filter((r) => idSet.has(r.source) && idSet.has(r.destination));

  const outOf = new Map<string, GraphRelation[]>(nodes.map((n) => [n.id, []]));
  const inOf = new Map<string, GraphRelation[]>(nodes.map((n) => [n.id, []]));
  for (const r of rels) {
    outOf.get(r.source)?.push(r);
    inOf.get(r.destination)?.push(r);
  }

  // 1a. Synthesis vs Empirical Claims
  const synthesisClaims = new Set<string>();
  const empiricalClaims = new Set<string>();
  for (const n of nodes) {
    if (roleOfNode(n, index) !== "CLM") continue;
    const inc = inOf.get(n.id) ?? [];
    const hasEvd = inc.some(
      (r) => (r.type === "supports" || r.type === "opposes") && roleOfNode(index.nodesById.get(r.source)!, index) === "EVD",
    );
    const hasClm = inc.some(
      (r) => r.type === "supports" && roleOfNode(index.nodesById.get(r.source)!, index) === "CLM",
    );
    if (hasClm && !hasEvd) synthesisClaims.add(n.id);
    else empiricalClaims.add(n.id);
  }

  // 1b. Empirical vs Meta-Synthesis Questions
  const ques = nodes.filter((n) => roleOfNode(n, index) === "QUE");
  const empiricalQues: string[] = [];
  const metaQues: string[] = [];
  const metaQueAddrCount = new Map<string, number>();
  for (const q of ques) {
    const addrClms = (inOf.get(q.id) ?? []).filter((r) => r.type === "addresses").map((r) => r.source);
    const hasEmpirical = addrClms.some((cid) => empiricalClaims.has(cid));
    if (hasEmpirical || addrClms.length === 0) {
      empiricalQues.push(q.id);
    } else {
      metaQues.push(q.id);
      metaQueAddrCount.set(q.id, addrClms.length);
    }
  }
  const empQueSet = new Set(empiricalQues);
  const metaQueSet = new Set(metaQues);

  // 1c. Apex frontier synthesis claims (synthesis with 0 outgoing supports, addressing a solo meta-QUE or >=2 REQs)
  const apexClaims = new Set<string>();
  for (const cid of synthesisClaims) {
    const out = outOf.get(cid) ?? [];
    const inc = inOf.get(cid) ?? [];
    const hasOutSupport = out.some((r) => r.type === "supports");
    if (hasOutSupport) continue;
    const reqCount = inc.filter((r) => r.type === "request_target").length;
    const addressesSoloMeta = out.some(
      (r) => r.type === "addresses" && metaQueSet.has(r.destination) && (metaQueAddrCount.get(r.destination) ?? 99) === 1,
    );
    if (addressesSoloMeta || reqCount >= 2) apexClaims.add(cid);
  }

  // 1d. Locked Dispute Diptychs (connected components of CLM --opposes--> CLM)
  const oppAdj = new Map<string, Set<string>>();
  for (const r of rels) {
    if (
      r.type === "opposes" &&
      roleOfNode(index.nodesById.get(r.source)!, index) === "CLM" &&
      roleOfNode(index.nodesById.get(r.destination)!, index) === "CLM"
    ) {
      (oppAdj.get(r.source) ?? oppAdj.set(r.source, new Set()).get(r.source)!).add(r.destination);
      (oppAdj.get(r.destination) ?? oppAdj.set(r.destination, new Set()).get(r.destination)!).add(r.source);
    }
  }
  const disputeDyads: string[][] = [];
  const disputePartner = new Map<string, string>();
  const seenOpp = new Set<string>();
  for (const cid of oppAdj.keys()) {
    if (seenOpp.has(cid)) continue;
    const comp: string[] = [];
    const queue = [cid];
    seenOpp.add(cid);
    while (queue.length) {
      const u = queue.shift()!;
      comp.push(u);
      for (const v of oppAdj.get(u) ?? []) {
        if (!seenOpp.has(v)) {
          seenOpp.add(v);
          queue.push(v);
        }
      }
    }
    comp.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    disputeDyads.push(comp);
    if (comp.length >= 2) {
      for (let i = 0; i < comp.length; i++) {
        disputePartner.set(comp[i], comp[(i + 1) % comp.length]);
      }
    }
  }

  // 1e. Direct Bridge Claims & Territory Ownership metadata
  // Primary: explicit `addresses` (CLM -> QUE, standard MIRA/DG).
  // Fallback: when a graph has QUE + CLM with 0 direct `addresses` edges (e.g. OASIS LIVES),
  // infer QUE <-> CLM territory ownership via 2-hop shared Source mentions, derivedFrom, and task affinity!
  const directAddressesCount = rels.filter((r) => r.type === "addresses").length;
  const inferredClaimQues = new Map<string, string[]>();
  if (ques.length > 0 && directAddressesCount === 0) {
    const srcQues = new Map<string, Set<string>>();
    const srcClms = new Map<string, Set<string>>();
    for (const r of rels) {
      if (r.type === "mentions") {
        const dst = index.nodesById.get(r.destination);
        if (!dst) continue;
        const dr = roleOfNode(dst, index);
        if (dr === "QUE") (srcQues.get(r.source) ?? srcQues.set(r.source, new Set()).get(r.source)!).add(r.destination);
        else if (dr === "CLM") (srcClms.get(r.source) ?? srcClms.set(r.source, new Set()).get(r.source)!).add(r.destination);
      }
    }
    const queByTask = new Map<string, string[]>();
    for (const q of ques) {
      for (const tk of q.tasks) {
        (queByTask.get(tk) ?? queByTask.set(tk, []).get(tk)!).push(q.id);
      }
    }
    for (const n of nodes) {
      if (roleOfNode(n, index) !== "CLM") continue;
      const scores = new Map<string, number>();
      const bump = (qid: string, w: number) => scores.set(qid, (scores.get(qid) ?? 0) + w);
      // 2-hop via SRC --mentions--> CLM & SRC --mentions--> QUE
      for (const r of inOf.get(n.id) ?? []) {
        if (r.type === "mentions") {
          for (const qid of srcQues.get(r.source) ?? []) bump(qid, 3.0);
        }
        // 3-hop via EVD --supports--> CLM & EVD --derivedFrom/observation_base--> SRC --mentions--> QUE
        if (r.type === "supports" || r.type === "opposes") {
          const evd = index.nodesById.get(r.source);
          if (evd) {
            for (const er of outOf.get(evd.id) ?? []) {
              if (er.type === "derivedFrom" || er.type === "observation_base") {
                for (const qid of srcQues.get(er.destination) ?? []) bump(qid, 2.0);
              }
            }
            for (const tk of evd.tasks) {
              for (const qid of queByTask.get(tk) ?? []) bump(qid, 0.5);
            }
          }
        }
      }
      if (scores.size) {
        const ranked = [...scores.entries()].sort((a, b) =>
          Math.abs(b[1] - a[1]) > 1e-6 ? b[1] - a[1] : a[0].localeCompare(b[0], undefined, { numeric: true }),
        );
        const topScore = ranked[0][1];
        const picked = [ranked[0][0]];
        if (ranked.length >= 2 && ranked[1][1] >= topScore * 0.85 && ranked[1][1] >= 3.0) {
          picked.push(ranked[1][0]);
        }
        picked.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        inferredClaimQues.set(n.id, picked);
      }
    }
  }

  const bridgeClaims = new Set<string>();
  const nodeTerritories = new Map<string, string[]>();
  for (const n of nodes) {
    const role = roleOfNode(n, index);
    if (role === "QUE") {
      nodeTerritories.set(n.id, [n.id]);
    } else if (role === "CLM") {
      const directQs = (outOf.get(n.id) ?? [])
        .filter((r) => r.type === "addresses")
        .map((r) => r.destination)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const qs = directQs.length ? directQs : (inferredClaimQues.get(n.id) ?? []);
      const empQs = qs.filter((q) => empQueSet.has(q));
      if (empQs.length >= 2 || qs.length >= 2) bridgeClaims.add(n.id);
      if (qs.length) nodeTerritories.set(n.id, qs);
    }
  }
  // Propagate territories onto EVDs from their supported/opposed claims
  for (const n of nodes) {
    if (roleOfNode(n, index) !== "EVD") continue;
    const qs = new Set<string>();
    for (const r of outOf.get(n.id) ?? []) {
      if (r.type === "supports" || r.type === "opposes") {
        for (const q of nodeTerritories.get(r.destination) ?? []) qs.add(q);
      }
    }
    if (qs.size) nodeTerritories.set(n.id, [...qs].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
  }

  // 1f. Shared Execution Infrastructure Fixtures & Orphan SRCs + Step badges on EVDs
  const sharedFixtures = new Set<string>();
  const orphanSrcs = new Set<string>();
  const usedByCount = new Map<string, number>();
  for (const n of nodes) {
    if (roleOfNode(n, index) !== "SRC") continue;
    const inc = inOf.get(n.id) ?? [];
    const obsCount = inc.filter((r) => r.type === "observation_base" || r.type === "derivedFrom").length;
    const usedCount = inc.filter((r) => r.type === "used").length;
    const genCount = inc.filter((r) => r.type === "generated").length;
    if (usedCount > 0) usedByCount.set(n.id, usedCount);
    if (obsCount === 0 && usedCount >= 2) sharedFixtures.add(n.id);
    else if (obsCount === 0 && usedCount === 0 && genCount === 0) orphanSrcs.add(n.id);
  }

  const evdStepBadge = new Map<string, string>();
  for (const r of index.data.relations) {
    if (r.type === "grounds") {
      const stepNode = index.nodesById.get(r.source);
      const stepNo = stepNode?.extras?.stepNumber;
      if (typeof stepNo === "number") evdStepBadge.set(r.destination, `Step ${stepNo}`);
      else if (stepNode) evdStepBadge.set(r.destination, stepNode.id);
    }
  }

  return {
    empiricalQues,
    metaQues,
    synthesisClaims,
    apexClaims,
    empiricalClaims,
    disputeDyads,
    disputePartner,
    bridgeClaims,
    nodeTerritories,
    sharedFixtures,
    orphanSrcs,
    usedByCount,
    evdStepBadge,
  };
}

// ============================================================================
// RELATION POLICY (SHARED WITH FocusEdgeOverlay)
// ============================================================================

export function getPresetRelationPolicy(
  index: GraphIndex,
  presetId: LayoutPresetId,
  showAllLinks: boolean,
): { backboneRelIds: Set<string>; focusOnlyRelIds: Set<string> } {
  const preset = getPreset(presetId);
  const globalStruct = discoverGlobalStructure(index);

  const backboneRelIds = new Set<string>();
  const focusOnlyRelIds = new Set<string>();

  for (const r of index.data.relations) {
    if (!preset.relationTypes.has(r.type)) {
      // Cross-preset provenance / mention edges stay focus-only when both endpoints are placed
      if (r.type === "grounds" || r.type === "mentions" || r.type === "derivedFrom" || r.type === "observation_base") {
        focusOnlyRelIds.add(r.id);
      }
      continue;
    }

    let isSecondary = false;
    if (presetId === "argument-force" || presetId === "disputes-frontier") {
      // H7 + H10: Single-QUE addresses encoded by Territory Frame containment; request_target revealed on focus
      if (r.type === "addresses" || r.type === "request_target") isSecondary = true;
    } else if (presetId === "execution-spine") {
      // H8: Shared run-level infrastructure rail rays (`SRC-1,2,3`) revealed on hover/focus
      if (r.type === "used" && globalStruct.sharedFixtures.has(r.destination)) isSecondary = true;
    } else if (presetId === "full-graph") {
      // Unified Atlas: clean argument + spine backbones at rest; cross-seam observation_base/derivedFrom, addresses, request_target, and shared-fixture used on focus
      if (
        r.type === "addresses" ||
        r.type === "request_target" ||
        r.type === "observation_base" ||
        r.type === "derivedFrom" ||
        (r.type === "used" && globalStruct.sharedFixtures.has(r.destination))
      ) {
        isSecondary = true;
      }
    }

    if (showAllLinks || !isSecondary) {
      backboneRelIds.add(r.id);
    } else {
      focusOnlyRelIds.add(r.id);
    }
  }

  return { backboneRelIds, focusOnlyRelIds };
}

// ============================================================================
// TIERED CARD DIMENSIONS & METADATA (H3: SALIENCE PROPORTIONAL TO EPISTEMIC RANK)
// ============================================================================

export function tierOfNode(node: GraphNode, index: GraphIndex, g: GlobalEpistemicStructure): DgCardTier {
  const role = roleOfNode(node, index);
  if (role === "QUE") return "driver";
  if (role === "CLM") return g.synthesisClaims.has(node.id) ? "synthesis" : "claim";
  if (role === "EVD") return "evidence";
  if (role === "REQ" || role === "STU_PROPOSED") return "action";
  if (role === "PRO" || role === "STU_STEP" || role === "STU_PARENT") return "process";
  return "artifact";
}

function sizeForTier(tier: DgCardTier, isMetaQue = false): { w: number; h: number } {
  switch (tier) {
    case "driver":
      return isMetaQue ? { w: 310, h: 136 } : { w: 310, h: 156 };
    case "synthesis":
      return { w: 310, h: 148 };
    case "claim":
      return { w: 285, h: 138 };
    case "evidence":
      return { w: 250, h: 96 };
    case "action":
      return { w: 240, h: 94 };
    case "process":
    case "artifact":
    default:
      return { w: 245, h: 104 };
  }
}

function buildNodeMeta(node: GraphNode, index: GraphIndex, g: GlobalEpistemicStructure): JsonObject {
  const tier = tierOfNode(node, index, g);
  const meta: JsonObject = {
    dgAutoNode: true,
    dgTier: tier,
  };
  if (g.synthesisClaims.has(node.id)) {
    meta.dgIsSynthesis = true;
    meta.dgIsApex = g.apexClaims.has(node.id);
  }
  if (g.bridgeClaims.has(node.id)) meta.dgIsBridge = true;
  const terrs = g.nodeTerritories.get(node.id);
  if (terrs?.length) meta.dgTerritories = terrs;
  const partner = g.disputePartner.get(node.id);
  if (partner) meta.dgDisputePartner = partner;
  const stepBadge = g.evdStepBadge.get(node.id);
  if (stepBadge) meta.dgStepBadge = stepBadge;
  const usedCnt = g.usedByCount.get(node.id);
  if (usedCnt && g.sharedFixtures.has(node.id)) meta.dgUsedByCount = usedCnt;
  return meta;
}

// ============================================================================
// EXACT RIVER-ROUTING CHANNEL TRACK ASSIGNER (CROSSING-MINIMIZING elbowMidPoint)
// ============================================================================

interface GutterEdge {
  id: string;
  y1: number;
  y2: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Exact crossing-minimizing orthogonal track assigner for an open vertical gutter.
 * Orders falling edges (y2 > y1) descending-y1 and rising edges (y2 < y1) ascending-y1,
 * refines with exact pairwise orthogonal-crossing insertion sifting, and compacts
 * non-overlapping vertical spans into minimal discrete parallel X-tracks.
 */
function assignRiverTracks(edges: GutterEdge[], xMin: number, xMax: number): Map<string, number> {
  const jogs = edges.filter((e) => Math.abs(e.y2 - e.y1) > 2);
  const trackX = new Map<string, number>();
  if (!jogs.length) return trackX;

  const pairCost = (a: GutterEdge, b: GutterEdge): number => {
    let c = 0;
    const aLo = Math.min(a.y1, a.y2);
    const aHi = Math.max(a.y1, a.y2);
    const bLo = Math.min(b.y1, b.y2);
    const bHi = Math.max(b.y1, b.y2);
    if (b.y1 > aLo + 0.5 && b.y1 < aHi - 0.5) c++;
    if (a.y2 > bLo + 0.5 && a.y2 < bHi - 0.5) c++;
    return c;
  };

  const order = [...jogs].sort((a, b) => {
    const da = Math.sign(a.y2 - a.y1);
    const db = Math.sign(b.y2 - b.y1);
    if (da !== db) return da - db;
    return da < 0 ? a.y1 - b.y1 : b.y1 - a.y1;
  });

  // Exact O(E^2)-per-round incremental insertion sifting (mathematically identical to full recomputation,
  // but evaluates every insertion position in one O(E) sweep so even 600+ edges finish in <15 ms).
  const maxRounds = order.length <= 120 ? 6 : order.length <= 320 ? 2 : 1;
  for (let round = 0; round < maxRounds; round++) {
    let improved = false;
    for (const item of [...order]) {
      const idx = order.indexOf(item);
      order.splice(idx, 1);
      const m = order.length;
      let curCost = 0;
      for (let j = 0; j < m; j++) curCost += pairCost(item, order[j]);
      let bestCost = curCost;
      let bestIdx = 0;
      let origCost = idx === 0 ? curCost : Infinity;
      for (let p = 0; p < m; p++) {
        curCost += pairCost(order[p], item) - pairCost(item, order[p]);
        const pos = p + 1;
        if (pos === idx) origCost = curCost;
        if (curCost < bestCost) {
          bestCost = curCost;
          bestIdx = pos;
        }
      }
      if (bestCost < origCost) {
        order.splice(bestIdx, 0, item);
        improved = true;
      } else {
        order.splice(idx, 0, item);
      }
    }
    if (!improved) break;
  }

  // DAG longest-path lane compaction preserving relative track order of overlapping vertical intervals
  const n = order.length;
  const lane = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const aiLo = Math.min(order[i].y1, order[i].y2) - 8;
    const aiHi = Math.max(order[i].y1, order[i].y2) + 8;
    for (let j = 0; j < i; j++) {
      const ajLo = Math.min(order[j].y1, order[j].y2) - 8;
      const ajHi = Math.max(order[j].y1, order[j].y2) + 8;
      const overlaps = !(aiHi < ajLo || ajHi < aiLo);
      if (overlaps && lane[i] <= lane[j]) lane[i] = lane[j] + 1;
    }
  }
  const numTracks = Math.max(1, ...lane) + 1;
  const span = Math.max(16, xMax - xMin);
  for (let i = 0; i < n; i++) {
    const f = numTracks === 1 ? 0.5 : 0.08 + (lane[i] / (numTracks - 1)) * 0.84;
    trackX.set(order[i].id, xMin + f * span);
  }
  return trackX;
}

// ============================================================================
// LAYOUT PLAN OUTPUT DATA STRUCTURES
// ============================================================================

interface BoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface FramePlan {
  key: string;
  name: string;
  color: TLDefaultColorStyle;
  kind: "territory" | "bridge" | "synthesis" | "action" | "infra-rail" | "execution-wing";
  x: number;
  y: number;
  w: number;
  h: number;
  memberNodeIds: string[];
}

interface CalloutPlan {
  parentFrameKey: string | null;
  x: number; // page-space coordinates; converted to frame-local on creation
  y: number;
  w: number;
  h: number;
  label: string;
}

interface StageHeaderPlan {
  x: number;
  y: number;
  w: number;
  text: string;
}

interface LayoutPlan {
  positions: Map<string, BoxRect>;
  frames: FramePlan[];
  callouts: CalloutPlan[];
  stageHeaders: StageHeaderPlan[];
  arrowSpecs: Map<string, ArrowRoutingSpec>;
}

// ============================================================================
// STAGE 2: EXACT 1D TERRITORY ORDERING (EXHAUSTIVE <= 8, 2-OPT > 8)
// ============================================================================

function orderEmpiricalTerritories(
  empiricalQues: string[],
  bridgeUnits: EmpiricalUnit[],
  synthesisClaims: Set<string>,
  metaQues: string[],
  claimToUnit: Map<string, number>,
  units: EmpiricalUnit[],
  inOf: Map<string, GraphRelation[]>,
): string[] {
  const qs = [...empiricalQues];
  if (qs.length <= 2) return qs;

  const W = new Map<string, number>();
  const addW = (a: string, b: string, w: number) => {
    if (a === b) return;
    const k = a < b ? `${a}|${b}` : `${b}|${a}`;
    W.set(k, (W.get(k) ?? 0) + w);
  };

  for (const u of bridgeUnits) {
    for (let i = 0; i < u.empQues.length; i++) {
      for (let j = i + 1; j < u.empQues.length; j++) addW(u.empQues[i], u.empQues[j], 6.0);
    }
  }

  const synthFeedQues = new Map<string, string[]>();
  for (const sid of synthesisClaims) {
    const fq = new Set<string>();
    for (const r of inOf.get(sid) ?? []) {
      if (r.type === "supports" && claimToUnit.has(r.source)) {
        const u = units[claimToUnit.get(r.source)!];
        if (u.empQues.length === 1) fq.add(u.empQues[0]);
      }
    }
    const arr = [...fq];
    synthFeedQues.set(sid, arr);
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) addW(arr[i], arr[j], 2.0);
    }
  }

  for (const mq of metaQues) {
    const fq = new Set<string>();
    for (const r of inOf.get(mq) ?? []) {
      if (r.type === "addresses" && synthFeedQues.has(r.source)) {
        for (const eq of synthFeedQues.get(r.source)!) fq.add(eq);
      }
    }
    const arr = [...fq];
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) addW(arr[i], arr[j], 3.5);
    }
  }

  const scorePerm = (perm: string[]): number => {
    let cost = 0;
    for (let i = 0; i < perm.length; i++) {
      for (let j = i + 1; j < perm.length; j++) {
        const k = perm[i] < perm[j] ? `${perm[i]}|${perm[j]}` : `${perm[j]}|${perm[i]}`;
        cost += (W.get(k) ?? 0) * (j - i) * (j - i);
      }
    }
    // Canonical tie-breaker so reverse flip doesn't randomly oscillate
    if (perm[0] > perm[perm.length - 1]) cost += 0.001;
    return cost;
  };

  if (qs.length <= 8) {
    let best = [...qs];
    let bestScore = Infinity;
    const permute = (arr: string[], l: number) => {
      if (l === arr.length) {
        const sc = scorePerm(arr);
        if (sc < bestScore) {
          bestScore = sc;
          best = [...arr];
        }
        return;
      }
      for (let i = l; i < arr.length; i++) {
        [arr[l], arr[i]] = [arr[i], arr[l]];
        permute(arr, l + 1);
        [arr[l], arr[i]] = [arr[i], arr[l]];
      }
    };
    permute([...qs], 0);
    return best;
  }

  // 2-opt local search for large graphs (>8 empirical questions), strictly bounded
  const cur = [...qs];
  let curScore = scorePerm(cur);
  for (let pass = 0; pass < 40; pass++) {
    let improved = false;
    for (let i = 0; i < cur.length; i++) {
      for (let j = i + 1; j < cur.length; j++) {
        [cur[i], cur[j]] = [cur[j], cur[i]];
        const sc = scorePerm(cur);
        if (sc < curScore - 1e-6) {
          curScore = sc;
          improved = true;
        } else {
          [cur[i], cur[j]] = [cur[j], cur[i]];
        }
      }
    }
    if (!improved) break;
  }
  return cur;
}

// ============================================================================
// STAGE 3–6A: EPIFLOW V3 ARGUMENT / DISPUTES SWIMLANE LAYOUT
// ============================================================================

const TERRITORY_FRAME_COLORS: TLDefaultColorStyle[] = ["light-blue", "yellow", "light-green", "light-violet", "orange"];

function truncateHeading(s: string, maxLen = 32): string {
  const clean = s.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(" ");
  const trimmed = (lastSpace >= Math.floor(maxLen * 0.5) ? slice.slice(0, lastSpace) : slice.slice(0, maxLen - 1))
    .replace(/[,:;(\-–—]+$/, "")
    .trim();
  return `${trimmed}…`;
}

function computeEpiFlowArgumentPlan(
  index: GraphIndex,
  nodes: GraphNode[],
  presetId: LayoutPresetId,
  globalStruct: GlobalEpistemicStructure,
  originX = 0,
): LayoutPlan {
  const idSet = new Set(nodes.map((n) => n.id));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const rels = index.data.relations.filter(
    (r) => idSet.has(r.source) && idSet.has(r.destination) && ARGUMENT_RELS.has(r.type),
  );

  const outOf = new Map<string, GraphRelation[]>(nodes.map((n) => [n.id, []]));
  const inOf = new Map<string, GraphRelation[]>(nodes.map((n) => [n.id, []]));
  for (const r of rels) {
    outOf.get(r.source)?.push(r);
    inOf.get(r.destination)?.push(r);
  }

  // Project Global Epistemic Roles onto active nodes
  const synthesisClaims = new Set([...globalStruct.synthesisClaims].filter((id) => idSet.has(id)));
  const empiricalClaims = new Set([...globalStruct.empiricalClaims].filter((id) => idSet.has(id)));
  const empiricalQues = globalStruct.empiricalQues.filter((id) => idSet.has(id));
  const metaQues = globalStruct.metaQues.filter((id) => idSet.has(id));
  const empQueSet = new Set(empiricalQues);

  // Build Empirical Macro-Units (single Claims + Locked Dispute Diptychs)
  const claimToDyad = new Map<string, number>();
  globalStruct.disputeDyads.forEach((d, dIdx) => {
    for (const m of d) claimToDyad.set(m, dIdx);
  });

  const units: EmpiricalUnit[] = [];
  const claimToUnit = new Map<string, number>();
  const addedDyads = new Set<number>();

  const claimEmpQues = (cid: string): string[] => {
    const qSet = new Set<string>();
    for (const r of outOf.get(cid) ?? []) {
      if (r.type === "addresses" && empQueSet.has(r.destination)) qSet.add(r.destination);
    }
    if (!qSet.size) {
      for (const qid of globalStruct.nodeTerritories.get(cid) ?? []) {
        if (empQueSet.has(qid)) qSet.add(qid);
      }
    }
    return [...qSet].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  };

  for (const cid of empiricalClaims) {
    if (claimToDyad.has(cid)) {
      const dIdx = claimToDyad.get(cid)!;
      if (addedDyads.has(dIdx)) continue;
      addedDyads.add(dIdx);
      const members = globalStruct.disputeDyads[dIdx].filter((id) => idSet.has(id));
      const qSet = new Set<string>();
      for (const m of members) {
        for (const qid of claimEmpQues(m)) qSet.add(qid);
      }
      const u: EmpiricalUnit = {
        id: `DYAD:${members.join("+")}`,
        members,
        isDispute: members.length >= 2,
        empQues: [...qSet].sort(),
        evds: [],
      };
      const ui = units.length;
      units.push(u);
      for (const m of members) claimToUnit.set(m, ui);
    } else {
      const u: EmpiricalUnit = { id: cid, members: [cid], isDispute: false, empQues: claimEmpQues(cid), evds: [] };
      const ui = units.length;
      units.push(u);
      claimToUnit.set(cid, ui);
    }
  }

  // Contract private EVD leaves onto their Empirical Unit
  const orphanEvds: string[] = [];
  for (const n of nodes) {
    if (roleOfNode(n, index) !== "EVD") continue;
    const tUnits = new Set<number>();
    for (const r of outOf.get(n.id) ?? []) {
      if ((r.type === "supports" || r.type === "opposes") && claimToUnit.has(r.destination)) {
        tUnits.add(claimToUnit.get(r.destination)!);
      }
    }
    if (tUnits.size === 1) {
      units[[...tUnits][0]].evds.push(n.id);
    } else if (tUnits.size >= 2) {
      // Attach multi-unit EVD to the first unit so it stays cleanly in Col 1
      units[[...tUnits][0]].evds.push(n.id);
    } else {
      orphanEvds.push(n.id);
    }
  }

  const territoryUnits = new Map<string, EmpiricalUnit[]>(empiricalQues.map((q) => [q, []]));
  const bridgeUnits: EmpiricalUnit[] = [];
  for (const u of units) {
    if (u.empQues.length === 1) territoryUnits.get(u.empQues[0])?.push(u);
    else bridgeUnits.push(u);
  }

  // Stage 2: Exact 1D Empirical Territory Ordering + Adjacent Bridge Seams
  const empOrder = orderEmpiricalTerritories(
    empiricalQues,
    bridgeUnits,
    synthesisClaims,
    metaQues,
    claimToUnit,
    units,
    inOf,
  );
  const empPos = new Map(empOrder.map((q, i) => [q, i]));

  const seamAfter = new Map<number, EmpiricalUnit[]>();
  const globalBridges: EmpiricalUnit[] = [];
  for (const bu of bridgeUnits) {
    const idxs = bu.empQues
      .map((q) => empPos.get(q))
      .filter((x): x is number => x !== undefined)
      .sort((a, b) => a - b);
    if (idxs.length === 2 && idxs[1] === idxs[0] + 1) {
      (seamAfter.get(idxs[0]) ?? seamAfter.set(idxs[0], []).get(idxs[0])!).push(bu);
    } else {
      globalBridges.push(bu);
    }
  }

  interface Zone1Band {
    kind: "territory" | "bridge";
    queId?: string;
    queIds: string[];
    units: EmpiricalUnit[];
    colorIdx: number;
  }
  const zone1Bands: Zone1Band[] = [];
  empOrder.forEach((qid, idx) => {
    const us = territoryUnits.get(qid) ?? [];
    if (us.length > 0 || byId.has(qid)) {
      zone1Bands.push({ kind: "territory", queId: qid, queIds: [qid], units: [...us], colorIdx: idx });
    }
    if (seamAfter.has(idx)) {
      zone1Bands.push({
        kind: "bridge",
        queIds: [empOrder[idx], empOrder[idx + 1]],
        units: seamAfter.get(idx)!,
        colorIdx: idx,
      });
    }
  });
  if (globalBridges.length) {
    zone1Bands.push({ kind: "bridge", queIds: [], units: globalBridges, colorIdx: 0 });
  }

  // Order Zone 2 (Synthesis & Meta-QUE blocks) by Zone 1 band barycenter
  const unitBandIdx = new Map<string, number>();
  zone1Bands.forEach((b, bi) => {
    for (const u of b.units) for (const m of u.members) unitBandIdx.set(m, bi);
  });

  const synthToMeta = new Map<string, string[]>();
  for (const mq of metaQues) {
    for (const r of inOf.get(mq) ?? []) {
      if (r.type === "addresses" && synthesisClaims.has(r.source)) {
        (synthToMeta.get(r.source) ?? synthToMeta.set(r.source, []).get(r.source)!).push(mq);
      }
    }
  }

  const synthBary = new Map<string, number>();
  for (const sid of synthesisClaims) {
    const fs = (inOf.get(sid) ?? [])
      .filter((r) => r.type === "supports" && unitBandIdx.has(r.source))
      .map((r) => unitBandIdx.get(r.source)!);
    synthBary.set(sid, fs.length ? fs.reduce((s, v) => s + v, 0) / fs.length : 1.5);
  }

  interface Zone2Block {
    kind: "meta" | "synth";
    queId: string | null;
    claims: string[];
    bary: number;
  }
  const claimedS = new Set<string>();
  const zone2Blocks: Zone2Block[] = [];
  for (const mq of metaQues) {
    const ms = [...synthesisClaims].filter((sid) => (synthToMeta.get(sid) ?? []).includes(mq));
    ms.sort((a, b) => (synthBary.get(a) ?? 0) - (synthBary.get(b) ?? 0));
    for (const m of ms) claimedS.add(m);
    const avgB = ms.length ? ms.reduce((s, m) => s + (synthBary.get(m) ?? 0), 0) / ms.length : 1.5;
    zone2Blocks.push({ kind: "meta", queId: mq, claims: ms, bary: avgB });
  }
  for (const sid of synthesisClaims) {
    if (!claimedS.has(sid)) {
      zone2Blocks.push({ kind: "synth", queId: null, claims: [sid], bary: synthBary.get(sid) ?? 1.5 });
    }
  }
  zone2Blocks.sort((a, b) => a.bary - b.bary);
  const z2Order = zone2Blocks.flatMap((b) => b.claims);
  const z2Pos = new Map(z2Order.map((c, i) => [c, i]));

  // Stage 4: Intra-Territory Unit Ordering & Dispute Diptych Internal Flip Optimization
  for (const band of zone1Bands) {
    const us = band.units;
    if (!us.length) continue;
    const bandMembers = new Set(us.flatMap((u) => u.members));
    const intraSupports = rels.filter(
      (r) => r.type === "supports" && bandMembers.has(r.source) && bandMembers.has(r.destination),
    );

    const evalBand = (seq: EmpiricalUnit[]): number => {
      const flat = seq.flatMap((u) => u.members);
      const pos = new Map(flat.map((c, i) => [c, i]));
      let cost = 0;
      const outE: [number, number][] = [];
      for (const c of flat) {
        for (const r of outOf.get(c) ?? []) {
          if (r.type === "supports" && z2Pos.has(r.destination)) {
            outE.push([pos.get(c)!, z2Pos.get(r.destination)!]);
          }
        }
      }
      for (let i = 0; i < outE.length; i++) {
        for (let j = i + 1; j < outE.length; j++) {
          if ((outE[i][0] - outE[j][0]) * (outE[i][1] - outE[j][1]) < 0) cost += 10;
        }
      }
      for (const r of intraSupports) {
        const d = Math.abs((pos.get(r.source) ?? 0) - (pos.get(r.destination) ?? 0));
        if (d > 1) cost += (d - 1) * 15;
      }
      for (const [ci, zi] of outE) {
        cost += Math.abs(ci / Math.max(1, flat.length - 1) - zi / Math.max(1, z2Order.length - 1)) * 2.5;
      }
      return cost;
    };

    if (us.length <= 6) {
      let bestCfg = us.map((u) => ({ ...u, members: [...u.members] }));
      let bestSc = Infinity;
      const perm = (arr: EmpiricalUnit[], l: number) => {
        if (l === arr.length) {
          const dIdxs = arr.map((u, idx) => (u.isDispute ? idx : -1)).filter((x) => x >= 0);
          const combos = 1 << Math.min(dIdxs.length, 5);
          for (let mask = 0; mask < combos; mask++) {
            const cand = arr.map((u, idx) => {
              const dp = dIdxs.indexOf(idx);
              const flip = dp >= 0 && ((mask >> dp) & 1) === 1;
              return { ...u, members: flip ? [...u.members].reverse() : [...u.members] };
            });
            const sc = evalBand(cand);
            if (sc < bestSc) {
              bestSc = sc;
              bestCfg = cand;
            }
          }
          return;
        }
        for (let i = l; i < arr.length; i++) {
          [arr[l], arr[i]] = [arr[i], arr[l]];
          perm(arr, l + 1);
          [arr[l], arr[i]] = [arr[i], arr[l]];
        }
      };
      perm([...us], 0);
      band.units = bestCfg;
    }

    // Order each unit's EVDs to align with member order (eliminating avoidable local crossings)
    for (const u of band.units) {
      const mp = new Map(u.members.map((m, i) => [m, i]));
      u.evds.sort((a, b) => {
        const tA = (outOf.get(a) ?? []).filter((r) => mp.has(r.destination)).map((r) => mp.get(r.destination)!);
        const tB = (outOf.get(b) ?? []).filter((r) => mp.has(r.destination)).map((r) => mp.get(r.destination)!);
        const aA = tA.length ? tA.reduce((s, v) => s + v, 0) / tA.length : 0;
        const aB = tB.length ? tB.reduce((s, v) => s + v, 0) / tB.length : 0;
        return Math.abs(aA - aB) > 1e-6 ? aA - aB : a.localeCompare(b, undefined, { numeric: true });
      });
    }
  }

  // Stage 5: Swimlane Coordinate Assignment & Frame Geometry (Honoring #29 gapY >= 48px!)
  const queSz = sizeForTier("driver", false);
  const metaQueSz = sizeForTier("driver", true);
  const evdSz = sizeForTier("evidence");
  const clmSz = sizeForTier("claim");
  const synthSz = sizeForTier("synthesis");
  const actSz = sizeForTier("action");

  const framePadX = 28;
  const framePadTop = 36; // clear space below native FrameHeading
  const framePadBot = 28;
  const evdClmGutter = 196; // wide open gutter for river-routed EVD -> CLM elbows & verb pills
  const clmQueGutter = 188; // wide open gutter for CLM -> QUE addresses rays & verb pills
  const zone12Gutter = 236; // wide open gutter for Empirical CLM -> Synthesis CLM elbows
  const zone23Gutter = 128; // crisp frame-to-frame gutter into Action Horizon
  const reqNextGap = 160;   // generous gutter for REQ -> NEXT elbows & proposes pills
  const sameColMinGapY = 48; // STRICT #29 invariant (>= 44px) for bottom->top vertical elbows!
  const evdGapY = 16;
  const unitGapY = 48; // >= 48px so adjacent units (e.g. CLM-8 -> CLM-6) also get clean vertical elbows!
  const bandGapY = 116; // clears scaled FrameHeading (~95px at 0.28x overview zoom!)

  const hasQues = empiricalQues.length > 0;
  const hasEvds = nodes.some((n) => roleOfNode(n, index) === "EVD");
  const hasSynth = zone2Blocks.length > 0;
  const hasReqs = nodes.some((n) => roleOfNode(n, index) === "REQ");
  const hasNexts = nodes.some((n) => isProposedStudy(n, index));

  // Causal left-to-right order matching discourse topology:
  // Evidence (Col 0) --supports/opposes--> Claims (Col 1) --addresses--> Driving Question (Col 2)
  const xEvd = originX + framePadX;
  const xClm = hasEvds ? xEvd + evdSz.w + evdClmGutter : xEvd;
  const xQue = hasQues ? xClm + clmSz.w + clmQueGutter : xClm;
  const zone1Right = (hasQues ? xQue + queSz.w : xClm + clmSz.w) + framePadX;

  const xZone2Left = zone1Right + zone12Gutter;
  const z2FrameW = Math.max(400, synthSz.w + framePadX * 2);
  const xSynth = xZone2Left + Math.round((z2FrameW - synthSz.w) / 2);
  const zone2Right = hasSynth ? xZone2Left + z2FrameW : zone1Right;

  const xZone3Left = zone2Right + (hasSynth ? zone23Gutter : zone12Gutter);
  const xReq = xZone3Left + framePadX;
  const xNext = xReq + actSz.w + reqNextGap;

  const pickClearQuestionY = (
    minY: number,
    maxY: number,
    queH: number,
    blockedYs: number[],
    pad = 22,
  ): { qy: number; extendedBot: number } => {
    const idealY = Math.round(minY + (maxY - minY - queH) / 2);
    if (!blockedYs.length) {
      return { qy: Math.max(minY, idealY), extendedBot: maxY };
    }
    const isClear = (y: number) => blockedYs.every((by) => by < y - pad || by > y + queH + pad);
    if (idealY >= minY && idealY + queH <= maxY && isClear(idealY)) {
      return { qy: idealY, extendedBot: maxY };
    }
    const sorted = [...blockedYs].sort((a, b) => a - b);
    const candidates: number[] = [];
    const tryRange = (lo: number, hi: number) => {
      const clampedLo = Math.max(minY, Math.ceil(lo));
      const clampedHi = Math.min(maxY - queH, Math.floor(hi - queH));
      if (clampedLo <= clampedHi) {
        candidates.push(clamp(idealY, clampedLo, clampedHi));
      }
    };
    tryRange(minY, sorted[0] - pad);
    for (let i = 0; i < sorted.length - 1; i++) {
      tryRange(sorted[i] + pad, sorted[i + 1] - pad);
    }
    tryRange(sorted[sorted.length - 1] + pad, maxY);

    if (candidates.length > 0) {
      candidates.sort((a, b) => Math.abs(a - idealY) - Math.abs(b - idealY));
      return { qy: Math.round(candidates[0]), extendedBot: maxY };
    }
    const belowY = Math.round(Math.max(minY, sorted[sorted.length - 1] + pad + 8));
    return { qy: belowY, extendedBot: Math.max(maxY, belowY + queH) };
  };

  const positions = new Map<string, BoxRect>();
  const frames: FramePlan[] = [];
  const callouts: CalloutPlan[] = [];

  const topFrameY = 180; // leaves 156px sky above top frame so Stage Strip sits clear above scaled FrameHeadings
  let curY = topFrameY;

  for (let bIdx = 0; bIdx < zone1Bands.length; bIdx++) {
    const band = zone1Bands[bIdx];
    const bandTop = curY;
    let innerY = bandTop + framePadTop;
    const memberIds: string[] = [];
    const frameKey = band.kind === "territory" ? `terr:${band.queId}` : `bridge:${bIdx}`;

    // Horizontal Bridge Pipeline optimization (e.g., EVD-18,19 -> CLM-16 -> CLM-2 inside Bridge Seam!)
    // Flows left-to-right across Col 0 (sub-EVDs) -> Col 1 (sub-CLM + hub-EVDs) -> Col 2 (hub-CLM).
    const bandUnitSet = new Set(band.units.flatMap((u) => u.members));
    const subFeederUnits =
      band.kind === "bridge" && hasQues && hasEvds
        ? band.units.filter(
            (u) =>
              !u.isDispute &&
              u.members.length === 1 &&
              (outOf.get(u.members[0]) ?? []).some((r) => r.type === "supports" && bandUnitSet.has(r.destination)) &&
              !(outOf.get(u.members[0]) ?? []).some((r) => r.type === "supports" && z2Pos.has(r.destination)),
          )
        : [];

    if (band.kind === "bridge" && subFeederUnits.length === 1 && band.units.length === 2) {
      const subU = subFeederUnits[0];
      const hubU = band.units.find((u) => u !== subU)!;
      const subClmId = subU.members[0];
      const hubClmId = hubU.members[0];

      const subEvdH = subU.evds.length * evdSz.h + Math.max(0, subU.evds.length - 1) * evdGapY;
      const hubEvdH = hubU.evds.length * evdSz.h + Math.max(0, hubU.evds.length - 1) * evdGapY;

      const subClmTop = innerY + Math.max(0, Math.round((subEvdH - clmSz.h) / 2));
      const subEvdTop = innerY + Math.max(0, Math.round((clmSz.h - subEvdH) / 2));

      // Place sub-EVDs in Col 0 (xEvd) feeding Col 1 sub-CLM across evdClmGutter
      subU.evds.forEach((eid, k) => {
        positions.set(eid, { x: xEvd, y: subEvdTop + k * (evdSz.h + evdGapY), w: evdSz.w, h: evdSz.h });
        memberIds.push(eid);
      });
      // Place sub-CLM in Col 1 top (xClm)
      positions.set(subClmId, { x: xClm, y: subClmTop, w: clmSz.w, h: clmSz.h });
      memberIds.push(subClmId);

      // Place hub-EVDs cleanly below sub-CLM, right-aligned inside Col 1 so arrows enter clmQueGutter cleanly
      const hubEvdX = xClm + Math.max(0, clmSz.w - evdSz.w);
      const hubEvdTop = Math.max(subClmTop + clmSz.h, subEvdTop + subEvdH) + 24;
      hubU.evds.forEach((eid, k) => {
        positions.set(eid, { x: hubEvdX, y: hubEvdTop + k * (evdSz.h + evdGapY), w: evdSz.w, h: evdSz.h });
        memberIds.push(eid);
      });

      // Place hub-CLM in Col 2 (xQue), feeding Zone 2 Synthesis cleanly across G1
      const contentBot = Math.max(hubEvdTop + hubEvdH, subClmTop + clmSz.h);
      const totalH = contentBot - innerY;
      positions.set(hubClmId, {
        x: xQue,
        y: Math.round(innerY + (totalH - clmSz.h) / 2),
        w: clmSz.w,
        h: clmSz.h,
      });
      memberIds.push(hubClmId);

      const bandBot = contentBot + framePadBot;
      frames.push({
        key: frameKey,
        name: band.queIds.length
          ? `⇄ Shared Bridge · ${band.queIds.join(" ∩ ")}`
          : "⇄ Shared Cross-Question Bridge",
        color: "orange",
        kind: "bridge",
        x: originX,
        y: bandTop,
        w: zone1Right - originX,
        h: bandBot - bandTop,
        memberNodeIds: memberIds,
      });
      curY = bandBot + bandGapY;
      continue;
    }

    // Standard Empirical Territory Swimlane: Evidence (Col 0) -> Claims (Col 1) -> Driving Question (Col 2)
    // Skip standalone 0-unit QUE bands here when >= 2 exist; we consolidate them into one tidy grid frame below.
    if (band.kind === "territory" && band.units.length === 0 && band.queId && byId.has(band.queId)) {
      const standaloneTotal = zone1Bands.filter(
        (b) => b.kind === "territory" && b.units.length === 0 && b.queId && byId.has(b.queId),
      ).length;
      if (standaloneTotal >= 2) continue;
    }

    const bandMembers = new Set(band.units.flatMap((u) => u.members));
    const bandHasVerticalClmEdge = rels.some(
      (r) =>
        (r.type === "supports" || r.type === "opposes") &&
        bandMembers.has(r.source) &&
        bandMembers.has(r.destination),
    );
    const localUnitGap = bandHasVerticalClmEdge ? unitGapY : 18;
    const localEvdGap = bandHasVerticalClmEdge ? evdGapY : 10;

    for (const u of band.units) {
      const uTop = innerY;
      // Enforce sameColMinGapY (>= 48px) inside Dispute Diptychs (#29)!
      const clmBlockH = u.members.length * clmSz.h + Math.max(0, u.members.length - 1) * sameColMinGapY;
      const evdBlockH = u.evds.length * evdSz.h + Math.max(0, u.evds.length - 1) * localEvdGap;
      const unitH = Math.max(clmBlockH, evdBlockH);

      let cy = uTop + (unitH - clmBlockH) / 2;
      for (const m of u.members) {
        positions.set(m, { x: xClm, y: Math.round(cy), w: clmSz.w, h: clmSz.h });
        memberIds.push(m);
        cy += clmSz.h + sameColMinGapY;
      }

      if (u.isDispute && u.members.length >= 2) {
        const fb = positions.get(u.members[0])!;
        const lb = positions.get(u.members[u.members.length - 1])!;
        callouts.push({
          parentFrameKey: frameKey,
          x: xClm - 14,
          y: fb.y - 16,
          w: clmSz.w + 28,
          h: lb.y + lb.h - fb.y + 32,
          label: "",
        });
      }

      let ey = uTop + (unitH - evdBlockH) / 2;
      for (const eid of u.evds) {
        positions.set(eid, { x: xEvd, y: Math.round(ey), w: evdSz.w, h: evdSz.h });
        memberIds.push(eid);
        ey += evdSz.h + localEvdGap;
      }

      innerY += unitH + localUnitGap;
    }

    const contentTop = bandTop + framePadTop;
    let contentBot = band.units.length > 0 ? innerY - localUnitGap : contentTop + queSz.h;
    let frameW = zone1Right - originX;

    if (band.kind === "territory" && band.queId && byId.has(band.queId)) {
      if (band.units.length === 0) {
        // Single standalone question whose claims live in a Shared Bridge: compact frame
        positions.set(band.queId, { x: originX + framePadX, y: contentTop, w: queSz.w, h: queSz.h });
        memberIds.push(band.queId);
        frameW = queSz.w + framePadX * 2;
      } else {
        // Collect Y rays of claims feeding Zone 2 Synthesis so Col 2 QUE never sits on a Synthesis elbow
        const synthExitYs: number[] = [];
        for (const u of band.units) {
          for (const m of u.members) {
            const feedsSynth = (outOf.get(m) ?? []).some(
              (r) => (r.type === "supports" || r.type === "opposes") && z2Pos.has(r.destination),
            );
            if (feedsSynth) {
              const b = positions.get(m);
              if (b) synthExitYs.push(b.y + b.h / 2);
            }
          }
        }
        const { qy, extendedBot } = pickClearQuestionY(contentTop, Math.max(contentBot, contentTop + queSz.h), queSz.h, synthExitYs);
        contentBot = Math.max(contentBot, extendedBot);
        positions.set(band.queId, { x: xQue, y: qy, w: queSz.w, h: queSz.h });
        memberIds.push(band.queId);
      }
    } else if (band.kind === "bridge") {
      // Standard Shared Bridge has EVD (Col 0) + CLM (Col 1) and no Col 2 QUE card
      frameW = xClm + clmSz.w + framePadX - originX;
    }

    const bandBot = Math.max(contentBot, contentTop + queSz.h) + framePadBot;

    const qNode = band.queId ? byId.get(band.queId) : undefined;
    const frameTitle =
      band.kind === "territory" && qNode
        ? `${qNode.id} · ${truncateHeading(qNode.label, 32)}`
        : band.queIds.length
          ? `⇄ Shared Bridge · ${band.queIds.join(" ∩ ")}`
          : "⇄ Shared Bridge";

    frames.push({
      key: frameKey,
      name: frameTitle,
      color: band.kind === "bridge" ? "orange" : TERRITORY_FRAME_COLORS[band.colorIdx % TERRITORY_FRAME_COLORS.length],
      kind: band.kind,
      x: originX,
      y: bandTop,
      w: frameW,
      h: bandBot - bandTop,
      memberNodeIds: memberIds,
    });
    curY = bandBot + bandGapY;
  }

  // Consolidate >= 2 standalone bridge-framing Questions into one tidy 2-column grid frame instead of scattered 1-card boxes
  const standaloneQueIds = zone1Bands
    .filter((b) => b.kind === "territory" && b.units.length === 0 && b.queId && byId.has(b.queId) && !positions.has(b.queId))
    .map((b) => b.queId!);
  if (standaloneQueIds.length > 0) {
    const qCols = Math.min(2, standaloneQueIds.length);
    const qGapX = 20;
    const qGapY = 18;
    const qFrameTop = curY;
    const qFrameW = framePadX * 2 + qCols * queSz.w + (qCols - 1) * qGapX;
    const qRows = Math.ceil(standaloneQueIds.length / qCols);
    const qFrameH = framePadTop + framePadBot + qRows * queSz.h + Math.max(0, qRows - 1) * qGapY;
    standaloneQueIds.forEach((qid, idx) => {
      const r = Math.floor(idx / qCols);
      const c = idx % qCols;
      positions.set(qid, {
        x: originX + framePadX + c * (queSz.w + qGapX),
        y: qFrameTop + framePadTop + r * (queSz.h + qGapY),
        w: queSz.w,
        h: queSz.h,
      });
    });
    frames.push({
      key: "terr:shared-questions",
      name: `Questions Framing Shared Bridges (${standaloneQueIds.length})`,
      color: "yellow",
      kind: "territory",
      x: originX,
      y: qFrameTop,
      w: qFrameW,
      h: qFrameH,
      memberNodeIds: standaloneQueIds,
    });
    curY = qFrameTop + qFrameH + bandGapY;
  }

  // Place Zone 2 (Synthesis & Meta-Synthesis Frames) aligned to median feeder Y
  const z2FrameGapY = 116;
  let prevZ2Bot = topFrameY - z2FrameGapY;
  for (let zi = 0; zi < zone2Blocks.length; zi++) {
    const blk = zone2Blocks[zi];
    const fYs: number[] = [];
    for (const cid of blk.claims) {
      for (const r of inOf.get(cid) ?? []) {
        if (r.type === "supports" && positions.has(r.source)) {
          const b = positions.get(r.source)!;
          fYs.push(b.y + b.h / 2);
        }
      }
    }
    fYs.sort((a, b) => a - b);
    const idealCY = fYs.length ? fYs[Math.floor(fYs.length / 2)] : prevZ2Bot + 220;

    const hasMetaCard = Boolean(blk.queId && byId.has(blk.queId));
    const blkH =
      framePadTop +
      framePadBot +
      (hasMetaCard ? metaQueSz.h + 24 : 0) +
      blk.claims.length * synthSz.h +
      Math.max(0, blk.claims.length - 1) * 28;

    let blkTop = Math.round(idealCY - blkH / 2);
    if (blkTop < prevZ2Bot + z2FrameGapY) blkTop = Math.round(prevZ2Bot + z2FrameGapY);

    const memberIds: string[] = [];
    let yc = blkTop + framePadTop;
    if (hasMetaCard && blk.queId) {
      const mqX = xZone2Left + Math.round((z2FrameW - metaQueSz.w) / 2);
      positions.set(blk.queId, { x: mqX, y: yc, w: metaQueSz.w, h: metaQueSz.h });
      memberIds.push(blk.queId);
      yc += metaQueSz.h + 24;
    }
    for (const cid of blk.claims) {
      positions.set(cid, { x: xSynth, y: yc, w: synthSz.w, h: synthSz.h });
      memberIds.push(cid);
      yc += synthSz.h + 28;
    }

    const qNode = blk.queId ? byId.get(blk.queId) : undefined;
    frames.push({
      key: `synth:${zi}`,
      name: qNode ? `${qNode.id} · ${truncateHeading(qNode.label, 22)}` : "★ Cross-Cutting Verdict",
      color: "green",
      kind: "synthesis",
      x: xZone2Left,
      y: blkTop,
      w: z2FrameW,
      h: blkH,
      memberNodeIds: memberIds,
    });
    prevZ2Bot = blkTop + blkH;
  }

  // Place Zone 3 (Action Horizon: REQ -> NEXT) aligned to mean target Claim Y & enclosed in an indigo frame!
  const reqNodes = nodes.filter((n) => roleOfNode(n, index) === "REQ");
  const reqItems = reqNodes
    .map((rn) => {
      const ys = (outOf.get(rn.id) ?? [])
        .filter((r) => r.type === "request_target" && positions.has(r.destination))
        .map((r) => {
          const b = positions.get(r.destination)!;
          return b.y + b.h / 2;
        });
      const idealY = ys.length ? ys.reduce((s, v) => s + v, 0) / ys.length : topFrameY + 200;
      const nexts = (outOf.get(rn.id) ?? [])
        .filter((r) => r.type === "request_for" && byId.has(r.destination))
        .map((r) => r.destination);
      return { req: rn, idealY, nexts };
    })
    .sort((a, b) => a.idealY - b.idealY);

  let prevZ3Bot = topFrameY + framePadTop - 36;
  const actionMemberIds: string[] = [];
  let actionMinY = Infinity;
  let actionMaxY = -Infinity;
  for (const it of reqItems) {
    let ry = Math.round(it.idealY - actSz.h / 2);
    if (ry < prevZ3Bot + 36) ry = Math.round(prevZ3Bot + 36);
    positions.set(it.req.id, { x: xReq, y: ry, w: actSz.w, h: actSz.h });
    actionMemberIds.push(it.req.id);
    let maxH = actSz.h;
    it.nexts.forEach((nid, k) => {
      const ny = ry + k * (actSz.h + 20);
      positions.set(nid, { x: xNext, y: ny, w: actSz.w, h: actSz.h });
      actionMemberIds.push(nid);
      maxH = Math.max(maxH, (k + 1) * actSz.h + k * 20);
    });
    actionMinY = Math.min(actionMinY, ry);
    actionMaxY = Math.max(actionMaxY, ry + maxH);
    prevZ3Bot = ry + maxH;
  }

  if (actionMemberIds.length && Number.isFinite(actionMinY)) {
    const actionW = (hasNexts ? xNext + actSz.w : xReq + actSz.w) + framePadX - xZone3Left;
    const actionTop = Math.max(topFrameY, actionMinY - framePadTop);
    const actionH = actionMaxY + framePadBot - actionTop;
    frames.push({
      key: "action-horizon",
      name: hasNexts ? "Action Horizon · Requests & Next Studies" : "Action Horizon · Open Requests",
      color: "violet",
      kind: "action",
      x: xZone3Left,
      y: actionTop,
      w: Math.max(360, actionW),
      h: actionH,
      memberNodeIds: actionMemberIds,
    });
  }

  // Dynamic Widescreen Masonry Packing (2..4 columns) for tall single-zone corpora (e.g. LIVES tasks)
  // Targets ~1.45:1 landscape aspect ratio so large tasks fill a widescreen display instead of towering vertically.
  const colGapX = 96;
  const extraGutters: { id: string; xL: number; xR: number }[] = [];
  const totalStackedH = curY - topFrameY;
  const maxFrameW = frames.reduce((mx, f) => Math.max(mx, f.w), zone1Right - originX);
  if (frames.length >= 2 && !hasSynth && !hasReqs && totalStackedH > maxFrameW * 1.4) {
    const idealCols = Math.ceil(Math.sqrt((totalStackedH * 1.45) / Math.max(400, maxFrameW)));
    const numCols = Math.min(frames.length, clamp(idealCols, 2, 4));
    const colY = Array.from({ length: numCols }, () => topFrameY);
    const colPitch = maxFrameW + colGapX;
    const usedCols = new Set<number>();

    for (const fp of frames) {
      let bestCol = 0;
      for (let c = 1; c < numCols; c++) {
        if (colY[c] < colY[bestCol]) bestCol = c;
      }
      usedCols.add(bestCol);
      const dx = bestCol * colPitch + originX - fp.x;
      const dy = colY[bestCol] - fp.y;
      fp.x += dx;
      fp.y += dy;
      for (const nid of fp.memberNodeIds) {
        const b = positions.get(nid);
        if (b) {
          b.x += dx;
          b.y += dy;
        }
      }
      for (const cp of callouts) {
        if (cp.parentFrameKey === fp.key) {
          cp.x += dx;
          cp.y += dy;
        }
      }
      colY[bestCol] += fp.h + bandGapY;
    }
    curY = Math.max(...colY);
    for (const c of usedCols) {
      if (c === 0) continue;
      const dxc = c * colPitch;
      extraGutters.push(
        { id: `G0_C${c + 1}`, xL: xEvd + evdSz.w + dxc, xR: xClm + dxc },
        { id: `GCQ_C${c + 1}`, xL: xClm + clmSz.w + dxc, xR: xQue + dxc },
      );
    }
  }

  // Place any unplaced nodes cleanly at bottom so nothing is ever lost
  for (const n of [...orphanEvds.map((id) => byId.get(id)!).filter(Boolean), ...nodes]) {
    if (!positions.has(n.id)) {
      const sz = sizeForTier(tierOfNode(n, index, globalStruct));
      positions.set(n.id, { x: xEvd, y: curY, w: sz.w, h: sz.h });
      curY += sz.h + 24;
    }
  }

  // Subtle Stage Guide Headers positioned 150px clear above the topmost Frame (#34 Fix #1)
  const stageHeaders: StageHeaderPlan[] = [];
  const hdrY = topFrameY - 150;
  let stageNum = 1;
  if (hasEvds) stageHeaders.push({ x: xEvd, y: hdrY, w: evdSz.w, text: `${stageNum++} · EVIDENCE` });
  stageHeaders.push({
    x: xClm,
    y: hdrY,
    w: clmSz.w,
    text: `${stageNum++} · ${globalStruct.disputeDyads.length ? "CLAIMS & DISPUTES" : "CLAIMS"}`,
  });
  if (hasQues) stageHeaders.push({ x: xQue, y: hdrY, w: queSz.w, text: `${stageNum++} · QUESTIONS` });
  if (hasSynth) stageHeaders.push({ x: xSynth, y: hdrY, w: synthSz.w, text: `${stageNum++} · SYNTHESIS & FRONTIER` });
  if (hasReqs) {
    stageHeaders.push({
      x: xReq,
      y: hdrY,
      w: hasNexts ? xNext + actSz.w - xReq : actSz.w,
      text: `${stageNum++} · ${hasNexts ? "NEXT WORK & FOLLOW-ONS" : "OPEN REQUESTS"}`,
    });
  }

  // Stage 6: Port-Sorted River-Routing Track Assignment (Exact tldraw inverse-lerp per #29!)
  const arrowSpecs = computeRiverArrowSpecs(index, rels, positions, presetId, {
    gutters: [
      { id: "G0", xL: xEvd + evdSz.w, xR: xClm },
      { id: "GCQ", xL: xClm + clmSz.w, xR: xQue },
      ...extraGutters,
      { id: "G1", xL: zone1Right, xR: xZone2Left },
      { id: "G2", xL: zone2Right, xR: xZone3Left },
      { id: "G3", xL: xReq + actSz.w, xR: xNext },
    ],
  });

  return { positions, frames, callouts, stageHeaders, arrowSpecs };
}

// ============================================================================
// STAGE 3–6B: EPIFLOW EXECUTION & PROVENANCE SPINE LAYOUT
// ============================================================================

function extractOrderedSteps(nodes: GraphNode[], rels: GraphRelation[], index: GraphIndex): string[] {
  const steps = nodes.filter((n) => isStepStudy(n, index));
  const nextOut = new Map<string, string | null>(steps.map((s) => [s.id, null]));
  const nextInDeg = new Map<string, number>(steps.map((s) => [s.id, 0]));
  for (const r of rels) {
    if (r.type === "next" && nextOut.has(r.source) && nextOut.has(r.destination)) {
      nextOut.set(r.source, r.destination);
      nextInDeg.set(r.destination, (nextInDeg.get(r.destination) ?? 0) + 1);
    }
  }
  const ordered: string[] = [];
  const seen = new Set<string>();
  const roots = steps
    .filter((s) => (nextInDeg.get(s.id) ?? 0) === 0)
    .sort((a, b) => Number(a.extras?.stepNumber ?? 999) - Number(b.extras?.stepNumber ?? 999));
  for (const s of roots) {
    let cur: string | null = s.id;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      ordered.push(cur);
      cur = nextOut.get(cur) ?? null;
    }
  }
  for (const s of steps) if (!seen.has(s.id)) ordered.push(s.id);
  return ordered;
}

function computeSourceCaveatProvenancePlan(
  index: GraphIndex,
  nodes: GraphNode[],
  rels: GraphRelation[],
  globalStruct: GlobalEpistemicStructure,
): LayoutPlan {
  const artSz = sizeForTier("artifact");
  const evdSz = sizeForTier("evidence");
  const cvtSz = { w: 245, h: 92 };
  const framePadX = 28;
  const framePadTop = 36;
  const framePadBot = 24;
  const xSrc = framePadX;
  const xEvd = xSrc + artSz.w + 204;
  const xCvt = xEvd + evdSz.w + 204;

  const srcs = nodes
    .filter((n) => roleOfNode(n, index) === "SRC")
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  const evds = nodes.filter((n) => roleOfNode(n, index) === "EVD");
  const cvts = nodes.filter((n) => roleOfNode(n, index) === "CVT");
  const hasCvts = cvts.length > 0;

  const evdsBySrc = new Map<string, string[]>(srcs.map((s) => [s.id, []]));
  const unownedEvds: string[] = [];
  for (const e of evds) {
    const drv = rels.find((r) => (r.type === "derivedFrom" || r.type === "observation_base") && r.source === e.id && evdsBySrc.has(r.destination));
    if (drv) evdsBySrc.get(drv.destination)!.push(e.id);
    else unownedEvds.push(e.id);
  }
  const cvtsByEvd = new Map<string, string[]>();
  const placedCvt = new Set<string>();
  for (const c of cvts) {
    const q = rels.find((r) => r.type === "qualifies" && r.source === c.id);
    if (q) {
      (cvtsByEvd.get(q.destination) ?? cvtsByEvd.set(q.destination, []).get(q.destination)!).push(c.id);
    }
  }

  const positions = new Map<string, BoxRect>();
  const frames: FramePlan[] = [];
  const topFrameY = 180;
  let curY = topFrameY;
  const bandW = (hasCvts ? xCvt + cvtSz.w : xEvd + evdSz.w) + framePadX;

  srcs.forEach((src, sIdx) => {
    const bandTop = curY;
    let innerY = bandTop + framePadTop;
    const memberIds: string[] = [];
    const myEvds = (evdsBySrc.get(src.id) ?? []).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (const eid of myEvds) {
      const myCvts = (cvtsByEvd.get(eid) ?? []).filter((cid) => !placedCvt.has(cid));
      const rowH = Math.max(evdSz.h, myCvts.length * cvtSz.h + Math.max(0, myCvts.length - 1) * 14);
      const ey = innerY + Math.round((rowH - evdSz.h) / 2);
      positions.set(eid, { x: xEvd, y: ey, w: evdSz.w, h: evdSz.h });
      memberIds.push(eid);
      myCvts.forEach((cid, k) => {
        placedCvt.add(cid);
        positions.set(cid, { x: xCvt, y: innerY + k * (cvtSz.h + 14), w: cvtSz.w, h: cvtSz.h });
        memberIds.push(cid);
      });
      innerY += rowH + 18;
    }
    const contentBot = myEvds.length ? innerY - 18 : innerY + artSz.h;
    const bandBot = Math.max(contentBot, bandTop + framePadTop + artSz.h) + framePadBot;
    const sy = Math.round(bandTop + framePadTop + (bandBot - framePadBot - (bandTop + framePadTop) - artSz.h) / 2);
    positions.set(src.id, { x: xSrc, y: sy, w: artSz.w, h: artSz.h });
    memberIds.push(src.id);
    frames.push({
      key: `src:${src.id}`,
      name: `${src.id} · ${truncateHeading(src.label, 34)}`,
      color: TERRITORY_FRAME_COLORS[sIdx % TERRITORY_FRAME_COLORS.length],
      kind: "territory",
      x: 0,
      y: bandTop,
      w: bandW,
      h: bandBot - bandTop,
      memberNodeIds: memberIds,
    });
    curY = bandBot + 116;
  });

  // Pack remaining unowned EVDs/CVTs cleanly
  for (const n of [...unownedEvds.map((id) => index.nodesById.get(id)!).filter(Boolean), ...nodes]) {
    if (!positions.has(n.id)) {
      const sz = sizeForTier(tierOfNode(n, index, globalStruct));
      positions.set(n.id, { x: xEvd, y: curY, w: sz.w, h: sz.h });
      curY += sz.h + 18;
    }
  }

  // Balance tall Source-Provenance stacks into 2..4 widescreen columns when tall
  const extraGutters: { id: string; xL: number; xR: number }[] = [];
  const totalH = curY - topFrameY;
  if (frames.length >= 2 && totalH > bandW * 1.45) {
    const idealCols = Math.ceil(Math.sqrt((totalH * 1.45) / Math.max(400, bandW)));
    const numCols = Math.min(frames.length, clamp(idealCols, 2, 4));
    const colY = Array.from({ length: numCols }, () => topFrameY);
    const colPitch = bandW + 100;
    const usedCols = new Set<number>();
    for (const fp of frames) {
      let bestCol = 0;
      for (let c = 1; c < numCols; c++) {
        if (colY[c] < colY[bestCol]) bestCol = c;
      }
      usedCols.add(bestCol);
      const dx = bestCol * colPitch - fp.x;
      const dy = colY[bestCol] - fp.y;
      fp.x += dx;
      fp.y += dy;
      for (const nid of fp.memberNodeIds) {
        const b = positions.get(nid);
        if (b) { b.x += dx; b.y += dy; }
      }
      colY[bestCol] += fp.h + 116;
    }
    for (const c of usedCols) {
      if (c === 0) continue;
      const dxc = c * colPitch;
      extraGutters.push(
        { id: `SE${c + 1}`, xL: xSrc + artSz.w + dxc, xR: xEvd + dxc },
        { id: `EC${c + 1}`, xL: xEvd + evdSz.w + dxc, xR: xCvt + dxc },
      );
    }
  }

  const hdrY = topFrameY - 150;
  const stageHeaders: StageHeaderPlan[] = [
    { x: xSrc, y: hdrY, w: artSz.w, text: "1 · PRIMARY SOURCES" },
    { x: xEvd, y: hdrY, w: evdSz.w, text: "2 · DERIVED EVIDENCE" },
  ];
  if (hasCvts) stageHeaders.push({ x: xCvt, y: hdrY, w: cvtSz.w, text: "3 · QUALIFYING CAVEATS" });

  const arrowSpecs = computeRiverArrowSpecs(index, rels, positions, "execution-spine", {
    gutters: [
      { id: "SE", xL: xSrc + artSz.w, xR: xEvd },
      { id: "EC", xL: xEvd + evdSz.w, xR: xCvt },
      ...extraGutters,
    ],
  });
  return { positions, frames, callouts: [], stageHeaders, arrowSpecs };
}

function computeEpiFlowSpinePlan(
  index: GraphIndex,
  nodes: GraphNode[],
  globalStruct: GlobalEpistemicStructure,
): LayoutPlan {
  const idSet = new Set(nodes.map((n) => n.id));
  const rels = index.data.relations.filter(
    (r) => idSet.has(r.source) && idSet.has(r.destination) && SPINE_RELS.has(r.type),
  );
  const outOf = new Map<string, GraphRelation[]>(nodes.map((n) => [n.id, []]));
  const inOf = new Map<string, GraphRelation[]>(nodes.map((n) => [n.id, []]));
  for (const r of rels) {
    outOf.get(r.source)?.push(r);
    inOf.get(r.destination)?.push(r);
  }

  const orderedSteps = extractOrderedSteps(nodes, rels, index);
  if (orderedSteps.length === 0) {
    return computeSourceCaveatProvenancePlan(index, nodes, rels, globalStruct);
  }
  const procSz = sizeForTier("process");
  const artSz = sizeForTier("artifact");
  const evdSz = sizeForTier("evidence");

  const xPro = 28;
  const xStep = xPro + procSz.w + 164;
  const xSrc = xStep + procSz.w + 196; // generous gutter for STEP-6 audit `used` rays
  const xEvd = xSrc + artSz.w + 192;

  const positions = new Map<string, BoxRect>();
  const frames: FramePlan[] = [];
  const stageHeaders: StageHeaderPlan[] = [];

  // Top Ambient Shared Infrastructure Rail (H8: SRC-1,2,3 + orphan SRC-10!)
  const railIds = nodes
    .filter((n) => roleOfNode(n, index) === "SRC" && (globalStruct.sharedFixtures.has(n.id) || globalStruct.orphanSrcs.has(n.id)))
    .map((n) => n.id)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const topFrameY = 180;
  let curY = topFrameY;
  if (railIds.length) {
    const railTop = curY;
    let rx = xStep;
    for (const sid of railIds) {
      positions.set(sid, { x: rx, y: railTop + 36, w: artSz.w, h: artSz.h });
      rx += artSz.w + 28;
    }
    const railW = Math.max(rx - xStep + 28, xEvd + evdSz.w - xStep + 28);
    frames.push({
      key: "infra-rail",
      name: "Run-Level Inputs & Reports (Shared Across Steps · Hover to Trace)",
      color: "grey",
      kind: "infra-rail",
      x: xStep - 24,
      y: railTop,
      w: railW,
      h: artSz.h + 62,
      memberNodeIds: railIds,
    });
    curY = railTop + artSz.h + 128;
  }

  // Assign local SRCs to generating/using Step, and EVDs to observation_base SRC
  const localSrcs = nodes.filter(
    (n) => roleOfNode(n, index) === "SRC" && !globalStruct.sharedFixtures.has(n.id) && !globalStruct.orphanSrcs.has(n.id),
  );
  const stepSrcs = new Map<string, string[]>(orderedSteps.map((s) => [s, []]));
  for (const s of localSrcs) {
    const gen = (inOf.get(s.id) ?? []).find((r) => r.type === "generated" && stepSrcs.has(r.source));
    const use = (inOf.get(s.id) ?? []).find((r) => r.type === "used" && stepSrcs.has(r.source));
    const owner = gen?.source ?? use?.source ?? orderedSteps[orderedSteps.length - 1];
    if (owner) stepSrcs.get(owner)?.push(s.id);
  }
  const srcEvds = new Map<string, string[]>(localSrcs.map((s) => [s.id, []]));
  for (const n of nodes) {
    if (roleOfNode(n, index) !== "EVD") continue;
    const base = (outOf.get(n.id) ?? []).find((r) => r.type === "observation_base" && srcEvds.has(r.destination));
    if (base) srcEvds.get(base.destination)?.push(n.id);
  }

  // Place chronological Step rows (enforcing >= 48px vertical gap between steps per #29!)
  const spineRowMinGap = 48;
  for (const sid of orderedSteps) {
    const proId = (outOf.get(sid) ?? []).find((r) => r.type === "follows" && idSet.has(r.destination))?.destination;
    const mySrcs = stepSrcs.get(sid) ?? [];
    const slots = mySrcs.map((srcId) => {
      const evds = srcEvds.get(srcId) ?? [];
      const evdH = evds.length * evdSz.h + Math.max(0, evds.length - 1) * 14;
      return { srcId, evds, slotH: Math.max(artSz.h, evdH) };
    });
    const rightH = slots.reduce((s, sl, i) => s + sl.slotH + (i > 0 ? 22 : 0), 0);
    const rowH = Math.max(procSz.h, rightH);

    positions.set(sid, { x: xStep, y: Math.round(curY + (rowH - procSz.h) / 2), w: procSz.w, h: procSz.h });
    if (proId) {
      positions.set(proId, { x: xPro, y: Math.round(curY + (rowH - procSz.h) / 2), w: procSz.w, h: procSz.h });
    }
    let sy = curY + (rowH - rightH) / 2;
    for (const sl of slots) {
      positions.set(sl.srcId, { x: xSrc, y: Math.round(sy + (sl.slotH - artSz.h) / 2), w: artSz.w, h: artSz.h });
      const evdBlockH = sl.evds.length * evdSz.h + Math.max(0, sl.evds.length - 1) * 14;
      let ey = sy + (sl.slotH - evdBlockH) / 2;
      for (const eid of sl.evds) {
        positions.set(eid, { x: xEvd, y: Math.round(ey), w: evdSz.w, h: evdSz.h });
        ey += evdSz.h + 14;
      }
      sy += sl.slotH + 22;
    }
    curY += rowH + spineRowMinGap;
  }

  for (const n of nodes) {
    if (!positions.has(n.id)) {
      positions.set(n.id, { x: xEvd, y: curY, w: evdSz.w, h: evdSz.h });
      curY += evdSz.h + 20;
    }
  }

  const hdrY = topFrameY - 150;
  stageHeaders.push(
    { x: xPro, y: hdrY, w: procSz.w, text: "1 · PROTOCOLS" },
    { x: xStep, y: hdrY, w: procSz.w, text: "2 · EXECUTION STEPS" },
    { x: xSrc, y: hdrY, w: artSz.w, text: "3 · ARTIFACTS & LOGS" },
    { x: xEvd, y: hdrY, w: evdSz.w, text: "4 · OBSERVED EVIDENCE" },
  );

  const arrowSpecs = computeRiverArrowSpecs(index, rels, positions, "execution-spine", {
    gutters: [
      { id: "PS", xL: xPro + procSz.w, xR: xStep },
      { id: "SS", xL: xStep + procSz.w, xR: xSrc },
      { id: "SE", xL: xSrc + artSz.w, xR: xEvd },
    ],
  });

  return { positions, frames, callouts: [], stageHeaders, arrowSpecs };
}

// ============================================================================
// STAGE 3–6C: EPIFLOW UNIFIED LEFT-TO-RIGHT ATLAS (COMPLETE 71-NODE GRAPH)
// Subdued Left Execution Wing (HOW IT WAS RUN) + Vivid Right Inquiry Atlas (WHAT WE FOUND)
// ============================================================================

function computeEpiFlowUnifiedAtlasPlan(
  index: GraphIndex,
  nodes: GraphNode[],
  globalStruct: GlobalEpistemicStructure,
): LayoutPlan {
  const argNodes = nodes.filter((n) => {
    const r = roleOfNode(n, index);
    return r === "QUE" || r === "CLM" || r === "EVD" || r === "REQ" || r === "STU_PROPOSED";
  });
  const spineOnlyNodes = nodes.filter((n) => {
    const r = roleOfNode(n, index);
    return r === "PRO" || r === "STU_STEP" || r === "SRC";
  });
  const spineIds = new Set(spineOnlyNodes.map((n) => n.id));
  const spineRels = index.data.relations.filter(
    (r) => spineIds.has(r.source) && spineIds.has(r.destination) && SPINE_RELS.has(r.type),
  );

  const procSz = sizeForTier("process");
  const artSz = sizeForTier("artifact");
  const wingPad = 28;
  const xPro = wingPad;
  const xStep = xPro + procSz.w + 100;
  const xSrc = xStep + procSz.w + 165;
  const spineWingRight = xSrc + artSz.w + wingPad;
  const wingSeamGutter = 180; // clean visual separation between Execution Wing & Inquiry Atlas!

  // Right Wing: Full EpiFlow V3 Argument Map starting at `spineWingRight + wingSeamGutter`
  const argPlan = computeEpiFlowArgumentPlan(index, argNodes, "argument-force", globalStruct, spineWingRight + wingSeamGutter);

  const positions = new Map<string, BoxRect>(argPlan.positions);
  const frames: FramePlan[] = [...argPlan.frames];
  const callouts: CalloutPlan[] = [...argPlan.callouts];

  // Measure Right Wing vertical span so the Left Execution Wing aligns pixel-perfectly beside it
  let argMinY = Infinity;
  let argMaxY = -Infinity;
  for (const f of argPlan.frames) {
    argMinY = Math.min(argMinY, f.y);
    argMaxY = Math.max(argMaxY, f.y + f.h);
  }
  for (const b of argPlan.positions.values()) {
    argMinY = Math.min(argMinY, b.y);
    argMaxY = Math.max(argMaxY, b.y + b.h);
  }
  if (!Number.isFinite(argMinY)) {
    argMinY = 84;
    argMaxY = 1800;
  }

  const outOf = new Map<string, GraphRelation[]>(spineOnlyNodes.map((n) => [n.id, []]));
  const inOf = new Map<string, GraphRelation[]>(spineOnlyNodes.map((n) => [n.id, []]));
  for (const r of spineRels) {
    outOf.get(r.source)?.push(r);
    inOf.get(r.destination)?.push(r);
  }
  const orderedSteps = extractOrderedSteps(spineOnlyNodes, spineRels, index);

  // Top Run-Level Inputs & Reports Rail above the Execution Wing (#30 Guardrail #4)
  const railIds = spineOnlyNodes
    .filter((n) => roleOfNode(n, index) === "SRC" && (globalStruct.sharedFixtures.has(n.id) || globalStruct.orphanSrcs.has(n.id)))
    .map((n) => n.id)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  let spineStartY = argMinY;
  if (railIds.length) {
    const railTop = argMinY;
    let rx = xPro;
    let ry = railTop + 36;
    const maxRailW = spineWingRight - xPro;
    for (const sid of railIds) {
      if (rx + artSz.w > xPro + maxRailW && rx > xPro) {
        rx = xPro;
        ry += artSz.h + 18;
      }
      positions.set(sid, { x: rx, y: ry, w: artSz.w, h: artSz.h });
      rx += artSz.w + 22;
    }
    const railBot = ry + artSz.h + 24;
    frames.push({
      key: "atlas-infra-rail",
      name: "Run-Level Inputs & Reports (Shared Across Steps)",
      color: "grey",
      kind: "infra-rail",
      x: 0,
      y: railTop,
      w: spineWingRight,
      h: railBot - railTop,
      memberNodeIds: railIds,
    });
    spineStartY = railBot + 116; // +116px clearance so Execution Wing's scaled FrameHeading clears Top Rail cleanly!
  }

  const localSrcs = spineOnlyNodes.filter(
    (n) => roleOfNode(n, index) === "SRC" && !globalStruct.sharedFixtures.has(n.id) && !globalStruct.orphanSrcs.has(n.id),
  );
  const stepSrcs = new Map<string, string[]>(orderedSteps.map((s) => [s, []]));
  for (const s of localSrcs) {
    const gen = (inOf.get(s.id) ?? []).find((r) => r.type === "generated" && stepSrcs.has(r.source));
    const use = (inOf.get(s.id) ?? []).find((r) => r.type === "used" && stepSrcs.has(r.source));
    const owner = gen?.source ?? use?.source ?? orderedSteps[orderedSteps.length - 1];
    if (owner) stepSrcs.get(owner)?.push(s.id);
  }

  const execMemberIds: string[] = [];
  if (orderedSteps.length > 0) {
    const availH = Math.max(orderedSteps.length * (procSz.h + 64), argMaxY - spineStartY - 64);
    const rowStep = Math.max(procSz.h + 56, availH / Math.max(1, orderedSteps.length));

    let execBot = spineStartY + 40;
    orderedSteps.forEach((sid, idx) => {
      const cy = spineStartY + 44 + (idx + 0.5) * rowStep;
      const sy = Math.round(cy - procSz.h / 2);
      positions.set(sid, { x: xStep, y: sy, w: procSz.w, h: procSz.h });
      execMemberIds.push(sid);
      execBot = Math.max(execBot, sy + procSz.h);

      const proId = (outOf.get(sid) ?? []).find((r) => r.type === "follows" && spineIds.has(r.destination))?.destination;
      if (proId) {
        positions.set(proId, { x: xPro, y: sy, w: procSz.w, h: procSz.h });
        execMemberIds.push(proId);
      }

      const mySrcs = stepSrcs.get(sid) ?? [];
      mySrcs.forEach((srcId, k) => {
        const offset = (k - (mySrcs.length - 1) / 2) * (artSz.h + 20);
        const srcY = Math.round(cy + offset - artSz.h / 2);
        positions.set(srcId, { x: xSrc, y: srcY, w: artSz.w, h: artSz.h });
        execMemberIds.push(srcId);
        execBot = Math.max(execBot, srcY + artSz.h);
      });
    });

    frames.unshift({
      key: "atlas-exec-wing",
      name: `HOW IT WAS RUN · Execution & Provenance (${orderedSteps.length} steps)`,
      color: "grey",
      kind: "execution-wing",
      x: 0,
      y: spineStartY,
      w: spineWingRight,
      h: execBot - spineStartY + 32,
      memberNodeIds: execMemberIds,
    });
  } else if (localSrcs.length > 0) {
    // Source-led corpus (e.g. LIVES with SRC + EVD + CLM + QUE and no STU/PRO steps)
    let sy = spineStartY + 40;
    const sortedSrcs = [...localSrcs].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    for (const s of sortedSrcs) {
      positions.set(s.id, { x: xSrc, y: sy, w: artSz.w, h: artSz.h });
      execMemberIds.push(s.id);
      sy += artSz.h + 22;
    }
    frames.unshift({
      key: "atlas-exec-wing",
      name: `PRIMARY SOURCES (${sortedSrcs.length})`,
      color: "grey",
      kind: "execution-wing",
      x: xSrc - wingPad,
      y: spineStartY,
      w: artSz.w + wingPad * 2,
      h: Math.max(artSz.h + 64, sy - spineStartY + 12),
      memberNodeIds: execMemberIds,
    });
  }

  const leftHdrY = argPlan.stageHeaders[0]?.y ?? argMinY - 150;
  const stageHeaders: StageHeaderPlan[] = [
    ...(orderedSteps.length > 0
      ? [{ x: xPro, y: leftHdrY, w: spineWingRight - xPro, text: "HOW IT WAS RUN · PROTOCOLS → STEPS → ARTIFACTS" }]
      : localSrcs.length > 0
        ? [{ x: xSrc, y: leftHdrY, w: artSz.w, text: "0 · PRIMARY SOURCES" }]
        : []),
    ...argPlan.stageHeaders,
  ];

  // Combine River-Routed arrow specs for both Spine Wing & Argument Wing!
  const spineArrowSpecs = computeRiverArrowSpecs(index, spineRels, positions, "full-graph", {
    gutters: [
      { id: "PS", xL: xPro + procSz.w, xR: xStep },
      { id: "SS", xL: xStep + procSz.w, xR: xSrc },
    ],
  });
  const arrowSpecs = new Map<string, ArrowRoutingSpec>([...argPlan.arrowSpecs, ...spineArrowSpecs]);

  return { positions, frames, callouts, stageHeaders, arrowSpecs };
}

// ============================================================================
// STAGE 6: PER-EDGE PORT SORTING + RIVER-ROUTED `elbowMidPoint` INVERSE-LERP (#29)
// ============================================================================

function computeRiverArrowSpecs(
  index: GraphIndex,
  rels: GraphRelation[],
  positions: Map<string, BoxRect>,
  presetId: LayoutPresetId,
  opts: { gutters: { id: string; xL: number; xR: number }[] },
): Map<string, ArrowRoutingSpec> {
  const specs = new Map<string, ArrowRoutingSpec>();
  const { backboneRelIds } = getPresetRelationPolicy(index, presetId, false);

  const rightPorts = new Map<string, { relId: string; sortY: number }[]>();
  const leftPorts = new Map<string, { relId: string; sortY: number }[]>();
  const addPort = (map: Map<string, { relId: string; sortY: number }[]>, nid: string, relId: string, sortY: number) => {
    (map.get(nid) ?? map.set(nid, []).get(nid)!).push({ relId, sortY });
  };

  interface PlannedGutterEdge {
    rel: GraphRelation;
    gutterId: string;
    leftId: string;
    rightId: string;
    reversed: boolean;
  }
  const planned: PlannedGutterEdge[] = [];
  const sameColRels: GraphRelation[] = [];

  for (const r of rels) {
    if (!backboneRelIds.has(r.id)) continue;
    const a = positions.get(r.source);
    const b = positions.get(r.destination);
    if (!a || !b) continue;

    // Same-column vertical edge (e.g. CLM-4 opposes CLM-3, CLM-8->CLM-6, STEP->STEP)
    if (Math.abs(a.x + a.w / 2 - (b.x + b.w / 2)) < 75) {
      sameColRels.push(r);
      continue;
    }

    const leftId = a.x < b.x ? r.source : r.destination;
    const rightId = a.x < b.x ? r.destination : r.source;
    const lb = positions.get(leftId)!;
    const rb = positions.get(rightId)!;
    const reversed = a.x >= b.x;

    // Match the open vertical gutter between lb.right and rb.left
    let matchedGutter: string | null = null;
    for (const g of opts.gutters) {
      if (lb.x + lb.w <= g.xL + 40 && rb.x >= g.xR - 40 && lb.x + lb.w < rb.x - 10) {
        // Ensure no other gutter sits strictly between lb and rb (span = 1 gutter!)
        const intervening = opts.gutters.some((og) => og.id !== g.id && og.xL > g.xR - 5 && og.xR < rb.x + 5 && og.xL > lb.x + lb.w - 5);
        if (!intervening) {
          matchedGutter = g.id;
          break;
        }
      }
    }

    if (matchedGutter) {
      addPort(rightPorts, leftId, r.id, rb.y + rb.h / 2);
      addPort(leftPorts, rightId, r.id, lb.y + lb.h / 2);
      planned.push({ rel: r, gutterId: matchedGutter, leftId, rightId, reversed });
    } else {
      // Multi-column skip edge -> graceful curved arc
      specs.set(r.id, {
        kind: "arc",
        startAnchor: reversed ? { x: 0, y: 0.52 } : { x: 1, y: 0.52 },
        endAnchor: reversed ? { x: 1, y: 0.52 } : { x: 0, y: 0.52 },
        bend: 48,
        labelPosition: 0.5,
      });
    }
  }

  // Assign sorted Y ports in [0.24..0.86] (clear of top card header strip!)
  const portFracR = new Map<string, number>();
  const portFracL = new Map<string, number>();
  const portAbsR = new Map<string, number>();
  const portAbsL = new Map<string, number>();

  const sortPorts = (
    map: Map<string, { relId: string; sortY: number }[]>,
    fracOut: Map<string, number>,
    absOut: Map<string, number>,
  ) => {
    for (const [nid, list] of map) {
      list.sort((a, b) => a.sortY - b.sortY);
      const box = positions.get(nid)!;
      list.forEach((it, idx) => {
        const f = list.length === 1 ? 0.54 : 0.24 + (idx / (list.length - 1)) * 0.62;
        fracOut.set(`${nid}:${it.relId}`, f);
        absOut.set(`${nid}:${it.relId}`, box.y + f * box.h);
      });
    }
  };
  sortPorts(rightPorts, portFracR, portAbsR);
  sortPorts(leftPorts, portFracL, portAbsL);

  // River-route each open vertical gutter & apply exact per-edge inverse-lerp (#29!)
  const byGutter = new Map<string, PlannedGutterEdge[]>();
  for (const p of planned) {
    (byGutter.get(p.gutterId) ?? byGutter.set(p.gutterId, []).get(p.gutterId)!).push(p);
  }

  for (const g of opts.gutters) {
    const items = byGutter.get(g.id) ?? [];
    if (!items.length) continue;
    const expandPad = g.xR - g.xL >= 180 ? 38 : 26;
    const gxMin = g.xL + expandPad;
    const gxMax = Math.max(gxMin + 16, g.xR - expandPad);

    const riverEdges: GutterEdge[] = items.map((it) => ({
      id: it.rel.id,
      y1: portAbsR.get(`${it.leftId}:${it.rel.id}`)!,
      y2: portAbsL.get(`${it.rightId}:${it.rel.id}`)!,
    }));
    const targetXMap = assignRiverTracks(riverEdges, gxMin, gxMax);

    items.forEach((it, idx) => {
      const lb = positions.get(it.leftId)!;
      const rb = positions.get(it.rightId)!;
      const st = styleForRelation(it.rel, index, false);
      const expandLen = EXPAND_ELBOW_LEG[st.size];
      const lo = lb.x + lb.w + expandLen;
      const hi = rb.x - expandLen;
      const targetX = targetXMap.get(it.rel.id) ?? (lo + hi) / 2;

      // Exact #29 inverse-lerp! Notice if reversed (start=right card, end=left card), mirror (1 - f)!
      const rawMid = hi > lo + 4 ? clamp((targetX - lo) / (hi - lo), 0.04, 0.96) : 0.5;
      const elbowMidPoint = it.reversed ? Number((1 - rawMid).toFixed(3)) : Number(rawMid.toFixed(3));

      const fLeft = portFracR.get(`${it.leftId}:${it.rel.id}`) ?? 0.54;
      const fRight = portFracL.get(`${it.rightId}:${it.rel.id}`) ?? 0.54;

      specs.set(it.rel.id, {
        kind: "elbow",
        startAnchor: it.reversed ? { x: 0, y: fRight } : { x: 1, y: fLeft },
        endAnchor: it.reversed ? { x: 1, y: fLeft } : { x: 0, y: fRight },
        elbowMidPoint,
        labelPosition: [0.34, 0.5, 0.66][idx % 3],
      });
    });
  }

  // Same-column vertical connectors (`bottom (0.5, 1) <-> top (0.5, 0)`, guaranteed gapY >= 48px!)
  for (const r of sameColRels) {
    const a = positions.get(r.source)!;
    const b = positions.get(r.destination)!;
    const goingDown = a.y < b.y;
    specs.set(r.id, {
      kind: "elbow",
      startAnchor: goingDown ? { x: 0.5, y: 1 } : { x: 0.5, y: 0 },
      endAnchor: goingDown ? { x: 0.5, y: 0 } : { x: 0.5, y: 1 },
      elbowMidPoint: 0.5,
      labelPosition: 0.5,
    });
  }

  return specs;
}

// ============================================================================
// ALTERNATIVE ALGORITHM: CONSTRAINED SMACOF STRESS MAJORIZATION + IPSEP
// (Available via Toolbar Algorithm Toggle for live empirical comparison!)
// ============================================================================

function semanticEdgeDirection(rel: GraphRelation, index: GraphIndex): { from: string; to: string; lateral: boolean; spine: boolean } {
  const src = index.nodesById.get(rel.source);
  const dst = index.nodesById.get(rel.destination);
  if (rel.type === "follows") return { from: rel.destination, to: rel.source, lateral: false, spine: false };
  if (rel.type === "observation_base") return { from: rel.destination, to: rel.source, lateral: false, spine: false };
  if (rel.type === "request_target") return { from: rel.destination, to: rel.source, lateral: false, spine: false };
  if (rel.type === "opposes" && src?.type === "CLM" && dst?.type === "CLM") {
    return { from: rel.source, to: rel.destination, lateral: true, spine: false };
  }
  if (rel.type === "next") return { from: rel.source, to: rel.destination, lateral: false, spine: true };
  return { from: rel.source, to: rel.destination, lateral: false, spine: false };
}

function computeSmacofPlan(
  index: GraphIndex,
  nodes: GraphNode[],
  presetId: LayoutPresetId,
  globalStruct: GlobalEpistemicStructure,
): LayoutPlan {
  const preset = getPreset(presetId);
  const n = nodes.length;
  const idxOf = new Map(nodes.map((nd, i) => [nd.id, i]));
  const rels = index.data.relations.filter(
    (r) => idxOf.has(r.source) && idxOf.has(r.destination) && preset.relationTypes.has(r.type),
  );

  const dims = nodes.map((nd) => sizeForTier(tierOfNode(nd, index, globalStruct), globalStruct.metaQues.includes(nd.id)));
  const INF = 1e9;
  const dist = Array.from({ length: n }, () => new Float64Array(n).fill(INF));
  for (let i = 0; i < n; i++) dist[i][i] = 0;

  const sepConstraints: { u: number; v: number }[] = [];
  for (const r of rels) {
    const u = idxOf.get(r.source)!;
    const v = idxOf.get(r.destination)!;
    const w = r.type === "opposes" || r.type === "follows" ? 0.72 : r.type === "supports" ? 0.9 : 1.1;
    if (w < dist[u][v]) {
      dist[u][v] = w;
      dist[v][u] = w;
    }
    const sem = semanticEdgeDirection(r, index);
    if (!sem.lateral && !sem.spine) {
      sepConstraints.push({ u: idxOf.get(sem.from)!, v: idxOf.get(sem.to)! });
    }
  }

  for (let k = 0; k < n; k++) {
    const dk = dist[k];
    for (let i = 0; i < n; i++) {
      const di = dist[i];
      const dik = di[k];
      if (dik >= INF) continue;
      for (let j = 0; j < n; j++) {
        const alt = dik + dk[j];
        if (alt < di[j]) di[j] = alt;
      }
    }
  }

  let maxFinite = 1;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (dist[i][j] < INF && dist[i][j] > maxFinite) maxFinite = dist[i][j];
    }
  }
  const unitLength = 390;
  const fallbackD = maxFinite + 1.5;
  const W = Array.from({ length: n }, () => new Float64Array(n));
  const D = Array.from({ length: n }, () => new Float64Array(n));
  const sumW = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const dij = (dist[i][j] < INF ? dist[i][j] : fallbackD) * unitLength;
      D[i][j] = dij;
      const wij = dist[i][j] < INF ? 1 / (dij * dij) : 0.08 / (dij * dij);
      W[i][j] = wij;
      sumW[i] += wij;
    }
  }

  const rank = new Int32Array(n);
  for (let pass = 0; pass < n; pass++) {
    let ch = false;
    for (const c of sepConstraints) {
      if (rank[c.v] <= rank[c.u]) {
        rank[c.v] = rank[c.u] + 1;
        ch = true;
      }
    }
    if (!ch) break;
  }

  const X = new Float64Array(n);
  const Y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    X[i] = rank[i] * 380 + (((i * 73) % 41) - 20);
    const stepNo = nodes[i].extras?.stepNumber;
    Y[i] = typeof stepNo === "number" ? (stepNo - 3.5) * 240 : ((i * 197) % 900) - 450;
  }

  const resolveOverlaps = (padX: number, padY: number, strength: number): boolean => {
    let moved = false;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = X[j] - X[i];
        const dy = Y[j] - Y[i];
        const ox = (dims[i].w + dims[j].w) / 2 + padX - Math.abs(dx);
        const oy = (dims[i].h + dims[j].h) / 2 + padY - Math.abs(dy);
        if (ox > 0 && oy > 0) {
          moved = true;
          if (ox < oy * 0.85) {
            const s = dx >= 0 ? 1 : -1;
            X[i] -= s * ox * strength;
            X[j] += s * ox * strength;
          } else {
            const s = dy >= 0 ? 1 : -1;
            Y[i] -= s * oy * strength;
            Y[j] += s * oy * strength;
          }
        }
      }
    }
    return moved;
  };

  for (let iter = 0; iter < 110; iter++) {
    for (let i = 0; i < n; i++) {
      let numX = 0;
      let numY = 0;
      const wi = W[i];
      const di = D[i];
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const dx = X[i] - X[j];
        const dy = Y[i] - Y[j];
        const len = Math.hypot(dx, dy);
        const w = wi[j];
        if (len > 1e-4) {
          const s = di[j] / len;
          numX += w * (X[j] + dx * s);
          numY += w * (Y[j] + dy * s);
        } else {
          numX += w * (X[j] + di[j] * 0.5);
          numY += w * Y[j];
        }
      }
      if (sumW[i] > 0) {
        X[i] = numX / sumW[i];
        Y[i] = numY / sumW[i];
      }
    }
    const sepStrength = iter < 25 ? 0.35 : 0.6;
    for (let p = 0; p < 2; p++) {
      for (const c of sepConstraints) {
        const minSep = (dims[c.u].w + dims[c.v].w) / 2 + 72;
        const viol = X[c.u] + minSep - X[c.v];
        if (viol > 0) {
          X[c.u] -= viol * 0.5 * sepStrength;
          X[c.v] += viol * 0.5 * sepStrength;
        }
      }
    }
    if (iter >= 35) resolveOverlaps(64, 48, 0.35);
  }
  for (let pass = 0; pass < 100; pass++) {
    if (!resolveOverlaps(64, 48, 0.55)) break;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    minX = Math.min(minX, X[i] - dims[i].w / 2);
    maxX = Math.max(maxX, X[i] + dims[i].w / 2);
    minY = Math.min(minY, Y[i] - dims[i].h / 2);
    maxY = Math.max(maxY, Y[i] + dims[i].h / 2);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const positions = new Map<string, BoxRect>();
  for (let i = 0; i < n; i++) {
    positions.set(nodes[i].id, {
      x: Math.round(X[i] - cx - dims[i].w / 2),
      y: Math.round(Y[i] - cy - dims[i].h / 2),
      w: dims[i].w,
      h: dims[i].h,
    });
  }

  return { positions, frames: [], callouts: [], stageHeaders: [], arrowSpecs: new Map() };
}

// ============================================================================
// ARROW STYLING & TLDRAW CANVAS APPLICATION
// ============================================================================

interface ArrowVisualStyle {
  color: TLDefaultColorStyle;
  labelColor: TLDefaultColorStyle;
  dash: TLDefaultDashStyle;
  size: TLDefaultSizeStyle;
  arrowheadEnd: TLArrowShapeArrowheadStyle;
  label: string;
  strokeHex: string;
  strokeWidth: number;
}

function styleForRelation(rel: GraphRelation, index: GraphIndex, isSecondary: boolean): ArrowVisualStyle {
  const srcType = index.nodesById.get(rel.source)?.type;
  const dstType = index.nodesById.get(rel.destination)?.type;

  let base: ArrowVisualStyle;
  switch (rel.type) {
    case "opposes":
      base = {
        color: "red",
        labelColor: "red",
        dash: "dashed",
        size: "m",
        arrowheadEnd: "triangle",
        label: "opposes",
        strokeHex: "#DC2626",
        strokeWidth: 2.5,
      };
      break;
    case "supports":
      if (srcType === "CLM" && dstType === "CLM") {
        base = {
          color: "light-blue",
          labelColor: "blue",
          dash: "solid",
          size: "m",
          arrowheadEnd: "triangle",
          label: "supports",
          strokeHex: "#0F766E",
          strokeWidth: 2.0,
        };
      } else {
        base = {
          color: "green",
          labelColor: "green",
          dash: "solid",
          size: "s",
          arrowheadEnd: "triangle",
          label: "supports",
          strokeHex: "#3E8E63",
          strokeWidth: 1.5,
        };
      }
      break;
    case "addresses":
      base = {
        color: "orange",
        labelColor: "orange",
        dash: "dashed",
        size: "s",
        arrowheadEnd: "triangle",
        label: "addresses",
        strokeHex: "#C27803",
        strokeWidth: 1.25,
      };
      break;
    case "next":
      base = {
        color: "blue",
        labelColor: "blue",
        dash: "solid",
        size: "m",
        arrowheadEnd: "triangle",
        label: "next",
        strokeHex: "#1D4ED8",
        strokeWidth: 2.1,
      };
      break;
    case "follows":
      base = {
        color: "violet",
        labelColor: "violet",
        dash: "dashed",
        size: "s",
        arrowheadEnd: "triangle",
        label: "follows",
        strokeHex: "#7E22CE",
        strokeWidth: 1.4,
      };
      break;
    case "used":
      base = {
        color: "orange",
        labelColor: "orange",
        dash: "dashed",
        size: "s",
        arrowheadEnd: "triangle",
        label: "used",
        strokeHex: "#C2410C",
        strokeWidth: 1.35,
      };
      break;
    case "generated":
      base = {
        color: "light-blue",
        labelColor: "blue",
        dash: "solid",
        size: "s",
        arrowheadEnd: "triangle",
        label: "generated",
        strokeHex: "#0284C7",
        strokeWidth: 1.6,
      };
      break;
    case "observation_base":
    case "derivedFrom":
      base = {
        color: "grey",
        labelColor: "grey",
        dash: "dashed",
        size: "m",
        arrowheadEnd: "triangle",
        label: rel.type === "derivedFrom" ? "derived from" : "base",
        strokeHex: "#475569",
        strokeWidth: 1.75,
      };
      break;
    case "qualifies":
      base = {
        color: "orange",
        labelColor: "orange",
        dash: "dashed",
        size: "m",
        arrowheadEnd: "triangle",
        label: "qualifies",
        strokeHex: "#B45309",
        strokeWidth: 1.85,
      };
      break;
    case "request_target":
      base = {
        color: "violet",
        labelColor: "violet",
        dash: "dashed",
        size: "s",
        arrowheadEnd: "triangle",
        label: "targets",
        strokeHex: "#6D28D9",
        strokeWidth: 1.25,
      };
      break;
    case "request_for":
      base = {
        color: "blue",
        labelColor: "blue",
        dash: "solid",
        size: "s",
        arrowheadEnd: "triangle",
        label: "proposes",
        strokeHex: "#4338CA",
        strokeWidth: 1.75,
      };
      break;
    default: {
      const def = index.relationTypesById.get(rel.type);
      base = {
        color: "grey",
        labelColor: "grey",
        dash: "solid",
        size: "s",
        arrowheadEnd: "triangle",
        label: def?.label ?? rel.type,
        strokeHex: "#64748B",
        strokeWidth: 1.4,
      };
    }
  }

  if (isSecondary) {
    return { ...base, strokeWidth: Math.min(base.strokeWidth, 1.2) };
  }
  return base;
}

/** Frame all current page shapes with generous margins (top:150, bottom:110, left:60, right:160) so toolbars and tldraw's right-side Style Panel never overlap Stage Headers or Action Horizon. */
export function fitCanvasWithInset(editor: Editor, duration = 300): void {
  const bounds = editor.getCurrentPageBounds();
  if (!bounds) return;
  const expanded = new Box(bounds.x - 60, bounds.y - 150, bounds.w + 220, bounds.h + 260);
  editor.zoomToBounds(expanded, { inset: 48, animation: { duration } });
}

/** Remove only auto-generated relation arrows (preserving user-drawn arrows and notes). */
export function clearAutoArrows(editor: Editor): void {
  const arrowIds = editor
    .getCurrentPageShapes()
    .filter((s) => s.type === "arrow" && s.meta?.dgAutoArrow === true)
    .map((s) => s.id);
  if (arrowIds.length) editor.deleteShapes(arrowIds);
}

function clearAutoDecor(editor: Editor): void {
  const decorIds = editor
    .getCurrentPageShapes()
    .filter((s) => s.meta?.dgAutoDecor === true)
    .map((s) => s.id);
  if (decorIds.length) editor.deleteShapes(decorIds);
}

/**
 * Create bound, color-coded, river-routed tldraw arrows for relations between currently placed cards.
 * Always reads `editor.getShapePageBounds(shape.id)` so frame-parented cards work identically to page cards!
 */
export function syncRelationArrows(
  editor: Editor,
  index: GraphIndex,
  optsOrLegacyRelTypes?:
    | {
        presetId?: LayoutPresetId;
        showAllLinks?: boolean;
        showLabels?: boolean;
        arrowSpecs?: Map<string, ArrowRoutingSpec>;
      }
    | Set<string>,
  legacyShowLabels = false,
): number {
  clearAutoArrows(editor);

  let presetId: LayoutPresetId = DEFAULT_LAYOUT_PRESET;
  let showAllLinks = false;
  let showLabels = false;
  let arrowSpecs: Map<string, ArrowRoutingSpec> | undefined;
  let legacyAllowed: Set<string> | null = null;

  if (optsOrLegacyRelTypes instanceof Set) {
    legacyAllowed = optsOrLegacyRelTypes;
    showLabels = legacyShowLabels;
    showAllLinks = true;
  } else if (optsOrLegacyRelTypes) {
    presetId = optsOrLegacyRelTypes.presetId ?? DEFAULT_LAYOUT_PRESET;
    showAllLinks = optsOrLegacyRelTypes.showAllLinks ?? false;
    showLabels = optsOrLegacyRelTypes.showLabels ?? false;
    arrowSpecs = optsOrLegacyRelTypes.arrowSpecs;
  }

  const shapeByNodeId = new Map<string, DiscourseNodeShape>();
  const pageBoundsByNodeId = new Map<string, BoxRect>();
  for (const s of editor.getCurrentPageShapes()) {
    if (s.type === DISCOURSE_NODE_SHAPE) {
      const ds = s as DiscourseNodeShape;
      if (!shapeByNodeId.has(ds.props.nodeId)) {
        shapeByNodeId.set(ds.props.nodeId, ds);
        const pb = editor.getShapePageBounds(ds.id);
        if (pb) pageBoundsByNodeId.set(ds.props.nodeId, { x: pb.x, y: pb.y, w: pb.w, h: pb.h });
      }
    }
  }

  const primaryPolicy = getPresetRelationPolicy(index, presetId, false);
  const activePolicy = getPresetRelationPolicy(index, presetId, showAllLinks);

  // If caller did not pass precomputed arrowSpecs (e.g. toggling `All links` or `Labels`),
  // compute live river-routed specs from current page bounds!
  const effectiveSpecs = arrowSpecs ?? computeFallbackSpecsFromBounds(index, pageBoundsByNodeId, presetId);

  const pageId = editor.getCurrentPageId();
  const arrowShapes: Parameters<Editor["createShapes"]>[0] = [];
  const bindings: Parameters<Editor["createBindings"]>[0] = [];

  let secIdx = 0;
  for (const rel of index.data.relations) {
    const src = shapeByNodeId.get(rel.source);
    const dst = shapeByNodeId.get(rel.destination);
    if (!src || !dst || src.id === dst.id) continue;

    if (legacyAllowed) {
      if (!legacyAllowed.has(rel.type)) continue;
    } else if (!activePolicy.backboneRelIds.has(rel.id)) {
      continue;
    }

    const isSecondary = !primaryPolicy.backboneRelIds.has(rel.id);
    const st = styleForRelation(rel, index, isSecondary);
    const sb = pageBoundsByNodeId.get(rel.source);
    const db = pageBoundsByNodeId.get(rel.destination);
    if (!sb || !db) continue;

    const spec = effectiveSpecs.get(rel.id);
    const kind: "elbow" | "arc" = isSecondary ? "arc" : (spec?.kind ?? "arc");

    const startAnchor = spec?.startAnchor ?? defaultEdgeAnchor(sb, db, true);
    const endAnchor = spec?.endAnchor ?? defaultEdgeAnchor(sb, db, false);
    const sx = sb.x + sb.w * startAnchor.x;
    const sy = sb.y + sb.h * startAnchor.y;
    const ex = db.x + db.w * endAnchor.x;
    const ey = db.y + db.h * endAnchor.y;

    const bend =
      kind === "arc"
        ? (spec?.bend ?? (isSecondary ? (secIdx++ % 2 === 0 ? 38 : -38) : rel.type === "opposes" ? 24 : 0))
        : 0;
    const elbowMidPoint = kind === "elbow" ? (spec?.elbowMidPoint ?? 0.5) : 0.5;
    const labelPosition = spec?.labelPosition ?? (isSecondary ? [0.32, 0.5, 0.68][secIdx % 3] : 0.5);

    const arrowId = createShapeId();
    arrowShapes.push({
      id: arrowId,
      type: "arrow",
      parentId: pageId,
      x: sx,
      y: sy,
      opacity: isSecondary ? 0.45 : 0.92,
      props: {
        kind,
        color: st.color,
        labelColor: st.labelColor,
        fill: "none",
        dash: st.dash,
        size: st.size,
        arrowheadStart: "none",
        arrowheadEnd: st.arrowheadEnd,
        font: "sans",
        start: { x: 0, y: 0 },
        end: { x: ex - sx, y: ey - sy },
        bend,
        // CRITICAL (#27): Keep richText EMPTY when showLabels=false so ArrowClipPath never punches holes in strokes!
        richText: toRichText(showLabels ? formatDirectionalArrowLabel(st.label, sb, db) : ""),
        labelPosition,
        scale: 1,
        elbowMidPoint,
      },
      meta: {
        dgAutoArrow: true,
        dgRelType: rel.type,
        dgRelId: rel.id,
        dgStrokeHex: st.strokeHex,
        dgStrokeWidth: st.strokeWidth,
        dgLabelFontSize: 11,
        dgArrowTier: isSecondary ? "secondary" : "primary",
        dgSourceNodeId: rel.source,
        dgTargetNodeId: rel.destination,
      },
    } as unknown as TLArrowShape);

    bindings.push(
      {
        id: createBindingId(),
        type: "arrow",
        fromId: arrowId,
        toId: src.id,
        props: {
          terminal: "start",
          normalizedAnchor: startAnchor,
          isExact: false,
          isPrecise: true,
          snap: "edge",
        },
        meta: {},
      } as Omit<TLArrowBinding, "typeName">,
      {
        id: createBindingId(),
        type: "arrow",
        fromId: arrowId,
        toId: dst.id,
        props: {
          terminal: "end",
          normalizedAnchor: endAnchor,
          isExact: false,
          isPrecise: true,
          snap: "edge",
        },
        meta: {},
      } as Omit<TLArrowBinding, "typeName">,
    );
  }

  if (arrowShapes.length) {
    editor.createShapes(arrowShapes);
    editor.createBindings(bindings);
  }
  return arrowShapes.length;
}

function formatDirectionalArrowLabel(label: string, src: BoxRect, dst: BoxRect): string {
  const dx = dst.x + dst.w / 2 - (src.x + src.w / 2);
  const dy = dst.y + dst.h / 2 - (src.y + src.h / 2);
  if (Math.abs(dx) >= Math.abs(dy) * 0.45) {
    return dx >= 0 ? `${label} →` : `← ${label}`;
  }
  return dy >= 0 ? `↓ ${label}` : `↑ ${label}`;
}

function defaultEdgeAnchor(src: BoxRect, dst: BoxRect, isStart: boolean): { x: number; y: number } {
  const dx = dst.x + dst.w / 2 - (src.x + src.w / 2);
  const dy = dst.y + dst.h / 2 - (src.y + src.h / 2);
  if (Math.abs(dx) >= Math.abs(dy)) {
    return isStart ? { x: dx >= 0 ? 1 : 0, y: 0.54 } : { x: dx >= 0 ? 0 : 1, y: 0.54 };
  }
  return isStart ? { x: 0.5, y: dy >= 0 ? 1 : 0 } : { x: 0.5, y: dy >= 0 ? 0 : 1 };
}

/** Recompute river-routed elbow specs live from current canvas page bounds (when toggling Show All Links / Labels). */
function computeFallbackSpecsFromBounds(
  index: GraphIndex,
  bounds: Map<string, BoxRect>,
  presetId: LayoutPresetId,
): Map<string, ArrowRoutingSpec> {
  const xs = [...bounds.values()].map((b) => Math.round(b.x / 80) * 80);
  const colEdges = new Map<number, { minX: number; maxX: number }>();
  for (const b of bounds.values()) {
    const bucket = Math.round(b.x / 180) * 180;
    const prev = colEdges.get(bucket);
    if (!prev) colEdges.set(bucket, { minX: b.x, maxX: b.x + b.w });
    else {
      prev.minX = Math.min(prev.minX, b.x);
      prev.maxX = Math.max(prev.maxX, b.x + b.w);
    }
  }
  const cols = [...colEdges.values()].sort((a, b) => a.minX - b.minX);
  const gutters: { id: string; xL: number; xR: number }[] = [];
  for (let i = 0; i < cols.length - 1; i++) {
    if (cols[i + 1].minX - cols[i].maxX >= 45) {
      gutters.push({ id: `G${i}`, xL: cols[i].maxX, xR: cols[i + 1].minX });
    }
  }
  if (!gutters.length || xs.length === 0) return new Map();
  const rels = index.data.relations.filter((r) => bounds.has(r.source) && bounds.has(r.destination));
  return computeRiverArrowSpecs(index, rels, bounds, presetId, { gutters });
}

function buildPlanForNodes(
  index: GraphIndex,
  nodes: GraphNode[],
  presetId: LayoutPresetId,
  algorithm: LayoutAlgorithmId,
  globalStruct: GlobalEpistemicStructure,
): LayoutPlan {
  if (algorithm === "smacof") {
    return computeSmacofPlan(index, nodes, presetId, globalStruct);
  }
  if (presetId === "execution-spine") {
    return computeEpiFlowSpinePlan(index, nodes, globalStruct);
  }
  if (presetId === "full-graph") {
    return computeEpiFlowUnifiedAtlasPlan(index, nodes, globalStruct);
  }
  return computeEpiFlowArgumentPlan(index, nodes, presetId, globalStruct, 0);
}

/**
 * Populate a canvas with the EpiFlow V3 (or SMACOF comparison) layout for `presetId`.
 * Creates Territory Frames, Dispute Diptych callout boxes, Top Stage Headers, tiered DiscourseNode cards,
 * and River-Routed native tldraw `elbow` arrows—leaving user notes/drawings untouched.
 */
export function applyLayoutPreset(
  editor: Editor,
  index: GraphIndex,
  presetId: LayoutPresetId,
  opts: ApplyLayoutOptions = {},
): { nodesPlaced: number; arrowsCreated: number } {
  const algorithm = opts.algorithm ?? "epiflow";
  const showArrows = opts.showArrows ?? true;
  const showAllLinks = opts.showAllLinks ?? false;
  const showLabels = opts.showLabels ?? false;
  const replaceExisting = opts.replaceExisting ?? true;
  const recordHistory = opts.recordHistory ?? true;

  const globalStruct = discoverGlobalStructure(index);
  const nodes = selectNodesForPreset(index, presetId, opts.taskId);
  const plan = buildPlanForNodes(index, nodes, presetId, algorithm, globalStruct);
  let arrowsCreated = 0;

  const exec = () => {
    if (replaceExisting) {
      const toRemove = editor
        .getCurrentPageShapes()
        .filter(
          (s) =>
            s.type === DISCOURSE_NODE_SHAPE ||
            (s.type === "arrow" && s.meta?.dgAutoArrow === true) ||
            s.meta?.dgAutoDecor === true,
        )
        .map((s) => s.id);
      if (toRemove.length) editor.deleteShapes(toRemove);
    }

    const pageId = editor.getCurrentPageId();
    const frameIdByKey = new Map<string, TLShapeId>();
    const frameOriginByKey = new Map<string, { x: number; y: number }>();
    const nodeFrameKey = new Map<string, string>();

    // 1. Create native `frame` Territory containers first
    const frameShapes: Parameters<Editor["createShapes"]>[0] = [];
    for (const fp of plan.frames) {
      const fid = createShapeId();
      frameIdByKey.set(fp.key, fid);
      frameOriginByKey.set(fp.key, { x: fp.x, y: fp.y });
      for (const nid of fp.memberNodeIds) nodeFrameKey.set(nid, fp.key);

      frameShapes.push({
        id: fid,
        type: "frame",
        parentId: pageId,
        x: fp.x,
        y: fp.y,
        props: {
          w: fp.w,
          h: fp.h,
          name: fp.name,
          color: fp.color,
        },
        meta: {
          dgAutoDecor: true,
          dgTerritoryFrame: true,
          dgFrameKind: fp.kind,
        },
      } as unknown as TLFrameShape);
    }
    if (frameShapes.length) editor.createShapes(frameShapes);

    // 2. Create locked rose-dashed Dispute Diptych callouts inside their parent frames (behind cards!)
    const calloutShapes: Parameters<Editor["createShapes"]>[0] = [];
    for (const cp of plan.callouts) {
      const parentId: TLParentId = (cp.parentFrameKey && frameIdByKey.get(cp.parentFrameKey)) || pageId;
      const origin = (cp.parentFrameKey && frameOriginByKey.get(cp.parentFrameKey)) || { x: 0, y: 0 };
      calloutShapes.push({
        id: createShapeId(),
        type: "geo",
        parentId,
        isLocked: true,
        x: cp.x - origin.x,
        y: cp.y - origin.y,
        opacity: 0.72,
        props: {
          geo: "rectangle",
          dash: "dashed",
          url: "",
          w: cp.w,
          h: cp.h,
          growY: 0,
          scale: 1,
          flipX: false,
          flipY: false,
          labelColor: "red",
          color: "red",
          fill: "semi",
          size: "s",
          font: "sans",
          align: "start",
          verticalAlign: "start",
          richText: toRichText(cp.label),
        },
        meta: {
          dgAutoDecor: true,
          dgAutoCallout: true,
        },
      } as unknown as TLGeoShape);
    }
    if (calloutShapes.length) editor.createShapes(calloutShapes);

    // 3. Create locked subtle Stage Guide Headers across the top
    const headerShapes: Parameters<Editor["createShapes"]>[0] = [];
    for (const sh of plan.stageHeaders) {
      headerShapes.push({
        id: createShapeId(),
        type: "text",
        parentId: pageId,
        isLocked: true,
        x: sh.x,
        y: sh.y,
        opacity: 0.65,
        props: {
          color: "grey",
          size: "m",
          font: "sans",
          textAlign: "start",
          w: sh.w,
          richText: toRichText(sh.text),
          scale: 1,
          autoSize: true,
        },
        meta: {
          dgAutoDecor: true,
          dgStageHeader: true,
        },
      } as unknown as TLTextShape);
    }
    if (headerShapes.length) editor.createShapes(headerShapes);

    // 4. Create DiscourseNode cards inside their owning Territory Frames (exact frame-local coordinates!)
    const nodeShapes: Parameters<Editor["createShapes"]>[0] = [];
    for (const node of nodes) {
      const pos = plan.positions.get(node.id);
      if (!pos) continue;
      const type = index.typesById.get(node.type);
      const fk = nodeFrameKey.get(node.id);
      const parentId: TLParentId = (fk && frameIdByKey.get(fk)) || pageId;
      const origin = (fk && frameOriginByKey.get(fk)) || { x: 0, y: 0 };

      nodeShapes.push({
        id: createShapeId(),
        type: DISCOURSE_NODE_SHAPE,
        parentId,
        x: pos.x - origin.x,
        y: pos.y - origin.y,
        props: {
          w: pos.w,
          h: pos.h,
          nodeId: node.id,
          title: node.label,
          nodeType: node.type,
          typeLabel: type?.label ?? node.type,
          color: type?.color ?? "#374151",
          expanded: false,
          showFigure: false,
          figureIndex: 0,
          showQuality: false,
        },
        meta: buildNodeMeta(node, index, globalStruct),
      } as unknown as DiscourseNodeShape);
    }
    if (nodeShapes.length) editor.createShapes(nodeShapes);

    // 5. Create bound River-Routed arrows
    if (showArrows) {
      arrowsCreated = syncRelationArrows(editor, index, {
        presetId,
        showAllLinks,
        showLabels,
        arrowSpecs: plan.arrowSpecs,
      });
    }
  };

  editor.run(exec, { history: recordHistory ? "record" : "ignore", ignoreShapeLock: true });
  editor.selectNone();
  fitCanvasWithInset(editor, 300);
  return { nodesPlaced: nodes.length, arrowsCreated };
}

/** Backwards-compatible alias for `applyLayoutPreset`. */
export function applyPresetForceLayout(
  editor: Editor,
  index: GraphIndex,
  presetId: LayoutPresetId,
  opts: ApplyLayoutOptions = {},
): { nodesPlaced: number; arrowsCreated: number } {
  return applyLayoutPreset(editor, index, presetId, opts);
}

/**
 * Re-run EpiFlow (or SMACOF) on whichever discourse-node cards are currently placed on the canvas,
 * preserving card state (`expanded`, `showFigure`, `showQuality`) and user annotations while
 * rebuilding clean Territory Frames, Dispute callouts, and River-Routed arrows.
 */
export function relayoutCurrentCards(
  editor: Editor,
  index: GraphIndex,
  presetId: LayoutPresetId,
  optsOrShowArrows?:
    | { algorithm?: LayoutAlgorithmId; showArrows?: boolean; showAllLinks?: boolean; showLabels?: boolean }
    | boolean,
  legacyShowLabels = false,
): { nodesMoved: number; arrowsCreated: number } {
  const algorithm: LayoutAlgorithmId =
    typeof optsOrShowArrows === "object" && optsOrShowArrows ? (optsOrShowArrows.algorithm ?? "epiflow") : "epiflow";
  const showArrows =
    typeof optsOrShowArrows === "boolean"
      ? optsOrShowArrows
      : (optsOrShowArrows?.showArrows ?? true);
  const showAllLinks =
    typeof optsOrShowArrows === "object" && optsOrShowArrows ? (optsOrShowArrows.showAllLinks ?? false) : false;
  const showLabels =
    typeof optsOrShowArrows === "boolean"
      ? legacyShowLabels
      : (optsOrShowArrows?.showLabels ?? false);

  const placedShapes = editor
    .getCurrentPageShapes()
    .filter((s): s is DiscourseNodeShape => s.type === DISCOURSE_NODE_SHAPE);

  const uniqueNodes: GraphNode[] = [];
  const shapesByNodeId = new Map<string, DiscourseNodeShape[]>();
  for (const s of placedShapes) {
    const node = index.nodesById.get(s.props.nodeId);
    if (!node) continue;
    const list = shapesByNodeId.get(node.id);
    if (list) list.push(s);
    else {
      shapesByNodeId.set(node.id, [s]);
      uniqueNodes.push(node);
    }
  }
  if (!uniqueNodes.length) return { nodesMoved: 0, arrowsCreated: 0 };

  const globalStruct = discoverGlobalStructure(index);
  const plan = buildPlanForNodes(index, uniqueNodes, presetId, algorithm, globalStruct);
  let arrowsCreated = 0;

  editor.run(() => {
    const pageId = editor.getCurrentPageId();
    // 1. Reparent existing DiscourseNode cards to page root FIRST so deleting old frames doesn't delete cards!
    const framedCardIds = placedShapes.filter((s) => s.parentId !== pageId).map((s) => s.id);
    if (framedCardIds.length) editor.reparentShapes(framedCardIds, pageId);

    // 2. Clear old auto-decorations & auto-arrows
    clearAutoArrows(editor);
    clearAutoDecor(editor);

    // 3. Create fresh Territory frames, Dispute callouts, and Stage headers
    const frameIdByKey = new Map<string, TLShapeId>();
    const frameOriginByKey = new Map<string, { x: number; y: number }>();
    const nodeFrameKey = new Map<string, string>();

    const frameShapes: Parameters<Editor["createShapes"]>[0] = [];
    for (const fp of plan.frames) {
      const fid = createShapeId();
      frameIdByKey.set(fp.key, fid);
      frameOriginByKey.set(fp.key, { x: fp.x, y: fp.y });
      for (const nid of fp.memberNodeIds) nodeFrameKey.set(nid, fp.key);
      frameShapes.push({
        id: fid,
        type: "frame",
        parentId: pageId,
        x: fp.x,
        y: fp.y,
        props: { w: fp.w, h: fp.h, name: fp.name, color: fp.color },
        meta: { dgAutoDecor: true, dgTerritoryFrame: true, dgFrameKind: fp.kind },
      } as unknown as TLFrameShape);
    }
    if (frameShapes.length) editor.createShapes(frameShapes);

    const calloutShapes: Parameters<Editor["createShapes"]>[0] = [];
    for (const cp of plan.callouts) {
      const parentId: TLParentId = (cp.parentFrameKey && frameIdByKey.get(cp.parentFrameKey)) || pageId;
      const origin = (cp.parentFrameKey && frameOriginByKey.get(cp.parentFrameKey)) || { x: 0, y: 0 };
      calloutShapes.push({
        id: createShapeId(),
        type: "geo",
        parentId,
        isLocked: true,
        x: cp.x - origin.x,
        y: cp.y - origin.y,
        opacity: 0.72,
        props: {
          geo: "rectangle",
          dash: "dashed",
          url: "",
          w: cp.w,
          h: cp.h,
          growY: 0,
          scale: 1,
          flipX: false,
          flipY: false,
          labelColor: "red",
          color: "red",
          fill: "semi",
          size: "s",
          font: "sans",
          align: "start",
          verticalAlign: "start",
          richText: toRichText(cp.label),
        },
        meta: { dgAutoDecor: true, dgAutoCallout: true },
      } as unknown as TLGeoShape);
    }
    if (calloutShapes.length) editor.createShapes(calloutShapes);

    const headerShapes: Parameters<Editor["createShapes"]>[0] = [];
    for (const sh of plan.stageHeaders) {
      headerShapes.push({
        id: createShapeId(),
        type: "text",
        parentId: pageId,
        isLocked: true,
        x: sh.x,
        y: sh.y,
        opacity: 0.65,
        props: {
          color: "grey",
          size: "m",
          font: "sans",
          textAlign: "start",
          w: sh.w,
          richText: toRichText(sh.text),
          scale: 1,
          autoSize: true,
        },
        meta: { dgAutoDecor: true, dgStageHeader: true },
      } as unknown as TLTextShape);
    }
    if (headerShapes.length) editor.createShapes(headerShapes);

    // 4. Move cards into new frames & update tiered dimensions + metadata (preserving expanded/figure/quality state!)
    const updates: Parameters<Editor["updateShapes"]>[0] = [];
    const byTargetFrame = new Map<TLShapeId, TLShapeId[]>();
    for (const [nodeId, list] of shapesByNodeId.entries()) {
      const pos = plan.positions.get(nodeId);
      const node = index.nodesById.get(nodeId);
      if (!pos || !node) continue;
      const fk = nodeFrameKey.get(nodeId);
      const targetFrameId = fk ? frameIdByKey.get(fk) : undefined;
      const origin = fk ? (frameOriginByKey.get(fk) ?? { x: 0, y: 0 }) : { x: 0, y: 0 };

      list.forEach((shape, copyIdx) => {
        if (targetFrameId) {
          (byTargetFrame.get(targetFrameId) ?? byTargetFrame.set(targetFrameId, []).get(targetFrameId)!).push(shape.id);
        }
        updates.push({
          id: shape.id,
          type: DISCOURSE_NODE_SHAPE,
          x: pos.x + copyIdx * 32 - (targetFrameId ? origin.x : 0),
          y: pos.y + copyIdx * 32 - (targetFrameId ? origin.y : 0),
          props: {
            w: pos.w,
            h: shape.props.expanded || shape.props.showFigure || shape.props.showQuality ? shape.props.h : pos.h,
          },
          meta: { ...shape.meta, ...buildNodeMeta(node, index, globalStruct) },
        });
      });
    }

    // Reparent first to target frames, then apply frame-local coordinates cleanly
    for (const [fid, ids] of byTargetFrame.entries()) {
      editor.reparentShapes(ids, fid);
    }
    if (updates.length) editor.updateShapes(updates);

    if (showArrows) {
      arrowsCreated = syncRelationArrows(editor, index, {
        presetId,
        showAllLinks,
        showLabels,
        arrowSpecs: plan.arrowSpecs,
      });
    }
  }, { ignoreShapeLock: true });

  fitCanvasWithInset(editor, 300);
  return { nodesMoved: placedShapes.length, arrowsCreated };
}
