#!/usr/bin/env node
// Convert a MIRA JSON-LD graph (MIRA v0.1 + optional PROV used/generated/part_of/next)
// into the Discourse Graph JSON-LD format read by tools/import-jsonld.mjs.
//
//   node tools/mira-to-dg-jsonld.mjs <mira.jsonld> [--out data/experiment_1_softland.jsonld]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
let input = null;
let out = path.join(here, "..", "data", "experiment_1_softland.jsonld");
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out") out = args[++i];
  else if (!input) input = args[i];
}
if (!input) {
  console.error("usage: mira-to-dg-jsonld.mjs <mira.jsonld> [--out FILE]");
  process.exit(1);
}

const rawDoc = JSON.parse(fs.readFileSync(input, "utf8"));
const items = Array.isArray(rawDoc["@graph"]) ? rawDoc["@graph"] : [];
const asList = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const typesOf = (n) => asList(n["@type"]);
const primaryType = (n) => {
  const t = typesOf(n);
  if (t.includes("RelationInstance")) return "RelationInstance";
  return t[0] || "Entity";
};

const byId = new Map(items.map((n) => [n["@id"], n]));

// Resolve UserAccount IRIs to human-readable contributor names
const accountNames = new Map();
for (const n of items) {
  if (primaryType(n) === "UserAccount") {
    accountNames.set(n["@id"], n.accountName || n["@id"]);
  }
}

// Collect reified RelationInstance warrants keyed by source|pred|destination
const warrantsByEdge = new Map();
const warrantsByNode = new Map();
for (const n of items) {
  if (primaryType(n) === "RelationInstance") {
    const pred = typesOf(n).includes("opposes") ? "opposes" : "supports";
    const key = `${n.source}|${pred}|${n.destination}`;
    warrantsByEdge.set(key, n);
    for (const endId of [n.source, n.destination]) {
      if (!warrantsByNode.has(endId)) warrantsByNode.set(endId, []);
      warrantsByNode.get(endId).push({ pred, raw: n });
    }
  }
}

// Walk ordered Study steps (part_of + next) to assign clean step numbers & task tags
const stepNodes = items.filter((n) => primaryType(n) === "Study" && n.part_of);
const nextTargets = new Set(stepNodes.map((n) => n.next).filter(Boolean));
const orderedSteps = [];
{
  let cur = stepNodes.find((n) => !nextTargets.has(n["@id"]))?.["@id"] ?? null;
  const seen = new Set();
  while (cur && byId.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    orderedSteps.push(cur);
    cur = byId.get(cur)?.next ?? null;
  }
  for (const s of stepNodes) {
    if (!seen.has(s["@id"])) orderedSteps.push(s["@id"]);
  }
}
const stepNumById = new Map(orderedSteps.map((id, i) => [id, i + 1]));

const STEP_TASKS = {
  1: { slug: "step-1-roundtrip", label: "Step 1 · Ingest & Round-Trip" },
  2: { slug: "step-2-store-limits", label: "Step 2 · Store Ceilings" },
  3: { slug: "step-3-code-queries", label: "Step 3 · Developer Queries" },
  4: { slug: "step-4-drafts-fileless", label: "Step 4 · Drafts & Fileless Boot" },
  5: { slug: "step-5-rule-tables", label: "Step 5 · Editable Rule Tables" },
  6: { slug: "step-6-audit", label: "Step 6 · Independent Audit" },
};
const OPEN_WORK_TASK = { slug: "open-next-work", label: "Open Requests & Follow-Ons" };

// Assign clean, deterministic, human-friendly DG page ids (no cryptic swarm jargon)
const slugify = (iri) => String(iri).split(/[/:]/).pop().replace(/[^a-zA-Z0-9_-]/g, "-");

const typeCounters = { QUE: 0, CLM: 0, EVD: 0, STU: 0, PRO: 0, REQ: 0, SRC: 0 };
const miraToDgId = new Map();
const miraToDgType = new Map();

function mapMiraType(n) {
  const t = primaryType(n);
  if (t === "Question") return "QUE";
  if (t === "Claim") return "CLM";
  if (t === "Evidence") return "EVD";
  if (t === "Study") return "STU";
  if (t === "Protocol") return "PRO";
  if (t === "Request") return "REQ";
  if (t === "Entity" || t === "SourceDocument") return "SRC";
  return null; // UserAccount & RelationInstance are folded cleanly into metadata/relations
}

