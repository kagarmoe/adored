"use client";

import { createContext, useContext, useMemo, useRef, useState } from "react";
import {
  enqueue,
  newClientKey,
  removeQueued,
  type PendingEntry,
  type QueueKey,
} from "./decisionQueue";
import { isInFlight, triggerFlush } from "./decisionFlusher";
import { directSubmit } from "./directSubmit";


type Undo = { itemId: string; name: string | null; clientKey: string | null };

interface TriageUndoContextValue {
  undo: Undo | null;
  error: string;
  setAside: (itemId: string, name: string | null) => Promise<void>;
  bringBack: () => Promise<void>;
}

const TriageUndoContext = createContext<TriageUndoContextValue | null>(null);

export function useTriageUndo(): TriageUndoContextValue {
  const ctx = useContext(TriageUndoContext);
  if (!ctx) throw new Error("useTriageUndo must be used within a TriageUndoProvider");
  return ctx;
}

export function useOptionalTriageUndo(): TriageUndoContextValue | null {
  return useContext(TriageUndoContext);
}

export function TriageUndoProvider({
  curatorId,
  sessionId,
  collectionId,
  children,
}: {
  curatorId: string;
  sessionId: string;
  collectionId: string;
  children: React.ReactNode;
}) {
  const key = useMemo<QueueKey>(
    () => ({ curatorId, sessionId, collectionId }),
    [curatorId, sessionId, collectionId],
  );
  const [undo, setUndo] = useState<Undo | null>(null);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  function dispositionEntry(
    itemId: string,
    disposition: "set_aside" | "deferred" | "clear",
  ): PendingEntry {
    return {
      kind: "disposition",
      clientKey: newClientKey(),
      itemId,
      disposition,
      enqueuedAt: new Date().toISOString(),
    };
  }

  async function setAside(itemId: string, name: string | null) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError("");
    try {
      const entry = dispositionEntry(itemId, "set_aside");
      const persisted = await enqueue(key, entry, () => triggerFlush(key));
      if (persisted === "needs_fallback") {
        if (!(await directSubmit({ sessionId, collectionId }, entry))) throw new Error("set aside failed");
        setUndo({ itemId, name, clientKey: null });
        return;
      }
      void triggerFlush(key);
      setUndo({ itemId, name, clientKey: entry.clientKey });
    } catch {
      setError("That didn't go through — give it another try in a moment.");
    } finally {
      inFlight.current = false;
    }
  }

  async function bringBack() {
    if (!undo || inFlight.current) return;
    inFlight.current = true;
    setError("");
    try {
      const { itemId, clientKey } = undo;
      if (clientKey !== null && !isInFlight(key, clientKey) && removeQueued(key, clientKey)) {
        setUndo(null);
        return;
      }
      const clear = dispositionEntry(itemId, "clear");
      const persisted = await enqueue(key, clear, () => triggerFlush(key));
      if (persisted === "needs_fallback") {
        if (!(await directSubmit({ sessionId, collectionId }, clear))) throw new Error("bring back failed");
      } else {
        void triggerFlush(key);
      }
      setUndo(null);
    } catch {
      setError("That didn't go through — give it another try in a moment.");
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <TriageUndoContext.Provider value={{ undo, error, setAside, bringBack }}>
      {children}
    </TriageUndoContext.Provider>
  );
}
