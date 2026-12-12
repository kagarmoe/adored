import type { PendingEntry } from "./decisionQueue";

export async function directSubmit(
  route: { sessionId: string; collectionId: string },
  entry: PendingEntry,
): Promise<boolean> {
  try {
    const res =
      entry.kind === "decision"
        ? await fetch(`/api/sessions/${route.sessionId}/decisions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: entry.type, decision: entry.decision, clientKey: entry.clientKey }),
          })
        : entry.disposition === "clear"
          ? await fetch(`/api/collections/${route.collectionId}/dispositions/${entry.itemId}`, { method: "DELETE" })
          : await fetch(`/api/collections/${route.collectionId}/dispositions`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ itemId: entry.itemId, disposition: entry.disposition }),
            });
    return res.ok;
  } catch {
    return false;
  }
}
