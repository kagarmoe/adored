import type { DecisionEvent } from "@/types";
import type { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import type { DecisionEventRepository } from "@/server/repositories/implementations/DecisionEventRepository";

export async function loadCuratorDecisionEvents(
  sessionRepo: SessionRepository,
  decisionRepo: DecisionEventRepository,
  collectionId: string,
  curatorId: string,
): Promise<DecisionEvent[]> {
  const sessions = await sessionRepo.findByCollectionAndCurator(collectionId, curatorId);
  return decisionRepo.findBySessions(sessions.map((s) => s.id));
}
