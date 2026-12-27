# API reference (agent-first)

Structured reference for an AI agent (or developer) calling the **Adored** HTTP API. Not OpenAPI — markdown optimized for reading, not codegen. Every route lives under `/api`, speaks JSON in and JSON out (except binary image streams and the better-auth handler), and is a Next.js App Router route handler.

**How to read this:** [Authentication](#authentication), [Authorization model](#authorization-model), [Status-code semantics](#status-code-semantics), and [Error bodies](#error-bodies-the-errorresponse-contract) apply to every route — read them first. Then use the [Route index](#route-index) and the per-family detail. Returned-entity field shapes (`Collection`, `Item`, `Photo`, `SortResult`, `SortResultItem`, `Membership`, `Invitation`, `Session`, `DecisionEvent`) live in `src/types` and the Drizzle schema (`src/lib/db/schema.ts`) — this doc names the entity rather than duplicating fields that would drift.

> **Accuracy note:** this documents what the code does **today**. The cross-tenant **IDOR holes** are **closed** (pv9 PR1): every collection-scoped route is scoped to its collection via `requireApiCollectionAccess` (member-or-owner; `404` absent / `403` forbidden). Error handling is consistent (pv9 PR2: validation→`400`, state→`409`). The **role model core** is in (pv9 PR3): `membership.role` reconciled + CHECK-constrained, invitation-accept creates a curator membership, and the client-flag/`role` mass-assignment surface is closed. Every collection-scoped route is now wired through the **capability map** (`requireApiCapability`, pv9 PR4) — owner/curator from one chokepoint; member/invitation management is owner-only. Remaining pv9 work is correctness only (account-deletion `purses-hybm`, the route-enumeration backstop `purses-o03`); see [Known authz gaps](#known-authz-gaps).

## Authentication

- **Mechanism:** **better-auth** with a **database session** (not JWT). The session token lives in a cookie; the session row lives in the `session` table. Authenticate via the better-auth handler (`/api/auth/[...all]`, mounted at `/api/auth`) and send the session cookie on subsequent requests. The only supported product login is **Google** social sign-in.
- **Two server-side checks appear in the code, both meaning "must be signed in":**
  - `requireAuth()` (`src/lib/auth.ts`) — throws `"Unauthorized"`; the handler maps it to **`401`**.
  - `getSession()` + an inline `if (!session?.user) → 401` — same effect, used by the newer routes that then call a DAL guard.
- **`src/lib/auth.ts` is a read façade over better-auth** — `getSession`/`requireAuth` return the byte-identical `{ user: { id, email, name } }` shape the ~249 call sites and the DAL chokepoint already depend on, so the migration left them untouched. Each call is a fresh per-request DB read (no session cookie-cache), so a display-name edit is reflected on the very next request.
- **Sign-in / Sign-out:** go through the better-auth handler's Google social + callback flow. There is **no** standalone `/api/auth/signup` route and no supported email/password or magic-link login surface. Successful `POST /api/auth/sign-out` responses set `Clear-Site-Data: "cache"` to clear private cached photos on the device.
- **public** routes need no session: the better-auth handler, `GET /invitations/accept` (token preview), and `shared-results/[token]`. `GET /api/invitations/accept` and the `/invitations/[token]` accept page are also excluded from the `src/proxy.ts` matcher — same rationale as `shared-results`: the 256-bit invitation token is the read capability, so an invite link must render for a signed-out recipient. (**`POST /invitations/accept` now requires a session** — it binds the invite to the caller's account; see its detail.)

## Authorization model

Authentication is *who you are*; authorization is *what you may touch*. The model is **two roles** — **owner** (`collection.ownerId`) and **curator** (any member) — and one chokepoint in `src/server/dal/` (do not hand-roll):

- **Effective role** (`capabilities.ts` `resolveEffectiveRole`): **owner** iff `collection.ownerId === userId`; **curator** iff a membership row exists; else **none**. `membership.role` is a **display label only**, never read for an authz decision. The legacy `can*` permission flags are **inert** (kept for the out-of-scope UI; never enforced).
- **`requireApiCapability(db, collectionId, userId, op)`** — the gate. `op` is an `Operation` mapped to a minimum role by the compile-exhaustive **`CAPABILITIES`** table: curator ops (`collection:read`, `members:read`, `items:read`, `items:write`, `photos:write`, `sessions:write`, `preferences:write`) and owner ops (`collection:manage`/`:purge`/`:audit`, `members:manage`, `invitations:read`/`:manage`, `items:purge`). Returns the collection, or a `NextResponse`: **`404`** absent, **`403`** if the effective role doesn't satisfy `op`.
- **Resource wrappers** `requireApiItemCapability(db, itemId, userId, op, {includeDeleted?})` and `requireApiInvitationCapability(db, invitationId, userId, op)` resolve the resource → its `collectionId` → delegate, returning the resolved entity. Item resolution is `findById` by default (soft-deleted → `404`); lifecycle ops (`restore`/`purge`/`remove-from-sorts`) pass `includeDeleted:true`.
- **`requireApiCollectionAccess`** / **`requireApiCollectionOwner`** are thin wrappers over `requireApiCapability` (`collection:read` / `collection:manage`) — behavior-identical (member-or-owner / owner-only).
- **`requireApiResultAccess(db, resultId, userId)`** — for `sort-results`: collection gate on `result.collectionId` **plus** `result.curatorId === userId` (curator-private). **Sessions** use an inline `authorizeSession` of the same shape.
- **Child routes** (`members/[mid]`, `items/[rid]`, `shares/[sid]`, item-photo routes) also enforce **belongs-to-parent**: resolve the child and return **`404`** if `child.parentId !== pathId`. Prevents IDOR-via-path-id. On the collection-scoped item/photo routes this resolution happens **after** the capability gate (`purses-ct0`) — the parent `collectionId` is in the URL, so a caller who fails authz never learns whether the child exists.

Path params at the API layer are **always ULIDs**, never slugs (slugs are client-side nav). Handlers narrow a guard result with `instanceof NextResponse` and otherwise proceed with the resolved entity.

**Params are async (Next 15 convention, adopted on Next 14 — `purses-9oxh.3`):** every dynamic handler types its context as `{ params }: { params: Promise<{ … }> }` and destructures via `const { id } = await params;` as its first statement. New routes MUST follow this form, and tests invoke handlers with `params: Promise.resolve({ … })` — a bare object in a test cannot catch a mis-migrated handler (ARCHITECTURE decision 34).

## Status-code semantics

| Code | Meaning |
|---|---|
| `200` | OK (read / update / idempotent action) |
| `201` | Created |
| `304` | Not Modified (binary image routes, conditional `If-None-Match`) |
| `400` | Bad input — malformed JSON, failed validation, missing field, wrong file type |
| `401` | **Unauthenticated** — no valid session |
| `403` | **Authenticated but not allowed** — not member/owner/manager, or not the owning curator |
| `404` | Absent **or** hidden for tenant isolation (a collection/result you may not see resolves to `404` before membership is checked) |
| `409` | Conflict (state/uniqueness — pool group/reassign, finalized-result guards, an **in-progress** sort already holding a curator's session slot) |
| `413` | Payload too large (photo upload over the size limit) |
| `500` | Unhandled server error — body is **generic copy + an `errorId`**, never the underlying error (see [Error bodies](#error-bodies-the-errorresponse-contract)) |

**403-vs-404:** a resource that exists but is off-limits is `403`. A `404` can mean "not visible to you," not only "no such id."

**Ordering — authz before existence.** `404` precedes the membership check **only for the collection itself** (`requireApiCapability`: absent → `404`, exists-but-no-role → `403`), which is a deliberate, long-standing convention. For everything *below* the collection (items, photos), the gate runs **first**: a non-curator gets `403` whether or not the child exists (`purses-ct0`). So a stranger can still probe whether a *collection* id exists — but never what is inside one.

## Error bodies: the `errorResponse` contract

`errorResponse(error)` (`src/server/api/http-errors.ts`) is the **single error-mapping path** for the whole `/api` surface: every `catch` under `src/app/api` either returns `errorResponse(error)` or returns a **curated string-literal** body of its own. Nothing in a response body is ever derived from a caught error. This is **lint-enforced**, not a convention — an ESLint `no-restricted-syntax` rule (`eslint.config.mjs`, part of `npm run lint`) bans (a) any read of `.message` under `src/app/api/**/*.ts` and (b) any `error:` body value inside a `catch` that isn't a literal, with a narrower shape-rule extended to `src/lib/**` and `src/server/**` (the helpers that build a route's response, e.g. `photo-serving.ts`, `collection-access.ts`).

**Curated/typed errors — the sanctioned channel for user-facing copy + a specific status.** Their `message` is copy authored on the error class, never driver text, so `errorResponse` is the only place allowed to echo one:

| Thrown error | Status | Body |
|---|---|---|
| `SyntaxError` (malformed JSON) | `400` | `{ error: "Invalid JSON" }` |
| `ZodError` | `400` | `{ error: "Invalid input", details: <flatten()> }` |
| `DeleteResultStateError`, `SupersedeStateError`, `FinalizeStateError`, `CurrentSessionExistsError`, `PreferenceExistsError`, `ItemInResultError`, `NothingToSaveError`, `SaveKeyConflictError` | `409` | `{ error: <error.message> }` |
| `PoolGroupError` | `409` if `code === "conflict"`, else `400` | `{ error: <error.message> }` |
| `HttpError`, `InvitationAcceptError` | `error.status` | `{ error: <error.message> }` |
| `PinTargetError` | `404` | `{ error: <error.message> }` |
| `UnauthorizedError` (or `Error("Unauthorized")`) | `401` | `{ error: "Unauthorized" }` |
| **anything unmapped** | `500` | `{ error: "Something went wrong. Please try again.", errorId }` |

**The `500` body carries no error detail — only an `errorId`** (`crypto.randomUUID()`). The *full* structured error goes to the server log instead, keyed by that same `errorId`:

```
console.error("[api_error]", JSON.stringify({ errorId, error: detail }))
```

`detail` carries `name`/`message`/`stack` (read explicitly — they're non-enumerable), the recursively-unwrapped `error.cause` chain (drizzle/postgres wrap the real driver error underneath), and the postgres-js driver fields (`code`, `detail`, `hint`, `where`, `schema_name`, `table_name`, `column_name`, `constraint_name`, `routine`, …). `query`/`parameters` are **deliberately omitted** — they carry user values (PII). So a developer holding a caller's `errorId` greps one Vercel log line for the whole error; the caller gets nothing but a correlation id. (Before this, the unmapped-`500` fallback echoed `error.message` — leaking Postgres relation/constraint names, sometimes column values, to callers *including unauthenticated ones* on `GET /api/shared-results/[token]`.)

**Full detail is inlined in the response body ONLY when `NODE_ENV !== "production"`** — i.e. local dev. It is **OFF on Vercel preview deploys**, because Vercel sets `NODE_ENV=production` for previews, and preview URLs are internet-reachable and get shared. **This gate is `NODE_ENV`, never `VERCEL_ENV`** — that is a deliberate, tested security property, not an oversight; switching it to `VERCEL_ENV` would leak driver text on every preview.

**A few routes keep their own curated `500`/`404` literal** instead of calling `errorResponse` (so they carry **no `errorId`**): `POST …/decisions` (`"Failed to record decision"`) and `…/decisions/batch` (`"Failed to record decisions"` — the failure is already observed and logged once at the `withTransaction` seam), the photo byte-serving routes (`"Photo fetch failed"` / `"Rotate failed"`), and public `GET /api/shared-results/[token]`, which collapses **every** error to a generic `404` (`"That shared result isn't available."`) and logs server-side — an anonymous caller learns nothing.

Route-level analytics capture has been removed from the API surface; this does not change request/response semantics. DB errors and slow operations remain observable through structured server log lines (`[db_error]` / `[db_slow]`).

**Validation & state errors are consistent (pv9 PR2):** every body-parsing route maps a failed Zod `.parse` (and malformed JSON) to **`400`** — not `500` — via `errorResponse`. Authz guards still return their `401`/`403`/`404` **before** the parse.

## Cross-cutting invariants

- **ULID for data, slug for nav** — every `[id]`/`[itemId]`/`[rid]`/`[sid]`/`[mid]` in an API path is a ULID.
- **Curator-scoped** — `sessions` and `sort-results` (and children) are private to the creating curator, enforced on top of collection membership.
- **`ownerId`/`curatorId` come from the session, never the body** — create routes force them from the authenticated user.
- **Belongs-to-parent on child routes** — see Authorization model.
- **Soft-delete vs purge** — `archive`/`restore` are reversible; `purge` is the permanent path. `POST /api/items/[id]/purge` is now real: an **owner-only** permanent hard-delete cascade (preferences + photos + blobs, then the item) in one transaction, **`409`** if the item is in any sort result (see detail). **`POST /api/collections/[id]/purge` is now real too** — an owner-only whole-collection cascade purge with a type-the-collection-name confirm (see detail). `DELETE /api/sort-results/[id]` is a hard delete restricted to **draft** results, taking the draft's shares and items with it (see detail).

## Route index

**Access** legend (`requireApiCapability(op)` unless noted): **public** · **self** (`requireAuth`, acts only on the caller's own data) · **curator** (any collection member — curator-level `op`; `member` is used interchangeably) · **owner** (`collection.ownerId` — owner-level `op`) · **result-curator** (`requireApiResultAccess`/`authorizeSession` — collection access **+** `curatorId === userId`, for sessions/sort-results).

### auth & user
| Method | Path | Access |
|---|---|---|
| GET·POST | `/api/auth/[...all]` | public |
| GET·PATCH·DELETE | `/api/users/me` | self |

### collections (core)
| Method | Path | Access |
|---|---|---|
| GET·POST | `/api/collections` | self |
| GET | `/api/collections/[id]` | member |
| PATCH | `/api/collections/[id]` | manager |
| DELETE | `/api/collections/[id]` | owner |
| POST | `/api/collections/[id]/archive` | manager |
| POST | `/api/collections/[id]/restore` | manager |
| POST | `/api/collections/[id]/purge` | owner |
| GET | `/api/collections/[id]/audit` | owner |

### collection items
| Method | Path | Access |
|---|---|---|
| GET·POST | `/api/collections/[id]/items` | member |
| PATCH | `/api/collections/[id]/items/[itemId]` | curator (`items:write`) |

### item photos
| Method | Path | Access |
|---|---|---|
| POST | `/api/collections/[id]/items/[itemId]/photos` | curator (`photos:write`; JPEG/PNG/GIF/WebP, ≤ 4.5 MB) |
| GET | `…/photos/[photoId]` | curator (`items:read`) |
| DELETE | `…/photos/[photoId]` | curator (`photos:write`) |
| PATCH | `…/photos/[photoId]` | curator (`photos:write`) |
| GET | `…/photos/[photoId]/file` | curator (`items:read`) |
| POST | `…/photos/[photoId]/set-hero` | curator (`photos:write`) |
| GET | `/api/photo-files/[photoId]?collectionId=&itemId=` | curator (`items:read`) |

### pool & photos
| Method | Path | Access |
|---|---|---|
| POST | `/api/collections/[id]/pool/group` | curator (`photos:write`) |
| GET | `/api/collections/[id]/pool/photos` | curator (`items:read`) |
| GET | `/api/collections/[id]/pool/photos/[photoId]/file` | curator (`items:read`) |
| POST | `/api/collections/[id]/pool/upload` | curator (`photos:write`) |
| POST | `/api/collections/[id]/photos/reassign` | curator (`photos:write`) |

### members & invitations
| Method | Path | Access |
|---|---|---|
| GET | `/api/collections/[id]/members` | curator (`members:read`) |
| POST | `/api/collections/[id]/members` | owner (`members:manage`) |
| GET·DELETE | `/api/collections/[id]/members/[mid]` | curator (GET) / owner (DELETE) |
| GET·POST | `/api/collections/[id]/invitations` | owner (`invitations:read`/`:manage`) |
| GET·PATCH·DELETE | `/api/invitations/[id]` | owner (`invitations:manage`) |
| POST | `/api/invitations/[id]/resend` | owner (`invitations:manage`) |
| GET | `/api/invitations/accept` | public (token) |
| POST | `/api/invitations/accept` | self (token + email match) |

### preferences
| Method | Path | Access |
|---|---|---|
| GET | `/api/collections/[id]/preferences/items` | member (scoped to caller) |
| POST | `/api/collections/[id]/preferences/recalculate` | member (scoped to caller) |

### dispositions
| Method | Path | Access |
|---|---|---|
| POST | `/api/collections/[id]/dispositions` | curator (`preferences:write`, scoped to caller) |
| GET | `/api/collections/[id]/dispositions` | member (scoped to caller) |
| DELETE | `/api/collections/[id]/dispositions/[itemId]` | curator (`preferences:write`, scoped to caller) |

### ranking
| Method | Path | Access |
|---|---|---|
| PUT·DELETE | `/api/collections/[id]/ranking/pins/[itemId]` | member (own draft) |
| POST | `/api/collections/[id]/ranking/save` | member (own ranking) |

### items (top-level)
| Method | Path | Access |
|---|---|---|
| POST | `/api/items?collectionId=` | member |
| GET·PATCH·DELETE | `/api/items/[id]` | member |
| POST | `/api/items/[id]/restore` | member |
| POST | `/api/items/[id]/purge` | owner |
| POST | `/api/items/[id]/remove-from-sorts` | owner |

### sessions
| Method | Path | Access |
|---|---|---|
| POST | `/api/sessions` | member |
| GET·PATCH·DELETE | `/api/sessions/[id]` | curator |
| POST | `/api/sessions/[id]/restore` | result-curator |
| POST | `/api/sessions/[id]/decisions` | curator |
| POST | `/api/sessions/[id]/decisions/batch` | curator |

### sort-results
| Method | Path | Access |
|---|---|---|
| POST | `/api/sort-results` | member |
| GET·DELETE | `/api/sort-results/[id]` | curator |
| POST | `/api/sort-results/[id]/finalize` | curator |
| POST | `/api/sort-results/[id]/supersede` | curator |
| GET | `/api/sort-results/[id]/items/[rid]` | curator |

### shares
| Method | Path | Access |
|---|---|---|
| GET·POST | `/api/sort-results/[id]/shares` | curator |
| GET·PATCH·DELETE | `/api/sort-results/[id]/shares/[sid]` | curator |
| GET | `/api/shared-results/[token]` | public (token) |
| GET | `/api/shared-results/[token]/photos/[photoId]?w=` | public (token) |

---

## auth & user

### `GET·POST /api/auth/[...all]`
better-auth catch-all handler (`toNextJsHandler`), mounted at `/api/auth`. Public. Serves the Google auth surface and drives the **database session** every other route depends on. Supported sub-paths include `GET /api/auth/callback/google`, `GET /api/auth/get-session`, and `POST /api/auth/sign-out`. There is no separate `/api/auth/signup` route and no supported email/password or magic-link login surface.

### `GET·PATCH·DELETE /api/users/me`
Authenticated; acts **only on the caller** (`session.user.id`), so no IDOR. `GET` → `User`. `PATCH` is **name-only** (`{ name }` via `UpdateUserSchema` in `src/server/api/users.ts`): trimmed, ≤80 chars; an **empty name clears** the display name (persists `null`, returns `200` — not a `400`); any other key (incl. `email`) is **stripped** — email is intentionally not mutable here (spec §5.1) — so an email-only or empty body is a `200` **no-op**. `400` only on malformed JSON; returns the updated `User`. The display name is a fresh per-request DB read off the better-auth session — no JWT claim to carry or invalidate, so an edit shows on the next request (see ARCHITECTURE decisions log, entry 26). `DELETE` → **real account deletion** via `AccountDeletionService` (pv9 PR6, `purses-hybm`): purges **every** collection the caller owns — active **and** soft-deleted — by reusing `CollectionPurgeService` (cascade + `collection.purge` audit + blob `del`); deletes the caller's curator-private rows (sessions/sort-results/+children/preferences/memberships) in collections owned by others; **scrubs** the caller's account-linking identifiers on retained shared content (`photos.uploaded_by` and accepted `invitations.email` → a per-id tombstone); then `UserRepository.purgeAndScrub` (in one transaction) **hard-deletes** the caller's better-auth `account` rows (provider links), `session` rows (logs out everywhere), and `verification` rows for the old email, and scrubs the `user` row PII (`email`/`name` → per-id tombstone, `image`→null, `email_verified`→false) — all so login is dead and no PII survives. There is **no** `verificationToken` table. **Fail-loud:** if any owned-collection purge throws, the op aborts **before** the PII scrub (PII intact, retryable) and returns **`500`** — never a partial-scrub success. `200 { message }` on success; `401` if no session.

## collections (core)

### `GET /api/collections`
Authenticated. Returns the caller's `Collection[]`. `401`/`500`.

### `POST /api/collections`
Authenticated. **Body** → `createCollection`; also creates the caller's **owner** `Membership` (`role:"owner"`) **in one transaction** (pv9 PR3 — no orphaned-owner window). **Returns** `201 Collection`. `400` invalid JSON. Owner is forced from the session.

### `GET /api/collections/[id]`
`getSession` + `requireApiCollectionAccess` (member-or-owner). Returns the `Collection`. `401`/`403`/`404` (`404` absent before membership is evaluated). (IDOR closed — pv9 PR1, `purses-55c`.)

### `PATCH /api/collections/[id]`
`requireAuth` + `canManageCollection` → `403`. Body → updated `Collection`. `400` invalid JSON.

### `DELETE /api/collections/[id]`
`requireAuth` + `isOwner` → `403`. Returns `{ message, collection }` (soft delete).

### `POST /api/collections/[id]/archive` · `/restore`
`requireAuth` + `canManageCollection` → `403`. Returns the updated `Collection`. Reversible pair.

### `POST /api/collections/[id]/purge`
`requireAuth` → resolve the collection **including soft-deleted** (`CollectionRepository.findByIdIncludingDeleted`; `404` if absent — the canonical path is `DELETE`/soft-delete *then* purge) → **owner-only** inline check (`collection.ownerId !== user.id` → `403`) → **only then** parse `{ confirm }`, which must **echo the exact collection name** (`400` invalid JSON or name-mismatch — "Type the collection name to confirm"). On success, `CollectionPurgeService` permanently **hard-deletes the ENTIRE collection in one transaction** — `sort_result_shares → sort_result_items → sort_results → decision_events → sessions → preferences → photos → items → invitations → memberships → the collection` (deepest-child-first; no FK has `ON DELETE CASCADE`) — **total-erase** (draft AND finalized results, all curators; **no `409` block**), writes one `collection.purge` `audit_log` row in the same tx, then deletes photo **blobs best-effort after commit**. `200 { message: "Collection purged" }`. Authz precedes body parsing (a non-owner gets `403`/`404`, never a `400` that leaks existence/name). (`purgeCollection` realized — `purses-u3p`.)

### `GET /api/collections/[id]/audit`
`requireAuth` + **owner-only** `requireApiCollectionOwner` (`404` absent *before* `403` non-owner — the existence-oracle convention; a member-not-owner gets `403`). Returns the collection's permanent-purge trail as `AuditLog[]`, **newest-first** (`created_at DESC, id DESC`). `?limit=` is clamped server-side (default `100`, hard cap `200`; `NaN`/`≤0`/absent → `100`) — never an unbounded scan. Append-only; rows carry only ids + counts (no PII). `200 []` when empty; `401`/`404`/`403`. (`purses-ite`.)

## collection items

### `GET·POST /api/collections/[id]/items`
`getSession` + `requireApiCollectionAccess` (member-or-owner). `GET` → `Item[]`. `POST` body → `201 Item`. `400` invalid JSON; `401`/`403`/`404`.

### `PATCH /api/collections/[id]/items/[itemId]`
`getSession` + `requireApiCapability("items:write")` (**curator** — any member; the old `canEditMetadata` flag is inert), resolved **before** **belongs-to-parent** (`item.collectionId !== id` → `404`) — authz precedes existence (`purses-ct0`). **Body (strict — `UpdateItemSchema`):** `{ name?: string (trimmed, 1-200), brand?|style?|color?|material?|category?: string|null (≤200), notes?: string|null (≤5000), story?: string|null (≤2000), status?: string, height?|width?|depth?|weight?: number|null (0-100000, finite), unit?: "imperial"|"metric" }`. `null` or a blank string clears a field; an unknown key, a negative/non-finite/string measure, a whitespace-only name or an out-of-set unit is `400` with nothing written. Numbers are stored as Postgres `numeric` and read back as strings. The unit only relabels; stored numbers are never converted. Same schema (`ItemController.updateItem`) backs `PATCH /api/items/[id]`. Returns updated `Item`. `400` invalid input; `401`/`403`/`404`.

## item photos

### `POST /api/collections/[id]/items/[itemId]/photos`
`getSession` + `requireApiCapability("photos:write")` (**curator**; the old `canAddPhotos` flag is inert), resolved **before** belongs-to-parent (`404`) — authz precedes existence (`purses-ct0`). **Body:** `multipart/form-data` with `file` (must be `image/*`). Stores to Vercel Blob (private). Prepares resized variants after the response. **Returns** `201 Photo`. `400` no file / not an image; `413` over `MAX_UPLOAD_BYTES`; `401`/`403`/`404`.

### `DELETE /api/collections/[id]/items/[itemId]/photos/[photoId]`
`getSession` + `requireApiCapability("photos:write")` (**curator**; the old `canDeletePhotos` flag is inert), resolved **before** belongs-to-parent (`404`) — authz precedes existence (`purses-ct0`); also `photo.itemId` must match (`404`). Deletes blob + row, then best-effort sweeps the photo's persisted resized variants (`variants/<collectionId>/<photoId>/`). `200 { success: true }`. `400` on failure; `401`/`403`/`404`.

### `GET /api/photo-files/[photoId]?collectionId=&itemId=`
This is the generated client-facing image URL for assigned item photos. It reads `collectionId` and `itemId` from query params, then uses the same scoped serving path as the nested item-photo routes. Missing scope query params return `400`.

`getSession` + `requireApiCapability("items:read")` (**curator**) → `403`, resolved **before** belongs-to-parent (`404`) — authz precedes existence, so a non-member cannot distinguish "this photo is in that collection" from "it isn't" (the `purses-ct0` existence oracle, closed). Then delegates to `servePhotoFile` (`src/lib/photo-serving.ts`). Optional `?w=` selects a server-resized variant (allowlist `160|320|640|1280`; other/invalid → `400`); omitted → the full-resolution original streamed verbatim. Resized variants are EXIF auto-oriented `image/webp`; originals keep their stored `Content-Type`. Caching: `Cache-Control: private, max-age=300, must-revalidate` + a strong variant `ETag` (`"photoId:w|orig:updatedAtMs"`) compared **app-side** (the client `If-None-Match` is **not** forwarded to Vercel Blob) → `304`. Source over `RESIZE_MAX_SOURCE_BYTES` (25 MB) or excess decoded pixels → `400`; blob missing → `404`; processing failure → generic `500`; `401`. `runtime = "nodejs"` (sharp). `next/image` keeps `unoptimized` (private blobs + cookie auth). Resized variants are **persisted** to Blob (`variants/<collectionId>/<photoId>/w<w>-r<rotation>.webp`) and served on a HIT without re-decoding. Both upload paths prepare every UI width in `after()` (`prepareVariants`); a missing width is resized on demand and saved after the response. The variant store is best-effort (a get failure falls back to on-the-fly resize; a put failure never delays the image).

### `GET /api/collections/[id]/items/[itemId]/photos/[photoId]` · `/file`
Compatibility item-photo byte-serving routes. They use the same authorization, belongs-to-parent checks, resize, cache, and variant-store contract as `/api/photo-files/[photoId]`.

### `PATCH /api/collections/[id]/items/[itemId]/photos/[photoId]`
Rotate a photo (persisted, non-destructive). **Body:** `{ rotation: 0|90|180|270 }` (absolute clockwise degrees). `getSession` + `requireApiCapability("photos:write")` (**curator**; the old `canAddPhotos` flag is inert) resolved **before** belongs-to-parent (`404`) — authz precedes existence (`purses-ct0`). Validates `rotation` ∈ the set (else `400`, incl. bad/missing JSON); `PhotoRepository.update` runs only after authz+validation pass. `200 { rotation, updatedAt }` (the new `updatedAt` cache-busts the image URL). `401`. Applied at serve time by `servePhotoFile` (`.rotate()` EXIF then `.rotate(rotation)`); the blob is never rewritten.

### `POST /api/collections/[id]/items/[itemId]/photos/[photoId]/set-hero`
`getSession` + `requireApiCapability("photos:write")` (**curator**) resolved **before** belongs-to-parent (`404`) — authz precedes existence (`purses-ct0`). Sets the item's hero photo. `200 { success: true }`. `400` on failure; `401`.

## pool & photos

The **pool** is a collection's uploaded-but-unassigned photos. All pool routes are member-or-owner (inline).

### `POST /api/collections/[id]/pool/group`
Group pooled photos into item(s). **Body:** `{ photoIds: string[] (1..MAX_GROUP_PHOTOS), mode?: "each" | "combine" }` (`mode` lenient — unknown ⇒ `"combine"`, never a 400). `"combine"` → `201 { number }` (one new item); `"each"` → `201 { count }` (one item per photo). `400` bad/empty/oversized `photoIds` — the oversized case returns the user-facing cap sentence (shared `POOL_CAP_MESSAGE` from `src/lib/pool-limits.ts`; the pool UI surfaces route `error` strings verbatim, so cap errors here are user copy); `409` conflict; `401`/`403`/`404`.

### `GET /api/collections/[id]/pool/photos`
Lists pooled photos. **Returns** `{ photos: [{ id, filename }] }`. (The bulk uploader polls this until async-recorded rows appear.) `401`/`403`/`404`.

### `GET /api/collections/[id]/pool/photos/[photoId]/file`
A **pooled** photo (must be this collection's and unassigned — `itemId === null`, else `404`). Like the item `/file` route, `requireApiCapability("items:read")` (**curator**) resolves **before** the photo lookup, so the `404` is only ever reachable by a caller who already has access (`purses-ct0`). Same serving contract as the item `/file` route above (delegates to `servePhotoFile`): optional `?w=` resize allowlist, EXIF auto-orient → webp, `private, max-age=300, must-revalidate` + app-side variant `ETag`/`304`, decode-bomb guards, generic `500`, `runtime = "nodejs"`. `401`/`403`.

### `POST /api/collections/[id]/pool/upload`
Client-direct upload via `@vercel/blob` `handleUpload`. `onBeforeGenerateToken` authorizes (`canAddPhotos` or owner; `401`/`404`/`403`) and signs a token; `onUploadCompleted` (no session — trusts the signed token) records the pooled `Photo` and prepares its resized variants after the response. **Body:** the Vercel Blob `HandleUploadBody`. Allowed types `POOL_ALLOWED_CONTENT_TYPES`, max `POOL_MAX_BYTES`. Returns the `handleUpload` JSON; `500` on unexpected failure.

### `POST /api/collections/[id]/photos/reassign`
Unified "Move to…". **Body:** `{ photoIds: string[], destination: { type: "item", itemId } | { type: "new" } | { type: "pool" } }`. `200 { number }`. `400` bad `photoIds`/invalid `destination`; `409` conflict; `401`/`403`/`404`.

## members & invitations

### `GET /api/collections/[id]/members`
`getSession` + `requireApiCollectionAccess` (member-or-owner). Lists the collection's members. `401`/`403`/`404`. (IDOR closed — pv9 PR1, `purses-55c`.)

### `POST /api/collections/[id]/members`
`requireAuth` + `requireApiCapability("members:manage")` (**owner**; pv9 PR4 — closes `purses-lgql`). **Body:** `{ userId }` only — permission flags and `role` are **not accepted** (pv9 PR3); the added member is always a **curator**. `201` member. `400` invalid input; `403`/`404`.

### `GET·DELETE /api/collections/[id]/members/[mid]`
`getSession` + belongs-to-parent (`membership.collectionId !== id` → `404`). `GET` requires `members:read` (**curator**). `DELETE` requires `members:manage` (**owner**) → `{ message }`. **There is no `PATCH`** — members have no mutable fields under the role model (role is fixed at curator, permission flags are inert), so the endpoint was removed (`purses-2wzz`); an unexported method returns `405`. `401`/`403`/`404`.

### `GET·POST /api/collections/[id]/invitations`
`getSession` + `requireApiCapability` — **owner** (`invitations:read` for `GET`, `invitations:manage` for `POST`; pv9 PR4 — closes `purses-4wj2` GAP A). `GET` → `Invitation[]`. `POST` **body:** `{ email }` only (normalized) — no permission flags (an accepted invite becomes a curator). `201 Invitation` plus `emailSent: boolean` — email delivery is best-effort: a missing `RESEND_API_KEY` still creates the invitation (`emailSent:false`, a static prod `console.error`, never a failed request). Invalid/missing email → `400`. `403`/`404`.

### `GET·PATCH·DELETE /api/invitations/[id]`
`requireAuth` + `requireApiInvitationCapability(id, userId, "invitations:manage")` — resolves the invitation (`404` absent) then requires **owner** of its collection. `PATCH` body → updated `Invitation` (`400` invalid input); `DELETE` → `{ message }`. `401`/`403`/`404`. (pv9 PR4 tightened this from member-or-owner to owner; `purses-nj7`/`purses-g6o`.)

### `POST /api/invitations/[id]/resend`
`requireAuth` + `requireApiInvitationCapability(id, userId, "invitations:manage")` (**owner**). `200 { message, emailSent: boolean }` — same best-effort email semantics as create, above. `401`/`403`/`404`.

### `GET·POST /api/invitations/accept?token=`
`GET` is **public** (token-based) and excluded from the `src/proxy.ts` matcher, same as the `/invitations/[token]` page it backs — the invite must render for a signed-out recipient. Returns a shaped preview, not the raw `Invitation` row: `{ collectionName, collectionDescription, inviterName, invitedEmail, status }` — deliberately no token echo (the caller already holds it) and no ids. `404` on an unknown/expired token or a since-deleted collection. `POST` is **authenticated** — the proxy exclusion is method-agnostic, but the route's own `getSession` check still enforces it — and binds the invitation to the caller: `getSession` (`401` if none) → resolve by `?token=` (`400` missing, `404` unknown) → the invitation must be **`pending`** (else **`409`**) → the caller's **DB-canonical email** must equal the invitation email (both `normalizeEmail`d — trim + lowercase; else **`403`**) → in one transaction, create a **`role:"curator"`** `Membership` for the caller and set the invitation `status:"accepted", acceptedAt`. **Idempotent** via the `(collectionId,userId)` unique index (`createIfAbsent` / `onConflictDoNothing` — a repeat/concurrent accept yields `200` with exactly one membership, never a `500`). `200` on success. (`purses-8zcc`, pv9 PR3.)

## preferences

Curator preference state derived from decision events. Both routes now require collection access (`requireApiCollectionAccess`, member-or-owner) **and** scope work to the **caller's own** `user.id` — a non-member gets `403`; a member sees only their own rows. (Membership gate added — pv9 PR1, `purses-55c`.)

### `GET /api/collections/[id]/preferences/items`
Returns the caller's per-item preference state for the collection. `401`/`403`/`404`/`500`.

### `POST /api/collections/[id]/preferences/recalculate`
Recomputes the caller's preferences. `{ message, preferences }`. `401`/`403`/`404`/`500`.

## dispositions

Curator-private triage shelving (Epic C PR1). A **disposition** parks an *untriaged* item out of the sort queue without a verdict: `set_aside` (Not Mine — excluded entirely) or `deferred` (Not Yet — resurfaces at the end of the pass). Rows are scoped per `(item_id, curator_id)` (`UNIQUE`); `curatorId` is always the session user. The governing invariant is **`disposed ⟺ untriaged`**: an item with a `CollectionPreferenceItem` row may not be disposed (`POST` → `409`), and triaging a disposed item clears its disposition (see `POST …/decisions`). Disposed items emit no decision events, so they are simply absent from results with no `ScoringService` change. PR1 wires only `deferred` (Not Yet) in the UI; `set_aside` (Not Mine) is a later PR.

### `POST /api/collections/[id]/dispositions`
`getSession` → resolve the item via `requireApiItemCapability(itemId, "preferences:write")` (gates on the item's **real** collection; `404` absent / `403` forbidden) → **then** assert `item.collectionId === params.id` else `404` (no cross-collection oracle). **Body:** `{ itemId, disposition: "set_aside" | "deferred" }` (zod; `400` invalid JSON / missing `itemId` / bad enum). `curatorId` forced from session. **`409`** (`PreferenceExistsError`) if the item already has a preference row for the caller (the `disposed ⟺ untriaged` invariant). On success, upserts the disposition (`ON CONFLICT (item_id, curator_id)`) → `201 ItemDisposition`. `401`/`500`.

### `GET /api/collections/[id]/dispositions?disposition=set_aside|deferred`
`getSession` + `requireApiCollectionAccess` (member-or-owner; `404` absent / `403` forbidden). Lists the **caller's own** dispositions for the collection (scoped to the session `curatorId` server-side). The `disposition` query param is a **filter hint only** — an absent/unrecognized value returns the full list; it never widens scope. `200 ItemDisposition[]`. `401`/`500`.

### `DELETE /api/collections/[id]/dispositions/[itemId]`
"Bring back." Same guard as `POST`: `requireApiItemCapability(itemId, "preferences:write")` + `item.collectionId === params.id` else `404`. Deletes the caller's disposition for the item, keyed `(item_id, curator_id = session)`. **Idempotent** — a no-op when no row exists still returns `200 { message: "Brought back" }`. `401`/`403`/`404`.

## ranking

The live Ranking's writes (UX redesign PR 2, decision 42). Curator is always the caller. Pin, unpin
and save — like revision, finalize, draft delete and the legacy create — run in one transaction holding
the `(collection, curator)` advisory lock; the partial unique index `sort_results_open_draft_unique`
(one `status = 'draft'` row per collection + curator) is the backstop. The owner's purge-prep (`remove-from-sorts`) takes every curator's lock for the
collection (`lockCollectionCurators`, `purses-w7ss.6`). The result rename (`PATCH /api/sort-results/[id]`), the last
`sort_results` write outside the lock, had no caller and was removed (`purses-w7ss.21`). Share
creation (`POST /api/sort-results/[id]/shares`) runs under the same lock
(`SortResultService.createShare`, `purses-w7ss.18`), so a share never lands between a
deletion's shares delete and its results delete.
The API position is 1-based; `manualRank` stays 0-based and the service converts at the boundary.

### `PUT·DELETE /api/collections/[id]/ranking/pins/[itemId]`
`requireAuth` + `requireApiCollectionAccess` (`401`/`403`/`404`) before the body. **PUT body (strict):**
`{ position: integer 1-10000 }` — pins the piece at that 1-based slot of the loved list (Love, Like,
Maybe); the first pin lazily creates the open draft (`name: "Still deciding"`), later pins reuse it.
A move is the splice the list shows: pinned pieces it passes over shift one slot with it, so a fully
pinned list (after Make a revision) never wraps.
`404` when the piece is not this curator's Love/Like/Maybe piece in this collection (Onward,
untriaged, foreign); `400` on a bad body. **DELETE** unpins (idempotent, opens nothing). Both `200 { ok: true }`.
Reading the Ranking creates nothing.

### `POST /api/collections/[id]/ranking/save`
`requireAuth` + `requireApiCollectionAccess` before the body. **Body (strict):** `{ name: string
(trimmed, 1-200), saveKey: ULID (26 lowercase Crockford) }`. One transaction: reuse-or-create the open
draft → rebuild its rows from the live ranking (pins applied, tier first, usage stamped) → finalize
(`save_key` stored) → complete the curator's open session → create an active share → carry the
explicitly pinned pieces (only those) into a fresh open draft at their saved slots, so they stay put on
the live Ranking. `201 { resultNumber, shareToken }`; a replay of the same key returns `200` and the
same body, writing nothing. `409 { error, code }`: `code: "nothing_to_save"` when nothing is ranked yet,
`code: "save_key_conflict"` when the key belongs to another collection (or its share was revoked).
`400` on a bad body.

## items (top-level)

These routes are now scoped to the item's collection (IDOR closed — pv9 PR1, `purses-3al`). The collection-scoped `…/collections/[id]/items*` routes remain the primary surface.

### `POST /api/items?collectionId=`
`requireAuth` + `requireApiCollectionAccess(collectionId)` (member-or-owner). `collectionId` is a **query param** (`400` if missing); body → `createItem(collectionId, body)`. `201 Item`. `401`/`403`/`404`.

### `GET·PATCH·DELETE /api/items/[id]`
`requireAuth` + resolve the item (`404` absent/deleted) + `requireApiCollectionAccess(item.collectionId)` (member-or-owner). `GET` → `Item`; `PATCH` body → updated `Item` (same `UpdateItemSchema` contract as the collection-item PATCH; `400` invalid JSON or input); `DELETE` → `{ message, item }` (soft delete). `401`/`403`/`404`.

### `POST /api/items/[id]/restore`
`requireAuth` + resolve the item including soft-deleted (`findByIdIncludingDeleted`; `404` absent) + `requireApiCollectionAccess(item.collectionId)` (member-or-owner). Restores a soft-deleted item.

### `POST /api/items/[id]/purge`
`requireAuth` → resolve the item **including soft-deleted** (`findByIdIncludingDeleted`; `404` if absent) → **owner-only** `requireApiCollectionOwner(item.collectionId)` (`404`/`403`) → **only then** parse `{ confirm: "PURGE" }` (zod; `400` invalid JSON, `400` if confirm missing/wrong). Authz precedes body validation deliberately — a non-owner with a malformed body gets `403`, never a `400` that would leak the item's existence. On success, `ItemPurgeService` permanently **hard-deletes the item + its `CollectionPreferenceItem` rows + its photos atomically** (children-first in one `withTransaction`, since the `items` FK has no `ON DELETE CASCADE`) — and **writes one append-only `audit_log` row in the same transaction** (`item.purge`, actor from the session, photo/preference counts; `purses-ite`), so a committed purge always has its audit record. Then deletes the photo **blobs best-effort after commit** (a blob `del` failure is logged, never rolls back the committed delete — orphans are inert/sweepable). **`409`** (`ItemInResultError`) if the item is referenced by **any** sort result (draft or finalized) — the owner must first detach drafts via `remove-from-sorts`; finalized membership is a hard block. `200 { message: "Item purged" }`.

### `POST /api/items/[id]/remove-from-sorts`
`requireAuth` → resolve item including soft-deleted (`404`) → **owner-only** `requireApiCollectionOwner` (`404`/`403`). No confirm body. Bulk-detaches the item from **every draft** sort result across all curators in one `withTransaction` (purge-prep companion); **finalized results and the curator's `CollectionPreferenceItem` rows are left untouched**. `200 { removed, remainingInFinalized }` — count detached from drafts, and how many finalized results still reference it. This is a deliberate, scoped **t9l exception**: results are normally curator-private, but purge is a collection-owner op, so clearing draft sorts is its necessary consequence.

## sessions

Curator-scoped sorting sessions. `goal` is optional free text.

### `POST /api/sessions`
`getSession` + `requireApiCollectionAccess(body.collectionId)`. **Body:** `{ collectionId, goal? }` (`400` missing `collectionId`). `curatorId` forced from session. `201 Session` — **succeeds even after a prior session was completed / abandoned / set-aside**, because migration `0009` made `sessions_active_unique` a **PARTIAL** index (`WHERE deleted_at IS NULL AND status IN ('active','paused')`): terminal and set-aside rows fall out of the predicate and free the slot. **`409`** (`CurrentSessionExistsError` → "You already have a sort in progress for this collection.") only when an **IN-PROGRESS** session (`active` or `paused`) still holds the `(collection_id, curator_id)` slot. The `create` repo retries only the `(collection_id, number)` race; a `sessions_active_unique` 23505 is mapped (via the shared `errorResponse`) to this gentle `409`, **never a `500`**. The UI treats this `409` as "joined": Start sorting (`KeepSortingButton`) proceeds into the open sort instead of surfacing an error. (See ARCHITECTURE decisions log, entry 22 — supersedes entry 21's interim mitigation.)

### `GET·PATCH·DELETE /api/sessions/[id]`
`getSession` + `authorizeSession` (`404` absent; `403` not a member; `403` not the session's curator — even other members/owners are denied). `GET` → `Session`; `PATCH` body → updated `Session` (`400` invalid JSON); `DELETE` → `{ message }` (**set aside** — a soft-delete; reversible via `…/restore`). **`PATCH` accepted fields** (`UpdateSessionSchema`): `{ status?: "active" | "paused" | "completed" | "abandoned", goal? }` — `status: "paused"` drives **Pause** (`PauseControl`) and `status: "active"` drives **resume** (Keep sorting on a paused sort, and `ResumeOnLoad` when the Sort screen opens on one). A status transition that would put a **second in-progress session** in the slot (e.g. reactivating a terminal session to `active`/`paused` while another is already in progress) re-enters the partial `sessions_active_unique` predicate and returns **`409`** (`CurrentSessionExistsError`, via the repo's `update()` 23505 catch + `errorResponse`) — **not a `500`**.

### `POST /api/sessions/[id]/restore`
Undo "set aside" — re-activate a soft-deleted (set-aside) session. `getSession` (`401`) → resolve **including soft-deleted** (`getSessionIncludingDeletedOrNull` / `findByIdIncludingDeleted`, since the `GET·PATCH·DELETE` getters `404` on soft-deleted rows) → **`404`** if truly absent → `requireApiCollectionAccess` (`403`/`404`) → **`403`** if `session.curatorId !== user.id` (**purses-t9l** — only the session's own curator may restore; a *different* curator who is a member of the shared collection passes the collection gate, so this curator check is the only thing that closes the IDOR). On success, `restore` clears `deletedAt` and sets `status: "active"` → `200 Session`. **`409`** (`CurrentSessionExistsError`) when an **in-progress** session already holds the slot — i.e. you set this one aside, then started a new sort: re-activating this row would put two in-progress sessions in the partial `sessions_active_unique` predicate, so the undo **gently declines and the set-aside session stays set aside** (`restoreSession`'s `findInProgress` pre-check returns the `409` before the UPDATE; the repo's `restore()` 23505 catch is the race backstop — never a `500`). A null lookup is `404`; a thrown DB error propagates (`500`), never masked as `404`.

### `POST /api/sessions/[id]/decisions`
`getSession` + session resolve (`404`) + `requireApiCollectionAccess` + curator-scope (`403`) — authorized **before any write**. **Body:** `{ type: "triage" | "pairwise_compare" | "bucket_assign" | "usage", decision: object, clientKey?: string }` — a `usage` decision is `{ itemId, result: "uses" | "not_uses" }`. The event insert, the preference recalc, and — for `type: "triage"` — clearing any disposition for the triaged item all run in **one `withTransaction`** (atomic: all commit or all roll back), opened by the shared **(collection, curator) advisory lock** (`lockCollectionCurator` — the same lock the batch and disposition writes take) so all of a curator's preference-touching writes serialize behind each other and the idempotency read/insert can't race the recompute. Clearing on triage enforces `disposed ⟺ untriaged` (a previously `set_aside`/`deferred` item can't be both ranked and disposed). A `type: "usage"` decision is persisted like any other event but is **dark**: it triggers **no** preference recompute and clears **no** disposition (only `triage` does either). **Idempotent on `clientKey`:** a genuinely new event returns **`201`** the created event; a duplicate `(session_id, clientKey)` — enforced by a partial unique index — **short-circuits the insert/recompute/disposition-clear and returns `200`** the existing event (the SELECT-first check is authoritative under the advisory lock, so there is no 23505 race to catch — Epic P removed the old dead catch-and-re-read, spec §2.5). Legacy events with no `clientKey` are exempt. `500` on failure. **Item-scope validation (`purses-stln`, closed):** before the transaction the route rejects with **`400`** any decision whose `itemId` (triage/usage) or either compare side (`itemAId`/`itemBId`) is not a **live item in the session's collection** — one indexed read of the collection's live item ids, the same check the batch route makes. This closes the cross-collection hole where a foreign `itemId` could plant a preference row or make `bringBack` clear a disposition in another collection (`bringBack`'s delete is keyed only to `(itemId, curatorId)`). A `clientKey` replay whose item was **later purged** returns `400` (not the original idempotent `200`), matching the batch route's `rejected` classification.

### `POST /api/sessions/[id]/decisions/batch`
Epic P's batched decision pipeline — the client queue/flusher's only submit path (the single route above stays as fallback). Same gate order as the single route, all **before any body read**: `getSession` (**`401`**) → session resolve (**`404`**) → `requireApiCollectionAccess` (**`403`/`404`**) → curator-scope (**`403`**, `purses-t9l`) → in-progress gate (**`409`** on a completed/abandoned/soft-deleted session, duv4). **Body** (shared client/server Zod module `src/lib/decision-batch-schema.ts`, so the two sides can't drift): `{ decisions: BatchEntry[] }`, 1–50 entries, each `{ type: "triage" | "pairwise_compare" | "usage", decision, clientKey }` — a `usage` decision is `{ itemId, result: "uses" | "not_uses" }`; `clientKey` a bare lowercase 26-char ULID, item ids repo-format (`item_` + lowercase ULID, ≤64 chars). The 64 KiB body cap is **stream-enforced** (`readJsonWithLimit` budgets bytes as they arrive and cancels the stream — no reliance on Content-Length, spec F17) → **`413`**; malformed JSON under budget → **`400`**; any out-of-contract entry rejects the **whole batch** with **`400`** before the transaction — nothing partial ever persists from a bad request. **One transaction per batch** (`op: record_decision_batch`) under the same **(collection, curator) advisory lock** as the single route and dispositions: one indexed read of the collection's live item ids (an entry referencing an unknown/deleted item — either side of a compare — is per-entry **`rejected`**, never written, closing `purses-stln` for this route), one SELECT of already-committed `clientKey`s (authoritative under the lock; ON CONFLICT on the partial unique index as defense-in-depth — never a mid-tx re-read), then survivors insert **in array order with monotonic-ULID event ids** sharing the transaction's `defaultNow()` timestamp — so the shared `(createdAt, id)` comparator resolves in-batch same-item conflicts to the later entry, in the same clock domain as single-route writes. **ONE preference recompute** per batch, only if ≥1 **non-usage** scoring row inserted (`insertedScoringCount`); disposition clears (`disposed ⟺ untriaged`) only for **inserted** triage entries. A `usage` entry is persisted like any other event but is **dark** — it never counts toward `insertedScoringCount`, so a usage-only (or usage + all-duplicate) batch runs **zero** recomputes and **zero** disposition clears (`counts.created > 0` still drives the `201`/`200`). **Response:** `{ results: [{ clientKey, status: "created" | "duplicate" | "rejected", reason? }] }` in request order — **`201`** if ≥1 created, **`200`** for an all-duplicate/rejected batch (idempotent replay: zero rows, zero recomputes, no disposition clears). One `sort_decision_batch_recorded` analytics capture per request (counts only, flushed pre-return). `500` on transaction failure (observed once at the `withTransaction` seam). Benchmarked by `npm run bench:batch` (50 single-route transactions vs one 50-entry batch — the amortization behind the client's 5-pending/4 s/50-chunk flush thresholds).

## sort-results

Curator-private results, gated by `requireApiResultAccess` (member-or-owner **and** owning curator). Children also enforce belongs-to-parent.

### `POST /api/sort-results`
`getSession` + `requireApiCollectionAccess(body.collectionId)`. **Body:** `{ collectionId, name }` (`400` if either missing, or invalid JSON). `curatorId` from session, `status: "draft"`. Delegates to `SortResultService.createDraftResult`, which reads the curator's `CollectionPreferenceItem` rows for the collection and **materializes one `SortResultItem` per preference** (ranked tier first, then pair order, carrying each row's bucket) before returning. Any open draft for the curator is deleted in the same locked transaction first (one open draft per collection + curator); no UI calls this route any more. **Materialization is atomic** — the result row + all item rows are written in one `withTransaction`, so a mid-materialization failure commits nothing (`purses-nea`). `201 SortResult` (the created draft; one item is readable via `GET …/[id]/items/[rid]`, and a saved ranking's items render on its results page).

### `GET·DELETE /api/sort-results/[id]`
`requireAuth` + `requireApiResultAccess` (`401`/`403`/`404`). `GET` → `SortResult`; `DELETE` delegates to `SortResultService.deleteResult`, which **hard-deletes a draft result and its child items** (children first — the `sort_result_items → sort_results` FK has no `ON DELETE CASCADE`; **atomic** — both deletes in one `withTransaction`, a `purses-nea` follow-up): `200 { message }` when a draft was deleted; **`409`** (`"Can only delete draft results"`) if the result is finalized; **`404`** if absent. (`PATCH`, the rename, was removed in UX redesign PR 6: no caller, and it wrote outside the curator lock.)

### `POST /api/sort-results/[id]/finalize`
`requireApiResultAccess`. Finalizes a **draft** result → `200 SortResult`. **`409`** (`FinalizeStateError`, "Can only finalize draft results") if the result is already finalized — finalize is once-only, not idempotent (pv9 PR2, `purses-ydph`). **Sessions as invisible bookkeeping** (spec §E): the same call also closes the pass it belongs to — `SortResultService.finalizeResult` resolves the curator's **open** (`active`|`paused`) session for the result's collection and marks it `completed`, **atomically** with the finalize write (one `withTransaction`; either both land or neither does). `sort_results` carries no `sessionId`, so the open session is resolved by `(collectionId, curatorId)` at finalize time, not pinned to whichever session the draft was created from. No open session → the result still finalizes alone, no error.

### `POST /api/sort-results/[id]/supersede`
`requireAuth` + `requireApiResultAccess`. Delegates to `SortResultService.supersedeResult`. When the source is **finalized**, creates a new **draft** result (`name` = `"<source name> (Revision)"`) with the source's items **cloned** (computed rank/bucket carried over) **atomically** (result + items in one transaction — `purses-nea`) → **`201`** the new draft `SortResult`. **`409`** (`"Can only supersede finalized results"`) if the source is not finalized; **`404`** if the source is absent. The revision replaces the curator's open draft, and its loved rows are pinned (`manualRank`) at their saved positions, so the live Ranking starts from the saved order. **Body (optional, strict):** none / `{}`, or `{ "discardPins": true }`; any other body (or invalid JSON) → **`400`**. Authz runs before the body is read. Without `discardPins`, when the curator's open draft holds hand placements (pins) the revision would move or drop, the route answers **`409 { error, code: "revision_discards_pins", pinCount }`** and writes nothing (checked inside the curator lock); a pin already at its saved slot doesn't count, because the revision re-pins it there. `{ "discardPins": true }` discards whatever pins exist at confirm time (no count echo). The client shows an inline note with the count (`MakeRevisionButton`) and re-posts with `discardPins` on "Start the revision".

### `GET /api/sort-results/[id]/items/[rid]`
`requireApiResultAccess` + belongs-to-parent (`item.sortResultId !== id` → `404`). `GET` → `SortResultItem`. (The per-item `DELETE` — the last unlocked draft writer, with no UI caller — was removed in the PR 2 final fix wave. The legacy hand-order writers — bulk `PATCH·DELETE …/items`, per-item `PATCH …/items/[rid]` and `…/items/[rid]/reset` — were removed in UX redesign PR 2; hand placement is the [ranking](#ranking) pins.)

## shares

### `GET·POST /api/sort-results/[id]/shares`
`requireAuth` + `requireApiResultAccess`. `GET` → the result's `SortResultShare[]`, scoped via `SortResultShareRepository.findByResult(id)`. `POST` body → `201` `SortResultShare` (`{ expiresAt? }`, `CreateShareSchema`; minted by `SortResultService.createShare` under the curator lock). `400` invalid JSON or body; `404` if the result is gone by the time the lock is held.

### `GET·PATCH·DELETE /api/sort-results/[id]/shares/[sid]`
`requireApiResultAccess` + belongs-to-parent (`share.sortResultId !== id` → `404`). `GET` → share; `PATCH` body → updated share (`400` invalid JSON); `DELETE` → `{ message }`.

### `GET /api/shared-results/[token]`
**Public**, token-based — the recipient view of a shared result. Returns the shared result for `token`; **any** error (absent, expired, or a genuine DB failure) → a generic **`404`** `{ error: "That shared result isn't available." }`, logged server-side. It deliberately does **not** call `errorResponse`: this is the one route an unauthenticated stranger can reach, so it collapses everything to one indistinguishable answer rather than surfacing a `500` (which, before the error-contract fix, echoed raw driver text to that stranger).

### `GET /api/shared-results/[token]/photos/[photoId]?w=`
**Public**, token-based (purses-21x5.1) — the byte-serving counterpart to the shared-results page, which is deliberately anonymous and so can't reach the session-gated `/api/photo-files/[photoId]`. Authorizes by the SHARE, not a session: `token` → an active, unexpired share → its result must be **`finalized`** → the requested `photoId`'s item must be one of that result's ranked result-items (`ResultItemController`) — closing the same "no existence oracle" concern as `/file`, but the capability boundary here is the token, so a share can never be walked to an unrelated photo in the same collection. Delegates to `servePhotoFile` (same width allowlist, ETag, cache, and variant-store contract as `/api/photo-files/[photoId]`). Every gating failure (bad token, expired/revoked share, draft result, non-ranked photo) collapses to the same generic **`404`**, same posture as `GET /api/shared-results/[token]`.

## Known authz gaps

The cross-tenant **IDOR holes are closed** (pv9 PR1, 2026-06-22): `GET /api/collections/[id]`, `GET …/members`, `GET·PATCH·DELETE /api/invitations/[id]` + `/resend`, `POST /api/items` + `GET·PATCH·DELETE /api/items/[id]` + `/restore`, and `…/preferences/*` are all scoped to their collection via `requireApiCollectionAccess` (member-or-owner; `404` absent / `403` forbidden).

**The role model is fully wired (pv9 PR1–PR4).** There are no known tenant-isolation holes. Authorization for every collection-scoped route flows through `requireApiCapability(op)` against the Owner/Curator `CAPABILITIES` map (`src/server/dal/capabilities.ts`): owner = `collection.ownerId`, curator = any member, `membership.role` display-only, the legacy `can*` flags inert. Member management and invitation create/read/manage are **owner-only** (`purses-lgql`, `purses-4wj2` GAP A — closed in PR4); item/photo CRUD is **curator** (full-curator). `POST /api/invitations/accept` creates a curator membership bound to the caller's email, pending-guarded, idempotent (`purses-8zcc`). Create/update routes reject client-supplied flags/`role` (escalation surface closed); owner bootstrap is transactional. Migration `0006` reconciles `memberships.role` + `CHECK (role IN ('owner','curator'))`.

**Account deletion is real (pv9 PR6, `purses-hybm`):** `DELETE /api/users/me` purges all owned data (incl. soft-deleted collections) + scrubs PII (see its detail). The pv9 epic's in-scope work is **complete**.

**Audit attribution (pv9 PR7):** destructive ops are attributed in the append-only `audit_log` (actor from session, written tx-bound with the mutation): `item.delete` / `photo.delete` on curator soft-delete/delete (`purses-wfgj`), `account.delete` on account deletion (`purses-obe0`), alongside the existing `item.purge` / `collection.purge`. Curator photo-delete is kept (owner's full-curator decision) and now attributed (`purses-opir`). The no-op member `PATCH` was removed (`purses-2wzz`).

**Inert flag fields removed (pv9 PR8, `purses-us3d`):** the permission-flag fields are gone from the `CollectionMembership`/`Invitation` types, the repos, the owner bootstrap, and the UI (MemberList shows the role badge only; the invite form is email-only; `PermissionCheckboxes` deleted). Per **expand/contract**, PR8 ships only the column-free *code* (the DB keeps the now-inert columns); a follow-up deploy runs the `0007` DROP once the column-free code is live — because `vercel-build` auto-runs `db:migrate` and the repos' `.select()` names every schema column, so dropping in the same deploy would 500 the still-live old code during the build.

The `0007` DROP of the inert flag columns shipped as the second deploy of `purses-us3d` (after the PR8 column-free code went live).

**Repos are import-private to `src/app` (pv9 PR10, `purses-25ca`):** no route or page imports a repository directly — data flows only through the DAL guards, controllers (`XController.fromDb(db)`), and services; an ESLint rule enforces it across `src/app/**`. See ARCHITECTURE decision 19. **This completes the pv9 epic** — all in-scope work and every filed follow-up are shipped.

**Lockdown backstop shipped (pv9 PR5, `purses-o03`):** `src/lib/db/route-authz-enumeration.integration.test.ts` walks every `route.ts`, exercises each collection-scoped/curator-private route+method as a **stranger** and asserts `403`/`404` (never `200`/leaky `500`), and asserts **filesystem-exhaustiveness** — a new route in neither the `PUBLIC_OR_SELF` allowlist nor the stranger set fails CI. (Also fixed: `POST /api/sort-results/[id]/shares` now authorizes before parsing the body.)

**Enumeration blind spot closed (`purses-2eoy`):** that gate's `methodsFromRoute` extractor only recognized `export async function GET(…)` and `export { handler as GET }`. It could **not** see the destructured form `export const { GET, POST } = toNextJsHandler(auth)` used by `src/app/api/auth/[...all]/route.ts` — so the **entire better-auth surface was invisible** to the exhaustiveness check, and the two `PUBLIC_OR_SELF_KEYS` entries covering it (`GET·POST /api/auth/[param]`) were dead keys matching nothing. The extractor now handles `export const GET = …` and the destructured `export const { … } = …` form, and a **zero-method backstop** throws by name on any `route.ts` that yields 0 methods — so the next unrecognized export form fails loudly instead of silently exempting a route. No allow/deny outcome changed (the better-auth catch-all is public/self by design); the gate can no longer be blind to a route.

**Page-enumeration backstop shipped (`purses-j9qf` / `purses-6fk`):** the symmetric guard for Server Component **pages** now exists — `src/lib/db/page-authz-enumeration.integration.test.ts` filesystem-walks every `src/app/collections/**/page.tsx`, invokes each collection-scoped page as an authenticated **stranger** and asserts it **redirects** to `/collections` or `/login` (no protected render), and asserts the same **filesystem-exhaustiveness**: a new page in neither the `PUBLIC_PAGES` allowlist (`collections`, `collections/new` — self-scoped) nor the stranger set fails CI. Companion guards: `capabilities.test.ts` now pins the exact required role for **all 14** `CAPABILITIES` operations (a wrong value or a new op with no assertion reddens CI), and `bespoke-guard-consistency.integration.test.ts` pins the full absent→`404` / stranger→`403·404` / member-not-curator→`403` invariant for the two curator-private guards (`requireApiResultAccess`, inline `authorizeSession`). Regression-proofing only — no allow/deny outcome changed.

**Item/photo existence oracle closed (`purses-ct0`):** every collection-scoped item/photo route resolved the item/photo (`404`) *before* the capability gate (`403`), letting an authenticated non-curator distinguish "this item/photo is in that collection" from "it isn't". Because `collectionId` is in the URL, none of them need the item to decide access, so `requireApiCapability` is now hoisted **above** the existence checks on all of them:

| Route | Verb |
|---|---|
| `/api/photo-files/[photoId]?collectionId=&itemId=` | `GET` |
| `…/items/[itemId]/photos/[photoId]` and `/file` | `GET` |
| `…/pool/photos/[photoId]/file` | `GET` |
| `…/items/[itemId]/photos/[photoId]` | `PATCH`, `DELETE` |
| `…/items/[itemId]/photos/[photoId]/set-hero` | `POST` |
| `…/items/[itemId]/photos` | `POST` |
| `…/items/[itemId]` | `PATCH` |

Fixing `GET /file` alone would have been theater — the same bit was readable via `PATCH` on the same `photoId`. A non-curator now gets an identical `403` whether or not the item/photo exists. Pinned by `file-route-authz.integration.test.ts` (a real vs. nonexistent photo are *indistinguishable* to a stranger, on the reads **and** the write verbs).

**Scope, stated honestly.** Two adjacent oracles are *not* closed by this:
- **Collection existence** still leaks, by the documented convention above — `requireApiCapability` answers `404` for an absent collection and `403` for one the caller can't touch. So the identical-`403` guarantee holds *given the collection exists*; a caller guessing a collection id still learns whether it does.
- **Top-level `/api/items/**`** — `requireApiItemCapability` receives a bare `itemId` and *must* resolve it to learn which collection to authorize against, so it cannot use this ordering without changing its response contract. (This is a consequence of the `purses-3al` fix, not a regression of it — `purses-3al` itself is closed and was a different class: those routes were `requireAuth`-only.)

Implemented (formerly no-op stubs): `POST /api/items/[id]/purge` is a real owner-only hard-delete cascade with a `409`-in-result guard, alongside owner-only `POST /api/items/[id]/remove-from-sorts` — **purses-u3p** resolved for item purge. **`POST /api/collections/[id]/purge`** is a real owner-only whole-collection cascade purge (name-confirm + `collection.purge` audit). The former sort-results no-op-success stubs — `DELETE /api/sort-results/[id]` and the empty `GET …/shares` listing — are also implemented (`DELETE …/items/[rid]` was implemented, then removed in UX redesign PR 2).
