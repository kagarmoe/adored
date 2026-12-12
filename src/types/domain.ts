export interface User {
  id: string;
  email: string;
  name: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export type CollectionStatus = "active" | "archived" | "deleted";

export interface Collection {
  id: string;
  ownerId: string;
  name: string;
  slug: string | null;
  description: string | null;
  status: CollectionStatus;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export type MembershipRole = "owner" | "curator";

export interface CollectionMembership {
  id: string;
  collectionId: string;
  userId: string;
  name?: string;
  email?: string;
  role: MembershipRole;
  createdAt: Date;
  updatedAt: Date;
}

export type InvitationStatus = "pending" | "accepted" | "revoked";

export interface Invitation {
  id: string;
  collectionId: string;
  email: string;
  token: string;
  status: InvitationStatus;
  createdAt: Date;
  updatedAt: Date;
  acceptedAt: Date | null;
}

export interface Item {
  id: string;
  collectionId: string;
  name: string | null;
  brand: string | null;
  style: string | null;
  color: string | null;
  material: string | null;
  category: string | null;
  number: number | null;
  height: string | null;
  width: string | null;
  depth: string | null;
  weight: string | null;
  unit: string;
  status: string | null;
  notes: string | null;
  story: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface Photo {
  id: string;
  itemId: string | null;
  collectionId: string;
  blobKey: string;
  filename: string;
  mimeType: string;
  fileSize: number | null;
  uploadedBy: string;
  isHero: boolean;
  /** Clockwise display rotation in degrees: 0 | 90 | 180 | 270 (non-destructive). */
  rotation: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export type SessionStatus = "active" | "paused" | "completed" | "abandoned" | "deleted";

export interface Session {
  id: string;
  collectionId: string;
  curatorId: string;
  number: number;
  status: SessionStatus;
  goal: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export type DecisionType = "triage" | "pairwise_compare" | "usage";
export type TriageResult = "top" | "high" | "medium" | "low";
export type PairwiseResult = "item_a" | "item_b" | "tie" | "skip";
export type UsageResult = "uses" | "not_uses";

export interface DecisionEvent {
  id: string;
  sessionId: string;
  type: DecisionType;
  decision: TriageDecision | PairwiseDecision | UsageDecision;
  createdAt: Date;
}

export interface TriageDecision {
  itemId: string;
  result: TriageResult;
}

export interface PairwiseDecision {
  itemAId: string;
  itemBId: string;
  result: PairwiseResult;
}

export interface UsageDecision {
  itemId: string;
  result: UsageResult;
}

export type AuditAction =
  | "item.purge"
  | "collection.purge"
  | "account.delete"
  | "item.delete"
  | "photo.delete";
export type AuditTargetType = "item" | "collection" | "user" | "photo";

export interface AuditLog {
  id: string;
  actorId: string;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId: string;
  collectionId: string;
  metadata: Record<string, number> | null;
  createdAt: Date;
}

export interface NewAuditLog {
  actorId: string;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId: string;
  collectionId: string;
  metadata?: Record<string, number>;
}

export type RankBucket = "top" | "high" | "medium" | "low";

export interface CollectionPreferenceItem {
  id: string;
  collectionId: string;
  curatorId: string;
  itemId: string;
  score: number;
  confidence: number;
  rankBucket: RankBucket;
  comparisonCount: number;
  orderRank: number | null;
  lastSeen: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type Disposition = "set_aside" | "deferred";

export interface ItemDisposition {
  id: string;
  collectionId: string;
  curatorId: string;
  itemId: string;
  disposition: Disposition;
  createdAt: Date;
  updatedAt: Date;
}

export type SortResultStatus = "draft" | "finalized";

export interface SortResult {
  id: string;
  collectionId: string;
  curatorId: string;
  number: number;
  status: SortResultStatus;
  name: string;
  createdAt: Date;
  updatedAt: Date;
  finalizedAt: Date | null;
}

export interface SortResultItem {
  id: string;
  sortResultId: string;
  itemId: string;
  computedRank: number;
  computedBucket: RankBucket;
  manualRank: number | null;
  manualBucket: RankBucket | null;
  usage: UsageResult | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ShareStatus = "active" | "revoked";

export interface SortResultShare {
  id: string;
  sortResultId: string;
  shareToken: string;
  status: ShareStatus;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
}
