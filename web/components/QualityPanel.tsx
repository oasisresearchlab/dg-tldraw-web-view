"use client";

import { useMemo, useState } from "react";
import type { GraphNode } from "@dg/shared";
import {
  RATING_WORD,
  TONE_COLOR,
  ratingTone,
  readQuality,
  rowDetail,
  tripodOrder,
  useQualityFile,
  type PaperQuality,
  type SignalDetail,
  type Tone,
  type ToolCheck,
} from "@/lib/quality";
import { Lightbox, type LightboxImage } from "./Lightbox";

const Dot = ({ tone }: { tone: Tone }) => (
  <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: TONE_COLOR[tone] }} />
);
const word = (v: string) => RATING_WORD[v] ?? v.replace(/-/g, " ");

/**
 * The Node tab's Quality signals section, after the LIVES node page: rows grouped Transparency /
 * Openness / Rigor / Integrity, each with a dot and a status word. Click a row to see the detail
 * behind it: the final verdict, each rater's quote with its page crop, verifier scores, and
 * scripted checks. Paper-level: an EVD shows its paper's signals.
 */
export function QualityPanel({ node, liveUrl }: { node: GraphNode; liveUrl?: string }) {
  const [open, setOpen] = useState(false);
  const file = useQualityFile(open);
  const citekey = node.extras.citekey as string | undefined;
  const paper = citekey ? file?.papers[citekey] : undefined;
  const quality = useMemo(() => readQuality(node, paper?.dataFair), [node, paper]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState<LightboxImage | null>(null);
  if (!quality) return null;

  const imageUrl = (path: string) => (file?.imageBase ?? "") + path;

  return (
    <details
      className="dg-fold mt-4 rounded-md border border-[var(--dg-line)] bg-[var(--dg-card)] px-3 py-2 text-xs"
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary className="text-xs font-semibold">Quality signals</summary>
      <p className="mt-1 text-[11px] text-[var(--dg-muted)]">
        Paper-level ratings{citekey ? <> for <b>@{citekey}</b></> : null}.{" "}
        {file === undefined ? "Loading detail…" : file === null ? "Detail unavailable." : paper ? "Click a row for the evidence behind it." : "No detail exported for this paper."}
      </p>
      <div className="mt-2 grid gap-3">
        {quality.groups.map((g) => (
          <div key={g.name}>
            <div className="border-b-2 border-[var(--dg-ink)] pb-0.5 font-semibold">{g.name}</div>
            {g.sections.map((sec, i) => (
              <div key={sec.subgroup ?? i}>
                {sec.subgroup && <div className="mt-1.5 text-[11px] text-[var(--dg-muted)]">{sec.subgroup}</div>}
                {sec.rows.map((r) => {
                  const hasDetail = r.key === "tripod" ? Boolean(paper && Object.keys(paper.signals).some((k) => k.startsWith("tripod-"))) : rowDetail(paper, r).length > 0;
                  const isOpen = expanded === r.key;
                  return (
                    <div key={r.key} className="border-b border-[var(--dg-line)] last:border-0">
                      <button
                        type="button"
                        disabled={!hasDetail}
                        onClick={() => setExpanded(isOpen ? null : r.key)}
                        className={`flex w-full items-center justify-between gap-3 py-1 text-left ${hasDetail ? "cursor-pointer hover:bg-[var(--dg-bg)]" : "cursor-default"}`}
                        title={hasDetail ? (isOpen ? "Hide the detail" : "Show the evidence behind this rating") : `${r.label}: ${r.status}`}
                      >
                        <span className={hasDetail ? "underline decoration-dotted underline-offset-2" : ""}>
                          {hasDetail && <span className="mr-1 inline-block w-2 text-[var(--dg-muted)]">{isOpen ? "▾" : "▸"}</span>}
                          {r.label}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5 text-[var(--dg-muted)]">
                          <Dot tone={r.tone} />
                          {r.status}
                        </span>
                      </button>
                      {isOpen && paper && (
                        <div className="mb-2 rounded bg-[var(--dg-bg)] p-2">
                          {r.key === "tripod" ? (
                            <TripodDetail paper={paper} imageUrl={imageUrl} onZoom={setZoomed} />
                          ) : (
                            rowDetail(paper, r).map(({ id, detail }) => (
                              <SignalBody key={id} detail={detail} paper={paper} imageUrl={imageUrl} onZoom={setZoomed} />
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        ))}
        {liveUrl && (
          <a href={liveUrl} target="_blank" rel="noopener noreferrer" className="text-[var(--dg-accent)] underline">
            Open this node on LIVES ↗
          </a>
        )}
      </div>
      {zoomed && <Lightbox image={zoomed} onClose={() => setZoomed(null)} />}
    </details>
  );
}

function SignalBody({
  detail,
  paper,
  imageUrl,
  onZoom,
}: {
  detail: SignalDetail;
  paper: PaperQuality;
  imageUrl: (p: string) => string;
  onZoom: (i: LightboxImage) => void;
}) {
  const tools = detail.toolChecks.map((id) => paper.provenance.find((t) => t.id === id)).filter((t): t is ToolCheck => Boolean(t));
  const isWord = /^[a-z-]+$/.test(detail.final);
  return (
    <div className="space-y-2">
      <div>
        <div className="font-semibold">
          {detail.label}
          {isWord && (
            <span className="ml-2 inline-flex items-center gap-1 font-normal text-[var(--dg-muted)]">
              <Dot tone={ratingTone(detail.final)} /> {word(detail.final)}
            </span>
          )}
        </div>
        {detail.summary && <p className="mt-0.5 text-[var(--dg-muted)]">{detail.summary}</p>}
        {!isWord && detail.final !== detail.summary && <p className="mt-0.5">{detail.final}</p>}
      </div>

      {detail.ratings.map((r, i) => (
        <div key={i} className="rounded border border-[var(--dg-line)] bg-[var(--dg-card)] p-2">
          <div className="flex items-center gap-1.5 font-medium">
            {r.rater}
            <span className="inline-flex items-center gap-1 font-normal text-[var(--dg-muted)]">
              <Dot tone={ratingTone(r.rating)} /> {word(r.rating)}
            </span>
          </div>
          {r.quote && <blockquote className="mt-1 border-l-2 border-[var(--dg-line)] pl-2 italic">“{r.quote}”</blockquote>}
          {r.locator && <div className="mt-0.5 text-[11px] text-[var(--dg-muted)]">{r.locator}</div>}
          {r.screenshot && (
            // eslint-disable-next-line @next/next/no-img-element -- page crop served by LIVES
            <img
              src={imageUrl(r.screenshot)}
              alt={`Page crop: ${r.locator}`}
              loading="lazy"
              onClick={() => onZoom({ url: imageUrl(r.screenshot!), label: `${r.rater}: ${r.locator}`, caption: `${detail.label}. ${r.rater}, ${r.locator}` })}
              className="mt-1 block w-full cursor-zoom-in rounded border border-[var(--dg-line)]"
              title="Click to enlarge"
            />
          )}
        </div>
      ))}

      {detail.checks.length > 0 && (
        <div>
          <div className="text-[11px] font-semibold text-[var(--dg-muted)]">Quote checks (does the quote support the rating?)</div>
          <ul className="mt-0.5">
            {detail.checks.map((c) => (
              <li key={c.verifier} className="flex justify-between gap-2">
                <span>{c.verifier}</span>
                <span className="text-[var(--dg-muted)]">{c.score != null ? c.score.toFixed(2) : c.note}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {tools.length > 0 && (
        <div>
          <div className="text-[11px] font-semibold text-[var(--dg-muted)]">Scripted checks</div>
          <ul className="mt-0.5 space-y-1">
            {tools.map((t) => (
              <li key={t.id}>
                <span className="font-medium">{t.label}</span>{" "}
                <span className="text-[var(--dg-muted)]">({t.tool}, {t.status})</span>: {t.result}
                {t.url && /^https?:/.test(t.url) && (
                  <>
                    {" "}
                    <a href={t.url} target="_blank" rel="noopener noreferrer" className="text-[var(--dg-accent)] underline">
                      link ↗
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** TRIPOD-LLM: the counts, then every checklist item (problems first), each expandable. */
function TripodDetail({ paper, imageUrl, onZoom }: { paper: PaperQuality; imageUrl: (p: string) => string; onZoom: (i: LightboxImage) => void }) {
  const [item, setItem] = useState<string | null>(null);
  const items = Object.entries(paper.signals)
    .filter(([id]) => id.startsWith("tripod-"))
    .sort(([a], [b]) => tripodOrder(a).localeCompare(tripodOrder(b)));
  const t = paper.tripod;
  const groups: [string, (v: string) => boolean][] = [
    ["Partial or not reported", (v) => v === "partial" || v === "not-reported"],
    ["Fully reported", (v) => v === "fully"],
    ["Not applicable or unclear", (v) => !["partial", "not-reported", "fully"].includes(v)],
  ];
  return (
    <div>
      {t && (
        <p className="font-semibold">
          {t.fully} fully, {t.partial} partial, {t["not-reported"]} not reported, {t["not-applicable"]} not applicable.{" "}
          <span className="font-normal text-[var(--dg-muted)]">
            {t.pct}% of the {t.applicable} applicable items reported (partial counts as half), {t.level}.
          </span>
        </p>
      )}
      {groups.map(([name, test]) => {
        const rows = items.filter(([, s]) => test(s.final));
        if (!rows.length) return null;
        return (
          <div key={name} className="mt-2">
            <div className="text-[11px] font-semibold text-[var(--dg-muted)]">{name}</div>
            {rows.map(([id, s]) => (
              <div key={id} className="border-b border-[var(--dg-line)] last:border-0">
                <button
                  type="button"
                  onClick={() => setItem(item === id ? null : id)}
                  className="flex w-full items-center justify-between gap-2 py-0.5 text-left hover:bg-[var(--dg-card)]"
                >
                  <span>
                    <span className="mr-1 inline-block w-2 text-[var(--dg-muted)]">{item === id ? "▾" : "▸"}</span>
                    {s.label.replace(/^TRIPOD-LLM /, "")}
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-[var(--dg-muted)]">
                    <Dot tone={ratingTone(s.final)} /> {word(s.final)}
                  </span>
                </button>
                {item === id && (
                  <div className="mb-1 ml-3">
                    <SignalBody detail={s} paper={paper} imageUrl={imageUrl} onZoom={onZoom} />
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
