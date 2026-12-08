"use client";

import { useEffect, useState, type ComponentType } from "react";

type CanvasComponent = ComponentType<{ roomId: string }>;

export default function CanvasPage({ roomId }: { roomId: string }) {
  const [LoadedCanvas, setLoadedCanvas] = useState<CanvasComponent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    import("./Canvas")
      .then((mod) => {
        if (!cancelled) setLoadedCanvas(() => mod.default);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loadError) {
    return (
      <div className="p-6 text-sm text-red-700">
        Failed to load canvas bundle: <code className="rounded bg-red-50 px-1.5 py-0.5">{loadError}</code>
      </div>
    );
  }
  if (!LoadedCanvas) {
    return <div className="p-6 text-sm text-[var(--dg-muted)]">Loading canvas…</div>;
  }
  return <LoadedCanvas roomId={roomId} />;
}