for (const n of items) {
  const dgType = mapMiraType(n);
  if (!dgType) continue;
  let shortId;
  if (dgType === "STU") {
    if (!n.part_of && (n.used || n.generated)) shortId = "EXP-1";
    else if (stepNumById.has(n["@id"])) shortId = `STEP-${stepNumById.get(n["@id"])}`;
    else shortId = `NEXT-${++typeCounters.STU}`;
  } else {
    shortId = `${dgType}-${++typeCounters[dgType]}`;
  }
  miraToDgId.set(n["@id"], `exp1:${shortId}`);
  miraToDgType.set(n["@id"], dgType);
}

// Compute live epistemic standing for every Claim purely from incoming supports/opposes edges
const claimSup = new Map();
const claimOpp = new Map();
const claimSupByClaim = new Map();
for (const n of items) {
  const t = primaryType(n);
  for (const dst of asList(n.supports)) {
    claimSup.set(dst, (claimSup.get(dst) || 0) + 1);
    if (t === "Claim") claimSupByClaim.set(dst, (claimSupByClaim.get(dst) || 0) + 1);
  }
  for (const dst of asList(n.opposes)) {
    claimOpp.set(dst, (claimOpp.get(dst) || 0) + 1);
  }
}

function claimStanding(id) {
  const sup = claimSup.get(id) || 0;
  const opp = claimOpp.get(id) || 0;
  const cSup = claimSupByClaim.get(id) || 0;
  if (opp > 0 && sup > 0) return `Contested (${sup}+ / ${opp}✕)`;
  if (opp > 0) return `Opposed (${opp}✕)`;
  if (cSup > 0 && sup === cSup) return id.includes("research-frontier") ? `Open Research Frontier (+${cSup})` : `Synthesis (+${cSup})`;
  if (sup > 0) return `Supported (+${sup})`;
  return "Open";
}

// Infer clean task/* tags for every node so ExplorePane's Task dropdown groups by step!
const nodeTaskInfos = new Map();
const addTask = (id, info) => {
  if (!info) return;
  if (!nodeTaskInfos.has(id)) nodeTaskInfos.set(id, new Map());
  nodeTaskInfos.get(id).set(info.slug, info);
};

for (const sId of orderedSteps) {
  const step = byId.get(sId);
  const info = STEP_TASKS[stepNumById.get(sId)];
  addTask(sId, info);
  for (const p of asList(step.follows)) addTask(p, info);
  for (const a of asList(step.generated)) addTask(a, info);
  for (const evId of asList(step.grounds)) {
    addTask(evId, info);
    const ev = byId.get(evId);
    if (ev?.observationBase) addTask(ev.observationBase, info);
    for (const cId of [...asList(ev?.supports), ...asList(ev?.opposes)]) addTask(cId, info);
  }
}
for (const n of items) {
  const t = primaryType(n);
  if (t === "Request" || (t === "Study" && !n.part_of && !n.used && !n.generated)) {
    addTask(n["@id"], OPEN_WORK_TASK);
    for (const cId of asList(n.request_target)) addTask(cId, OPEN_WORK_TASK);
  }
  if (t === "Claim") {
    // Propagate synthesis tasks from supporting claims
    for (const dst of asList(n.supports)) {
      for (const info of nodeTaskInfos.get(n["@id"])?.values() ?? []) addTask(dst, info);
    }
  }
}

// Official MIRA 7-Hue Palette (mira.css inks tuned for crisp white header text contrast in tldraw cards)
const SCHEMA_NODES = [
  {
    "@id": "exp1:schema/QUE",
    "@type": "nodeSchema",
    label: "Question",
    subClassOf: "dg:Question",
    prefix: "QUE",
    color: "#B57A16",
    content: "Research question framing what Experiment 1 investigated.",
  },
  {
    "@id": "exp1:schema/CLM",
    "@type": "nodeSchema",
    label: "Claim",
    subClassOf: "dg:Claim",
    prefix: "CLM",
    color: "#2C6A29",
    content: "Atomic, neutrally phrased proposition whose standing emerges live from supporting and opposing links.",
  },
  {
    "@id": "exp1:schema/EVD",
    "@type": "nodeSchema",
    label: "Evidence",
    subClassOf: "dg:Evidence",
    prefix: "EVD",
    color: "#3B6E75",
    content: "Single empirical observation grounded in an experimental step and concrete artifact.",
  },
  {
    "@id": "exp1:schema/STU",
    "@type": "nodeSchema",
    label: "Study Step",
    prefix: "STU",
    color: "#1F5596",
    content: "Concrete ordered experimental step (part_of + next) or proposed follow-on study.",
  },
  {
    "@id": "exp1:schema/PRO",
    "@type": "nodeSchema",
    label: "Protocol",
    prefix: "PRO",
    color: "#793795",
    content: "Explicit method followed during an experimental step.",
  },
  {
    "@id": "exp1:schema/REQ",
    "@type": "nodeSchema",
    label: "Request",
    prefix: "REQ",
    color: "#3E4EC7",
    content: "Actionable next engineering or research work unit targeting unsettled claims.",
  },
  {
    "@id": "exp1:schema/SRC",
    "@type": "nodeSchema",
    label: "Artifact",
    subClassOf: "dg:Source",
    prefix: "SRC",
    color: "#57534E",
    content: "Concrete input repository, live server, log, code runner, or report used or generated by a step.",
  },
];

