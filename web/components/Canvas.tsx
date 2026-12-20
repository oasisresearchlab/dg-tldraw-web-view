"use client";

import { useEffect, useMemo, useState } from "react";
import { Tldraw, useValue, defaultBindingUtils, defaultShapeUtils, type Editor as TldrawEditor, type TLStoreWithStatus } from "tldraw";
import { useSync } from "@tldraw/sync";
import "tldraw/tldraw.css";
import { DiscourseNodeShapeUtil } from "./DiscourseNodeShapeUtil";
import { SidePanel } from "./SidePanel";
import { GraphProvider } from "./GraphProvider";
import { CanvasUiProvider } from "./CanvasUiContext";
import { makeAssetStore } from "@/lib/assets";
import { rememberRoom } from "@/lib/rooms";

const customShapeUtils = [DiscourseNodeShapeUtil];

const SYNC_URL = process.env.NEXT_PUBLIC_SYNC_URL?.replace(/\/+$/, "") || null;
/**
 * tldraw requires a license key on any host other than localhost; without one it hides the editor
 * after a few seconds. The free "with watermark" key from tldraw.dev is enough. Undefined keeps
 * local development working.
 */
const TLDRAW_LICENSE_KEY = process.env.NEXT_PUBLIC_TLDRAW_LICENSE_KEY || undefined;

export default function Canvas({ roomId }: { roomId: string }) {
  useEffect(() => rememberRoom(roomId), [roomId]);
  const [editor, setEditor] = useState<TldrawEditor | null>(null);
  return (
    <GraphProvider>
      <CanvasUiProvider>
        <div className="fixed inset-0 flex">
          <div className="relative min-w-0 flex-1">
            {SYNC_URL ? (
              <SyncedCanvas roomId={roomId} syncUrl={SYNC_URL} onMount={setEditor} />
            ) : (
              <LocalCanvas roomId={roomId} onMount={setEditor} />
            )}
          </div>
          <SidePanel editor={editor} />
        </div>
      </CanvasUiProvider>
    </GraphProvider>
  );
}

type MountProps = { onMount: (editor: TldrawEditor) => void };

/** Real-time room on the Cloudflare sync worker. */
function SyncedCanvas({ roomId, syncUrl, onMount }: { roomId: string; syncUrl: string } & MountProps) {
  const assets = useMemo(() => makeAssetStore(syncUrl), [syncUrl]);
  const shapeUtils = useMemo(() => [...defaultShapeUtils, ...customShapeUtils], []);
  const bindingUtils = useMemo(() => [...defaultBindingUtils], []);
  const store = useSync({
    uri: `${syncUrl}/api/connect/${roomId}`,
    assets,
    shapeUtils,
    bindingUtils,
  });
  return <Editor store={store} onMount={onMount} />;
}

/** Fallback when no sync worker is configured: IndexedDB persistence, this browser only. */
function LocalCanvas({ roomId, onMount }: { roomId: string } & MountProps) {
  return <Editor persistenceKey={`dg-canvas-${roomId}`} onMount={onMount} />;
}

type Theme = "light" | "dark";

/**
 * Sites allowed to set the board's theme by message: the LIVES site, its Vercel previews, and a local
 * dev server. The message only switches light or dark, and anything else is ignored.
 */
const THEME_ORIGIN = /^https:\/\/living-evidence-synthesis(?:-[a-z0-9-]+)?\.vercel\.app$|^http:\/\/localhost(?::\d+)?$/;

/** Dark unless the page is opened with `?theme=light`. */
function initialTheme(): Theme {
  if (typeof window === "undefined") return "dark";
  return new URLSearchParams(window.location.search).get("theme") === "light" ? "light" : "dark";
}

/**
 * The board opens dark. A site that embeds it can set the theme with `?theme=light|dark` on load and a
 * `{ type: "lives:theme", theme }` message whenever its reader switches, so the board follows that
 * site's own light/dark toggle. Opened on its own, tldraw's menu (Preferences, Color theme) switches
 * it. Either way the panel and card colours follow tldraw's scheme through `data-theme` on <html>,
 * which switches the variables in globals.css.
 */
function useBoardTheme(editor: TldrawEditor | null) {
  useEffect(() => {
    if (!editor) return;
    const onMessage = (e: MessageEvent) => {
      if (!THEME_ORIGIN.test(e.origin)) return;
      const d = e.data as { type?: unknown; theme?: unknown } | null;
      if (d && d.type === "lives:theme" && (d.theme === "dark" || d.theme === "light")) {
        editor.user.updateUserPreferences({ colorScheme: d.theme });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [editor]);
  const isDark = useValue("board is dark", () => (editor ? editor.user.getIsDarkMode() : initialTheme() === "dark"), [editor]);
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
  }, [isDark]);
}

function Editor({ onMount, ...props }: { store?: TLStoreWithStatus; persistenceKey?: string } & MountProps) {
  const [editor, setEditor] = useState<TldrawEditor | null>(null);
  useBoardTheme(editor);
  return (
    <Tldraw
      {...props}
      licenseKey={TLDRAW_LICENSE_KEY}
      shapeUtils={customShapeUtils}
      options={{ maxPages: 1 }}
      onMount={(editor) => {
        editor.user.updateUserPreferences({ colorScheme: initialTheme() });
        setEditor(editor);
        onMount(editor);
      }}
    />
  );
}
