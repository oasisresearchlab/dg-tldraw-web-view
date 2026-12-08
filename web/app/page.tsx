"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { RECENT_ROOMS_KEY, slugifyRoomId } from "@/lib/rooms";
import { LAYOUT_PRESETS, getAvailablePresets, getRecommendedTaskScope } from "@/lib/epiflowLayout";
import { GraphProvider, useGraph } from "@/components/GraphProvider";

const readRecent = () => {
  try {
    return localStorage.getItem(RECENT_ROOMS_KEY) ?? "[]";
  } catch {
    return "[]";
  }
};
const subscribeToStorage = (cb: () => void) => {
  window.addEventListener("storage", cb);
  return () => window.removeEventListener("storage", cb);
};

function HomeContent() {
  const router = useRouter();
  const { index } = useGraph();
  const [name, setName] = useState("");
  const synced = Boolean(process.env.NEXT_PUBLIC_SYNC_URL);
  const recentRaw = useSyncExternalStore(subscribeToStorage, readRecent, () => "[]");
  const recent = useMemo<string[]>(() => {
    try {
      const parsed: unknown = JSON.parse(recentRaw);
      return Array.isArray(parsed) ? parsed.filter((r): r is string => typeof r === "string") : [];
    } catch {
      return [];
    }
  }, [recentRaw]);

  const presets = useMemo(() => (index ? getAvailablePresets(index) : LAYOUT_PRESETS), [index]);
  const recommendedTask = useMemo(() => (index ? getRecommendedTaskScope(index) : null), [index]);

  const open = (raw: string) => {
    const id = slugifyRoomId(raw);
    if (id) router.push(`/c/${id}`);
  };

  return (
    <main className="mx-auto max-w-2xl px-4 py-14">
      <h1 className="text-3xl font-semibold tracking-tight">Discourse Graph Canvas</h1>
      <p className="mt-3 text-[15px] leading-relaxed text-[var(--dg-muted)]">
        A collaborative tldraw canvas for exploring discourse graphs. Open a structured starting view where
        Questions or Sources frame swimlanes, orthogonal arrows stay clear of card text, and clicking any card
        spotlights its linked reasoning chain.
      </p>

      <section className="mt-8">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--dg-muted)]">
            Starting Views
          </h2>
          {index && (
            <span className="font-mono text-[11px] text-[var(--dg-muted)]">
              {index.data.nodes.length.toLocaleString()} nodes · {index.data.relations.length.toLocaleString()} relations
            </span>
          )}
        </div>
        <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {presets.map((p) => {
            const qs = new URLSearchParams({ preset: p.id });
            if (recommendedTask) qs.set("task", recommendedTask);
            return (
              <Link
                key={p.id}
                href={`/c/view-${p.id}?${qs.toString()}`}
                className="group rounded-lg border border-[var(--dg-line)] bg-white p-3.5 transition-colors hover:border-[var(--dg-accent)]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--dg-ink)] group-hover:text-[var(--dg-accent)]">
                    {p.label}
                  </span>
                  <span className="text-xs text-[var(--dg-muted)]">→</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--dg-muted)]">{p.description}</p>
              </Link>
            );
          })}
        </div>
      </section>

      <form
        className="mt-8 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          open(name);
        }}
      >
        <input
          className="flex-1 rounded-md border border-[var(--dg-line)] bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[var(--dg-accent)]"
          placeholder="Or open a custom canvas name, e.g. synthesis-review"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label="Canvas name"
        />
        <button
          type="submit"
          className="rounded-md bg-[var(--dg-accent)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
        >
          Open canvas
        </button>
      </form>

      {recent.length > 0 && (
        <section className="mt-8">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--dg-muted)]">Recent</h2>
          <ul className="mt-2 divide-y divide-[var(--dg-line)] rounded-md border border-[var(--dg-line)] bg-white">
            {recent.map((r) => (
              <li key={r}>
                <Link href={`/c/${r}`} className="block px-3 py-2 text-sm hover:bg-[var(--dg-bg)]">
                  {r}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="mt-8 text-xs text-[var(--dg-muted)]">
        Sync: {synced ? "connected to a sync worker" : "not configured, canvases are saved in this browser only"}.
      </p>
    </main>
  );
}

export default function Home() {
  return (
    <GraphProvider>
      <HomeContent />
    </GraphProvider>
  );
}