// Full MIRA v0.1 + 4 agreed additive provenance relations (forward + inverse labels)
const RELATION_DEFS = [
  ["supports", "Supports", "Supported by", "dg:supportsCE", ["exp1:schema/EVD", "exp1:schema/CLM"], ["exp1:schema/CLM"]],
  ["opposes", "Opposes", "Opposed by", "dg:opposesCE", ["exp1:schema/EVD", "exp1:schema/CLM"], ["exp1:schema/CLM"]],
  ["addresses", "Addresses", "Addressed by", "dg:informsCQ", ["exp1:schema/CLM"], ["exp1:schema/QUE"]],
  ["next", "Next step", "Previous step", null, ["exp1:schema/STU"], ["exp1:schema/STU"]],
  ["part_of", "Part of", "Contains step", null, ["exp1:schema/STU"], ["exp1:schema/STU"]],
  ["follows", "Follows protocol", "Followed by", null, ["exp1:schema/STU"], ["exp1:schema/PRO"]],
  ["used", "Used artifact", "Used by step", null, ["exp1:schema/STU"], ["exp1:schema/SRC"]],
  ["generated", "Generated artifact", "Generated by step", null, ["exp1:schema/STU"], ["exp1:schema/SRC"]],
  ["grounds", "Grounds evidence", "Observed during", null, ["exp1:schema/STU"], ["exp1:schema/EVD"]],
  ["observation_base", "Observed on artifact", "Observation base for", null, ["exp1:schema/EVD"], ["exp1:schema/SRC"]],
  ["request_target", "Targets claim", "Targeted by request", null, ["exp1:schema/REQ"], ["exp1:schema/CLM"]],
  ["request_for", "Proposes study", "Proposed by request", null, ["exp1:schema/REQ"], ["exp1:schema/STU"]],
];

const SCHEMA_RELS = [];
for (const [id, label, invLabel, core, domain, range] of RELATION_DEFS) {
  SCHEMA_RELS.push({
    "@id": `exp1:rel/${id}`,
    "@type": "relationDef",
    label,
    domain,
    range,
    ...(core ? { subPropertyOf: core } : {}),
  });
  SCHEMA_RELS.push({
    "@id": `exp1:rel/${id}-inverse`,
    "@type": "relationDef",
    label: invLabel,
    inverseOf: `exp1:rel/${id}`,
  });
}

