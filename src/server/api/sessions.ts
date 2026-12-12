import { z } from "zod";
import type { Session } from "@/types";
import type { Database } from "@/lib/db";
import {
  SessionRepository,
  CurrentSessionExistsError,
} from "@/server/repositories/implementations/SessionRepository";

const CreateSessionSchema = z.object({
  goal: z.string().optional(),
});

const UpdateSessionSchema = z.object({
  status: z.enum(["active", "paused", "completed", "abandoned"]).optional(),
  goal: z.string().optional(),
});


export { CurrentSessionExistsError };

export class SessionController {
  constructor(private sessionRepo: SessionRepository) {}

  static fromDb(db: Database): SessionController {
    return new SessionController(new SessionRepository(db));
  }

  async createSession(
    collectionId: string,
    curatorId: string,
    data: unknown,
  ): Promise<Session> {
    const parsed = CreateSessionSchema.parse(data);
    return this.sessionRepo.create({
      collectionId,
      curatorId,
      goal: parsed.goal,
    });
  }

  async getSessionOrNull(sessionId: string): Promise<Session | null> {
    return this.sessionRepo.findById(sessionId);
  }

  async getSessionIncludingDeletedOrNull(sessionId: string): Promise<Session | null> {
    return this.sessionRepo.findByIdIncludingDeleted(sessionId);
  }

  async listByCollectionAndCurator(collectionId: string, curatorId: string): Promise<Session[]> {
    return this.sessionRepo.findByCollectionAndCurator(collectionId, curatorId);
  }

  async getByCollectionAndNumber(collectionId: string, number: number): Promise<Session | null> {
    return this.sessionRepo.findByCollectionAndNumber(collectionId, number);
  }

  async updateSession(sessionId: string, data: unknown): Promise<Session> {
    const parsed = UpdateSessionSchema.parse(data);
    return this.sessionRepo.update(sessionId, parsed);
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.sessionRepo.softDelete(sessionId);
  }

  async restoreSession(sessionId: string): Promise<Session> {
    const target = await this.sessionRepo.findByIdIncludingDeleted(sessionId);
    if (target) {
      const inProgress = await this.sessionRepo.findInProgress(
        target.collectionId,
        target.curatorId,
      );
      if (inProgress && inProgress.id !== sessionId) {
        throw new CurrentSessionExistsError();
      }
    }
    return this.sessionRepo.restore(sessionId);
  }
}
