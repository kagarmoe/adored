import type { Database } from "@/lib/db";
import { withTransaction } from "@/lib/transactions";
import { lockCuratorMemberships } from "@/server/services/purge-lock";
import { accountTombstone } from "@/server/services/account-tombstone";
import { CollectionPurgeService } from "@/server/services/CollectionPurgeService";
import { CollectionRepository } from "@/server/repositories/implementations/CollectionRepository";
import { SortResultShareRepository } from "@/server/repositories/implementations/SortResultShareRepository";
import { SortResultItemRepository } from "@/server/repositories/implementations/SortResultItemRepository";
import { SortResultRepository } from "@/server/repositories/implementations/SortResultRepository";
import { DecisionEventRepository } from "@/server/repositories/implementations/DecisionEventRepository";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";
import { ItemDispositionRepository } from "@/server/repositories/implementations/ItemDispositionRepository";
import { PhotoRepository } from "@/server/repositories/implementations/PhotoRepository";
import { InvitationRepository } from "@/server/repositories/implementations/InvitationRepository";
import { MembershipRepository } from "@/server/repositories/implementations/MembershipRepository";
import { UserRepository } from "@/server/repositories/implementations/UserRepository";
import { AuditLogRepository } from "@/server/repositories/implementations/AuditLogRepository";

/**
 * Permanently erase a user's data and scrub their PII. Irreversible.
 *
 * Phase 1 — Owned collections (incl. SOFT-DELETED): each is purged via
 * `CollectionPurgeService.purge` (canonical child-first cascade + audit row +
 * blob del). Resolution uses `findByOwnerIncludingDeleted` so archived
 * collections are not skipped. ALL owned purges run first; if ANY throws, we
 * throw AFTER the loop — BEFORE the borrowed pass and BEFORE the PII scrub — so
 * the route returns 500 and the op is retryable with PII still intact. We never
 * scrub a user who still owns un-purged data.
 *
 * Phase 2 — Borrowed collections (the user is a curator in someone else's
 * collection). In ONE transaction, delete the user's curator-PRIVATE slice
 * child-first: sort_result_shares → sort_result_items → sort_results →
 * decision_events → sessions → preferences → memberships. The owner's own rows
 * are untouched. It first takes the curator's writer lock in each of those
 * collections (lockCuratorMemberships), so an in-flight pin, share or decision
 * finishes first.
 *
 * Phase 3 — Scrub SHARED content the user contributed into OTHER owners'
 * collections (must SURVIVE, only de-identified): photos' uploaded_by and any
 * invitation email matching the user → the tombstone. (Owned-collection photos
 * and invitations are already purged in phase 1, so these targets are
 * borrowed-only.)
 *
 * Phase 4 — User row + auth: `purgeAndScrub` (transactional) scrubs PII and
 * deletes better-auth account / session / verification rows.
 */
export class AccountDeletionService {
  constructor(private db: Database) {}

  async deleteCurrentUser(userId: string): Promise<void> {
    const ownedCollections = await new CollectionRepository(
      this.db,
    ).findByOwnerIncludingDeleted(userId);

    const purgeService = new CollectionPurgeService(this.db);
    const failures: Array<{ collectionId: string; error: unknown }> = [];

    for (const collection of ownedCollections) {
      try {
        await purgeService.purge(collection, userId);
      } catch (error) {
        failures.push({ collectionId: collection.id, error });
        console.error(
          `AccountDeletionService: purge failed for owned collection ${collection.id} (userId=${userId})`,
          error,
        );
      }
    }

    if (failures.length > 0) {
      throw new Error(
        `Account deletion aborted: ${failures.length} owned collection(s) failed to purge ` +
          `(${failures.map((f) => f.collectionId).join(", ")}); PII left intact for retry.`,
      );
    }

    await withTransaction(this.db, async (tx) => {
      await lockCuratorMemberships(tx, userId);
      await new SortResultShareRepository(tx).deleteByCurator(userId);
      await new SortResultItemRepository(tx).deleteByCurator(userId);
      await new SortResultRepository(tx).deleteByCurator(userId);
      await new DecisionEventRepository(tx).deleteByCurator(userId);
      await new SessionRepository(tx).deleteByCurator(userId);
      await new CollectionPreferenceItemRepository(tx).deleteByCurator(userId);
      await new ItemDispositionRepository(tx).deleteByCurator(userId);
      await new MembershipRepository(tx).deleteByUser(userId);
    });

    const tombstone = accountTombstone(userId);
    const oldUser = await new UserRepository(this.db).findById(userId);
    const oldEmail = oldUser?.email ?? null;

    await new PhotoRepository(this.db).scrubUploader(userId, tombstone);
    if (oldEmail) {
      await new InvitationRepository(this.db).scrubEmail(oldEmail, tombstone);
    }

    await new UserRepository(this.db).purgeAndScrub(userId);

    await new AuditLogRepository(this.db).record({
      actorId: userId,
      action: "account.delete",
      targetType: "user",
      targetId: userId,
      collectionId: "__account__",
      metadata: { ownedCollections: ownedCollections.length },
    });
  }
}
