"use client";

/** Small pieces shared by the Explore and Node panes. */

export function TypePill({ label, color, small }: { label: string; color: string; small?: boolean }) {
  return (
    <span
      className={`inline-block shrink-0 rounded font-semibold uppercase tracking-wide text-white ${small ? "px-1 py-px text-[10px]" : "px-1.5 py-0.5 text-[11px]"}`}
      style={{ background: color }}
    >
      {label}
    </span>
  );
}

/** "● on canvas ×2": click to jump to the card (repeat to step through copies). */
export function PlacedBadge({ count, onJump }: { count: number; onJump: () => void }) {
  if (!count) return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onJump();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      className="shrink-0 whitespace-nowrap rounded px-1 text-[11px] font-medium text-[var(--dg-accent)] hover:bg-[var(--dg-accent-wash)] hover:underline"
      title={count > 1 ? `On the canvas ${count} times: click to jump, again for the next copy` : "On the canvas: click to jump to it"}
    >
      ● on canvas{count > 1 ? ` ×${count}` : ""}
    </button>
  );
}
