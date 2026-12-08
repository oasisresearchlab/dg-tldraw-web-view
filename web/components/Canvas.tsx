"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Tldraw,
  defaultBindingUtils,
  defaultShapeUtils,
  type Editor as TldrawEditor,
  type TLComponents,
  type TLUiAssetUrlOverrides,
  type TLStoreWithStatus,
} from "tldraw";
import { useSync } from "@tldraw/sync";
import "tldraw/tldraw.css";
import { DiscourseNodeShapeUtil } from "./DiscourseNodeShapeUtil";
import {
  DgArrowShapeUtil,
  DgFrameShapeUtil,
  DiscourseShapeWrapper,
  FocusEdgeOverlay,
  SelectionFocusSync,
} from "./CustomTldrawUtils";
import { LayoutControls } from "./LayoutControls";
import { SidePanel } from "./SidePanel";
import { GraphProvider } from "./GraphProvider";
import { CanvasUiProvider } from "./CanvasUiContext";
import { makeAssetStore } from "@/lib/assets";
import { rememberRoom } from "@/lib/rooms";

const customShapeUtils = [DiscourseNodeShapeUtil, DgFrameShapeUtil, DgArrowShapeUtil];
const customShapeTypes = new Set<string>(customShapeUtils.map((u) => u.type));

const tldrawComponents: TLComponents = {
  ShapeWrapper: DiscourseShapeWrapper,
  InFrontOfTheCanvas: FocusEdgeOverlay,
};

const SYNC_URL = process.env.NEXT_PUBLIC_SYNC_URL?.replace(/\/+$/, "") || null;
const TLDRAW_LICENSE_KEY = process.env.NEXT_PUBLIC_TLDRAW_LICENSE_KEY || undefined;

function canUseIndexedDB(): boolean {
  try {
    if (typeof window === "undefined") return false;
    // Accessing window.indexedDB throws SecurityError in opaque/sandboxed iframes
    return Boolean(window.indexedDB);
  } catch {
    return false;
  }
}

export default function Canvas({
  roomId,
  assetUrls,
  disablePersistence = false,
}: {
  roomId: string;
  assetUrls?: TLUiAssetUrlOverrides;
  disablePersistence?: boolean;
}) {
  useEffect(() => rememberRoom(roomId), [roomId]);
  const [editor, setEditor] = useState<TldrawEditor | null>(null);
  return (
    <GraphProvider>
      <CanvasUiProvider>
        <div className="fixed inset-0 flex">
          <div className="relative min-w-0 flex-1">
            <LayoutControls editor={editor} roomId={roomId} />
            <SelectionFocusSync editor={editor} />
            {SYNC_URL ? (
              <SyncedCanvas roomId={roomId} syncUrl={SYNC_URL} onMount={setEditor} assetUrls={assetUrls} />
            ) : (
              <LocalCanvas
                roomId={roomId}
                onMount={setEditor}
                assetUrls={assetUrls}
                disablePersistence={disablePersistence}
              />
            )}
          </div>
          <SidePanel editor={editor} />
        </div>
      </CanvasUiProvider>
    </GraphProvider>
  );
}

type MountProps = { onMount: (editor: TldrawEditor) => void; assetUrls?: TLUiAssetUrlOverrides };

/** Real-time room on the Cloudflare sync worker. */
function SyncedCanvas({ roomId, syncUrl, onMount, assetUrls }: { roomId: string; syncUrl: string } & MountProps) {
  const assets = useMemo(() => makeAssetStore(syncUrl), [syncUrl]);
  // Deduplicate configured built-in utils (frame, arrow) before passing to useSync.
  const shapeUtils = useMemo(
    () => [...defaultShapeUtils.filter((u) => !customShapeTypes.has(u.type)), ...customShapeUtils],
    [],
  );
  const bindingUtils = useMemo(() => [...defaultBindingUtils], []);
  const store = useSync({
    uri: `${syncUrl}/api/connect/${roomId}`,
    assets,
    shapeUtils,
    bindingUtils,
  });
  return <Editor store={store} onMount={onMount} assetUrls={assetUrls} />;
}

/** Fallback when no sync worker is configured: IndexedDB persistence when allowed, else clean in-memory canvas. */
function LocalCanvas({
  roomId,
  onMount,
  assetUrls,
  disablePersistence,
}: { roomId: string; disablePersistence?: boolean } & MountProps) {
  const persistenceKey = !disablePersistence && canUseIndexedDB() ? `dg-canvas-${roomId}` : undefined;
  return <Editor persistenceKey={persistenceKey} onMount={onMount} assetUrls={assetUrls} />;
}

function Editor({
  onMount,
  assetUrls,
  ...props
}: { store?: TLStoreWithStatus; persistenceKey?: string } & MountProps) {
  return (
    <Tldraw
      {...props}
      assetUrls={assetUrls}
      licenseKey={TLDRAW_LICENSE_KEY}
      shapeUtils={customShapeUtils}
      components={tldrawComponents}
      options={{ maxPages: 1 }}
      onMount={(editor) => {
        editor.user.updateUserPreferences({ colorScheme: "light" });
        onMount(editor);
      }}
    />
  );
}