// Build rich DG node instances
const INSTANCE_NODES = [];
for (const n of items) {
  const dgId = miraToDgId.get(n["@id"]);
  const dgType = miraToDgType.get(n["@id"]);
  if (!dgId || !dgType) continue;

  const title = n.title || n["@id"];
  const creator = n.creator ? accountNames.get(n.creator) || n.creator : null;
  const tasksMap = nodeTaskInfos.get(n["@id"]);
  const taskEntries = tasksMap ? [...tasksMap.values()] : [];
  const tags = taskEntries.map((t) => `task/${t.slug}`);

  // Build readable markdown body with provenance, locator, and reified warrants
  const mdParts = [];
  if (n.content) mdParts.push(n.content);
  if (n.description) mdParts.push(n.description);
  if (n.locator) {
    mdParts.push(/^https?:\/\//.test(n.locator) ? `**Locator:** [${n.locator}](${n.locator})` : `**Locator:** \`${n.locator}\``);
  }

  if (dgType === "EVD" && n.observationOriginActivity) {
    const stepDg = miraToDgId.get(n.observationOriginActivity);
    const stepObj = byId.get(n.observationOriginActivity);
    if (stepDg && stepObj) {
      mdParts.push(`**Observed during:** [${stepObj.title}](#${stepDg.split(":")[1]})`);
    }
  }

  const nodeWarrants = warrantsByNode.get(n["@id"]) ?? [];
  if (nodeWarrants.length) {
    const lines = nodeWarrants.map(({ pred, raw }) => {
      const otherId = raw.source === n["@id"] ? raw.destination : raw.source;
      const otherDg = miraToDgId.get(otherId);
      const otherObj = byId.get(otherId);
      const dir = raw.source === n["@id"] ? (pred === "opposes" ? "Opposes" : "Supports") : (pred === "opposes" ? "Opposed by" : "Supported by");
      return `> **${dir}** ${otherDg && otherObj ? `[${otherObj.title}](#${otherDg.split(":")[1]})` : otherId}: ${raw.content}`;
    });
    mdParts.push(`### Epistemic Warrants\n\n${lines.join("\n\n")}`);
  }

  const extras = {
    miraId: n["@id"],
    miraType: primaryType(n),
  };
  if (taskEntries.length === 1) extras.taskType = taskEntries[0].label;
  if (n.locator) extras.locator = n.locator;

  // Give SRC artifacts a clean citekey and link EVDs to their artifact citekey so EVD cards show clickable Source strips!
  if (dgType === "SRC") {
    extras.citekey = slugify(n["@id"]);
  } else if (dgType === "EVD" && n.observationBase) {
    extras.citekey = slugify(n.observationBase);
  }
  if (dgType === "STU") {
    if (stepNumById.has(n["@id"])) {
      extras.stepNumber = stepNumById.get(n["@id"]);
      extras.studyRole = "step";
    } else if (n.used || n.generated) {
      extras.studyRole = "parent";
    } else {
      extras.studyRole = "proposed";
    }
  }

  const status = dgType === "CLM"
    ? claimStanding(n["@id"])
    : (dgType === "STU" && extras.studyRole === "proposed" ? "Proposed Follow-On" : null);

  INSTANCE_NODES.push({
    "@id": dgId,
    "@type": `exp1:schema/${dgType}`,
    title,
    label: title,
    content: mdParts.join("\n\n"),
    ...(n.created ? { created: n.created } : {}),
    ...(creator ? { creator } : {}),
    ...(status ? { status } : {}),
    ...(tags.length ? { tags } : {}),
    extras,
  });
}

// Build ALL explicit relationInstance records (MIRA v0.1 + 4 additive provenance relations)
const INSTANCE_RELS = [];
const addRel = (pred, srcMira, dstMira) => {
  const src = miraToDgId.get(srcMira);
  const dst = miraToDgId.get(dstMira);
  if (!src || !dst) return;
  INSTANCE_RELS.push({
    "@id": `exp1:rel/${pred}/${src.split(":")[1]}/${dst.split(":")[1]}`,
    "@type": "relationInstance",
    predicate: `exp1:rel/${pred}`,
    source: src,
    destination: dst,
  });
};

for (const n of items) {
  const id = n["@id"];
  if (!miraToDgId.has(id)) continue;
  for (const t of asList(n.supports)) addRel("supports", id, t);
  for (const t of asList(n.opposes)) addRel("opposes", id, t);
  for (const t of asList(n.addresses)) addRel("addresses", id, t);
  if (n.next) addRel("next", id, n.next);
  if (n.part_of) addRel("part_of", id, n.part_of);
  for (const t of asList(n.follows)) addRel("follows", id, t);
  for (const t of asList(n.used)) addRel("used", id, t);
  for (const t of asList(n.generated)) addRel("generated", id, t);
  for (const t of asList(n.grounds)) addRel("grounds", id, t);
  if (n.observationBase) addRel("observation_base", id, n.observationBase);
  for (const t of asList(n.request_target)) addRel("request_target", id, t);
  for (const t of asList(n.request_for)) addRel("request_for", id, t);
}

const baseContext = JSON.parse(fs.readFileSync(path.join(here, "..", "schema", "context.jsonld"), "utf8"))["@context"];
const outDoc = {
  "@context": {
    ...baseContext,
    exp1: "urn:softland:exp1/",
  },
  "@id": "urn:softland:exp1/graph",
  "dct:title": "Experiment 1: Softland Code in Softland (MIRA Graph)",
  "prov:generatedAtTime": new Date().toISOString(),
  "@graph": [...SCHEMA_NODES, ...SCHEMA_RELS, ...INSTANCE_NODES, ...INSTANCE_RELS],
};

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(outDoc, null, 2) + "\n", "utf8");
console.log(
  `wrote ${out}: ${SCHEMA_NODES.length} node schemas, ${RELATION_DEFS.length} relation defs (+inverses), ${INSTANCE_NODES.length} nodes, ${INSTANCE_RELS.length} relations`,
);
