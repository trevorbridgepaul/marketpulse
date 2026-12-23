# 004. Watchlist Schema and Membership

## Status

Accepted

## Context

The next feature after historical market data is letting a user group
registered securities into named watchlists. The project remains a
single local installation with no authentication or multi-tenancy —
there is one workspace, not one per user. The existing `securities`
table (see [ADR 002](002-market-data-schema.md)) is the sole source of
truth for which securities exist; a watchlist should reference that
registry rather than duplicate any of it. Before writing models,
migrations, or routes, the schema needed to settle: how a watchlist and
its members are represented, what PostgreSQL itself enforces versus
what the application enforces, and who owns a transaction's commit and
rollback once write routes exist.

## Decision

Two tables, added in one additive migration (`c938ca159e61`, following
`f94397fc584e`):

- `watchlists` — one row per named group, surrogate-keyed
  (`BIGINT IDENTITY`), with `name` enforced `UNIQUE`
  (`uq_watchlists_name`) and non-blank via a `CHECK` constraint
  (`ck_watchlists_name_not_blank`, `name ~ '\S'`). `created_at` and
  `updated_at` are both `TIMESTAMPTZ` with a `now()` server default.
- `watchlist_securities` — the membership join table, also
  surrogate-keyed, linking `watchlist_id` to an existing
  `securities.id`. `(watchlist_id, security_id)` is enforced `UNIQUE`
  (`uq_watchlist_securities_watchlist_security`) — a security cannot be
  added to the same watchlist twice. `added_at` records when the
  membership was created.

Key points of the model:

- **Foreign key to the existing `securities.id`**, not a duplicated
  symbol/name/exchange. A watchlist only ever references the single
  existing securities registry.
- **`ON DELETE CASCADE` on `watchlist_id`.** Deleting a watchlist
  deletes its membership rows in the same statement — there is nothing
  meaningful about a membership row once its watchlist is gone.
- **`ON DELETE RESTRICT` on `security_id`.** A security that is a
  member of any watchlist cannot be deleted while that membership
  exists. Watchlists never cause a `Security` row to be deleted, and
  the database refuses any attempt that would orphan a membership.
- **Explicit `updated_at` handling, not a trigger or ORM-side
  auto-refresh.** As with `daily_price_bars` (ADR 002), `updated_at` is
  set explicitly, to the transaction's own `now()`, only by the one
  operation that changes it — renaming a watchlist
  (`rename_watchlist`'s `UPDATE ... RETURNING`). Nothing else touches
  it.
- **Deterministic membership ordering is an application-layer sort, not
  a relationship `order_by`.** `get_watchlist_by_id`/`list_watchlists`
  eagerly load memberships via `selectinload`, then sort the
  already-loaded collection by `(added_at, id)` in Python. This was a
  deliberate choice to avoid touching the model file for a read-only
  display concern, and `list.sort()` does not mark the ORM collection
  dirty, so it causes no spurious write.
- **Repository functions never commit.** Every function in
  `watchlist_repository.py` (`create_watchlist`, `get_watchlist_by_id`,
  `list_watchlists`, `rename_watchlist`, `delete_watchlist`,
  `add_security_to_watchlist`, `remove_security_from_watchlist`) only
  `add`/`flush`/`delete`/`select`s — the same convention
  `security_repository.py` already follows.
- **HTTP write routes own the transaction.** `POST`/`PATCH`/`DELETE`
  routes in `routes/watchlists.py` call the repository function, then
  `session.commit()` themselves; a response is only ever built and
  returned after that commit succeeds. A specific `IntegrityError`
  (matched by constraint name, e.g. `uq_watchlists_name` or
  `uq_watchlist_securities_watchlist_security`) is translated to 409;
  every other exception is rolled back and re-raised unchanged, never
  silently absorbed or mis-reported as a conflict.

## Alternatives Considered

- **Storing security symbols as an array or JSON column on
  `watchlists`** — rejected: bypasses the foreign key that keeps a
  watchlist's members tied to real, existing `securities` rows, and
  makes "which watchlists contain this security" an unindexed scan
  instead of a join.
- **Duplicating security data (symbol, name, exchange) onto the
  membership row** — rejected: the securities registry is already the
  single source of truth (ADR 002); duplicating its columns would let a
  watchlist's view of a security drift from the registry's actual
  current data.
- **Composite primary key `(watchlist_id, security_id)` on
  `watchlist_securities` instead of a surrogate key** — rejected: the
  pair is still fully enforced via the separate `UNIQUE` constraint;
  the surrogate key is cheaper to reference if anything (e.g. a future
  per-membership note or alert) is ever hung off an individual
  membership row.
- **Repository-owned transactions (commit inside
  `add_security_to_watchlist`, etc.)** — rejected: this is the first
  write-capable route layer in the project, and the existing
  `session_scope` contract already makes the caller (not the data-access
  layer) own commit/rollback; a repository-level commit would create a
  second, inconsistent transaction convention alongside it.
- **Introducing user ownership/authentication now** — rejected: no
  other part of the application has a user concept yet, and a
  single-workspace model is sufficient for the current stage. Adding it
  prematurely here would mean doing it twice (once for watchlists,
  again whenever auth is introduced project-wide) instead of once,
  correctly, when it's actually needed.

## Consequences and Limitations

- All watchlist data belongs to one shared workspace — there is no
  user-level isolation, and every watchlist is visible to anyone who
  can reach the API.
- PostgreSQL enforces every integrity guarantee described above
  (uniqueness, non-blank names, foreign keys, cascade/restrict
  behavior) at the database level, not only in application code or
  Pydantic validation.
- Introducing write endpoints for the first time means every watchlist
  route now carries explicit transaction responsibility (commit on
  success, rollback and either translate-to-409 or re-raise on
  failure) that the earlier read-only routes never needed.
- Frontend watchlist integration is not part of this decision or this
  implementation — the backend is usable today only via direct API
  calls; no dashboard UI exists yet.
- A rare resource-deletion race exists between an existence pre-check
  (e.g. confirming a watchlist or security exists before inserting a
  membership) and the insert itself: if the referenced row is deleted
  by a concurrent request in that narrow window, the resulting
  foreign-key violation surfaces as a generic database error rather
  than a friendly 404. This is an accepted, narrow edge case, not a
  silent correctness gap — the insert itself still fails safely.
- No test exercises two genuinely concurrent requests racing to create
  the same membership; the `uq_watchlist_securities_watchlist_security`
  constraint is PostgreSQL's own guarantee against a duplicate row in
  that scenario, verified by inspection and by sequential-attempt
  tests, not by a true concurrency test.
- Extending this model later (e.g. per-user ownership, per-membership
  notes) is additive — new columns or a new owning table — rather than
  a change to the two tables or constraints decided here.
