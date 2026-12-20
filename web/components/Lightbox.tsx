"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { stopEventPropagation } from "tldraw";

export interface LightboxImage {
  url: string;
  label: string;
  caption?: string | null;
}

/** Full-size view of an image (grounding snapshot, page crop), outside the canvas transform so it is readable at any zoom. */
export function Lightbox({ image, onClose }: { image: LightboxImage; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div
      onClick={onClose}
      onPointerDown={stopEventPropagation}
      onWheel={(e) => e.stopPropagation()}
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}
    >
      <figure
        onClick={(e) => e.stopPropagation()}
        style={{ margin: 0, maxWidth: "min(1200px, 100%)", maxHeight: "100%", overflow: "auto", background: "var(--dg-card)", borderRadius: 10, padding: 12, boxShadow: "0 10px 30px rgba(0,0,0,0.3)" }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- remote image from the source site */}
        <img src={image.url} alt={image.caption ?? image.label} style={{ display: "block", maxWidth: "100%", height: "auto" }} />
        <figcaption style={{ marginTop: 8, fontSize: 13, color: "var(--dg-muted)", display: "flex", gap: 12, alignItems: "baseline" }}>
          <span style={{ flex: 1 }}>{image.caption ?? image.label}</span>
          <button type="button" onClick={onClose} style={{ border: "1px solid var(--dg-line)", background: "var(--dg-card)", borderRadius: 6, padding: "2px 8px", cursor: "pointer" }}>
            Close
          </button>
        </figcaption>
      </figure>
    </div>,
    document.body,
  );
}
