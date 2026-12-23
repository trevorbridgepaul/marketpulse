# 005. Watchlists Frontend Architecture

## Status

Accepted

## Context

The watchlist backend (seven REST endpoints, persisted in PostgreSQL,
schema and transaction-ownership decisions already settled in
[ADR 004](004-watchlist-schema-and-membership.md)) was completed
first and was, until now, reachable only by calling the API directly.
The next step was an interactive React interface for it: creating,
selecting, renaming, and deleting a watchlist, and adding or removing
a registered security's membership in one.

The existing application already has a working local-navigation
pattern (`AppShell`'s Dashboard/Compare switch, owned by `App.tsx`,
no router) and an established frontend convention set: typed API
clients with runtime response validation, `AbortController` + active-
flag stale-response guards, and presentational components that take
their data as props. The watchlist frontend needed to decide whether
to extend that existing pattern set or introduce something new —
consistent with [ADR 001](001-layered-monolith.md)'s general
preference for the simplest architecture that fits the project's
actual scale, not one sized for requirements it doesn't have.

## Decision

- **Add Watchlists as the third application view**, alongside
  Dashboard and Compare, with `activeView` (now `'dashboard' |
  'compare' | 'watchlists'`) still owned by `App.tsx` and still
  rendering exactly one page at a time.
- **Reuse the existing `AppShell` navigation** rather than building a
  second navigation mechanism — the component already renders
  whatever is in its `NAV_ITEMS` array generically; adding a third
  entry required no structural change to it.
- **Build a typed frontend API client with runtime validation**
  (`watchlistsApi.ts`), following the exact convention
  `marketDataApi.ts` already established: one function per endpoint,
  every successful response validated field-by-field before being
  trusted.
- **Share HTTP/error-handling infrastructure between the market-data
  and watchlist clients** (`httpClient.ts`) — extracted from
  `marketDataApi.ts`'s own previously-private `request()` helper —
  rather than duplicating `ApiError`, fetch mechanics, or error-detail
  parsing a second time for a second resource.
- **Build four reusable, controlled UI components**
  (`WatchlistList`, `WatchlistNameForm`, `WatchlistSecurityList`,
  `AddSecurityToWatchlist`), each presentational and parent-owned for
  any state with a real server outcome, local only for pure
  UI-editing state (what's currently typed or selected in a control).
- **Keep API request lifecycle and mutation state in `WatchlistsPage`**
  — the four components never call the API client themselves.
- **Derive the selected watchlist's detail from the already-fetched
  list response**, rather than issuing a second, per-watchlist `GET`
  — the list endpoint already returns each watchlist's full nested
  `securities`.
- **Refetch authoritative server data after every successful write**,
  rather than updating local state optimistically.
- **Prevent a stale refresh response from overwriting newer state**,
  via a monotonic sequence counter guarding which refresh's result is
  actually applied.
- **Use per-watchlist mutation guards** — pending/error state is
  tracked per watchlist id (and, for membership operations, per
  security id), not globally, and at most one membership operation may
  be in flight per watchlist at a time.
- **Prevent deletion while a conflicting operation (rename or
  membership) is pending** against the same watchlist.
- **Use accessible inline two-step confirmation controls** for
  destructive actions (delete a watchlist, remove a membership) —
  Remove/Confirm-remove and Delete/Confirm-delete, each with a
  same-element Confirm transition (so keyboard focus is never lost)
  and an always-available Cancel.
- **Preserve React StrictMode compatibility.** `main.tsx` already
  wraps the app in `<StrictMode>`; the page's mounted-ref guard is
  written so StrictMode's development-mode double-invoked mount
  effect cannot permanently poison it (see Consequences, and the fix
  itself, below).

## Alternatives Considered

1. **React Router versus the existing local-navigation pattern** —
   rejected. The application has exactly three top-level views, no
   nested routes, no deep-linking requirement, and no URL-driven state
   anywhere. `AppShell`'s existing button-array pattern already solved
   "switch between N pages" correctly for two views; extending it to
   three required one array entry and one type-union member, not a
   new dependency or a rewrite of how navigation state is owned.
2. **React Query (or a similar server-state library) versus the
   existing hook-based fetching convention** — rejected. The
   `AbortController` + active-flag + derived-loading-state pattern
   `DashboardPage`/`ComparisonPage` already use handles everything the
   Watchlists view needs (stale-response protection, derived loading
   state) without introducing a caching layer, query-key design, or a
   new dependency to learn and maintain for a single page's needs.
3. **A separate `GET /watchlists/{id}` for the selected watchlist's
   detail, versus deriving it from the list response** — the list
   endpoint already eagerly loads every watchlist's full membership
   collection (see ADR 004), so a second request would duplicate data
   already in hand. Deriving it locally also sidesteps an entire class
   of "list and detail disagree" bugs a second, separately-timed fetch
   would introduce. Trade-off: every watchlist's full membership list
   is fetched up front even when only one is being viewed — accepted
   as fine at this project's scale (ADR 004: single local workspace),
   revisit only if that stops being true.
4. **Optimistic UI updates versus an authoritative refetch after every
   write** — rejected for V1. An authoritative refetch is simpler to
   reason about and impossible to get subtly wrong (no local
   reconciliation logic to keep in sync with seven different mutation
   shapes), at the cost of one extra round-trip per write and a
   briefly stale UI between a write's success and its refresh landing.
   Given the project's local, single-workspace scale, that cost was
   judged clearly worth the correctness and simplicity it buys.
5. **Local mutation state within each component versus page-owned
   mutation state** — rejected for the four reusable components. A
   component only knows about itself; `WatchlistsPage` is the only
   place that can see, for a given watchlist, whether a rename *and* a
   membership operation are both trying to run at once, which is
   exactly the cross-operation guard this feature needed (see ADR
   004's note that this was never attempted before — watchlists are
   the first write-capable feature in this frontend). Keeping draft
   text local to each component (see Decision, above) while keeping
   every pending/error flag in the page is a deliberate split, not an
   inconsistency.
6. **A modal confirmation versus an inline two-step confirm/cancel
   control** — rejected. The project has no modal/dialog pattern
   anywhere today and no component library; introducing one for two
   destructive actions would be new infrastructure for a problem an
   inline toggle already solves, consistent with ADR 001's general
   bias against adding infrastructure without a concrete need driving
   it.

## Consequences and Limitations

- **No additional frontend dependencies were introduced** — no router,
  no state-management or data-fetching library, no component library.
  Every decision above reuses an existing pattern, extended rather
  than replaced.
- **The V1 architecture is simple and maintainable**: one page owns
  all request lifecycle and mutation state; four components are pure,
  controlled, and reusable; one shared HTTP module backs two typed API
  clients.
- **Watchlists remain single-workspace, not user-specific** — there is
  no user concept anywhere in this application yet (ADR 004); every
  watchlist is visible to anyone who can reach the frontend.
- **A full browser reload returns to Dashboard.** `activeView` is
  in-memory `App.tsx` state with no persistence (no URL, no
  `localStorage`); reloading mid-session on the Watchlists view does
  not restore it.
- **The selected watchlist is not preserved across a reload**, for the
  same reason — `selectedWatchlistId` is `WatchlistsPage`'s own state,
  which is discarded and reinitialized on every fresh mount.
- **Full list refetches may become expensive at much larger scale.**
  Re-fetching every watchlist's full membership list after a single
  small write is simple and correct today, but would not scale
  indefinitely if the number of watchlists or memberships grew large;
  no evidence that this project is near that point exists yet.
- **Membership mutations are serialized per watchlist** — a deliberate
  V1 simplification (see ADR-level detail in the code's own
  `MembershipSlot` comment): at most one add-or-remove may be in
  flight per watchlist at a time, so a user cannot add one security
  while simultaneously removing a different one from the *same*
  watchlist. Two different watchlists remain fully independent.
- **External clients may still change data concurrently.** Nothing
  here prevents a second client (another browser tab, a direct API
  call) from modifying the same watchlist while this page has it
  open; the existing 404/409-triggered-refresh handling recovers from
  the resulting stale view, but there is no real-time sync or
  optimistic-locking mechanism.
- **A real StrictMode-related bug was found and fixed during this
  implementation**: the page's "is this component still mounted"
  ref was cleared by its cleanup function but never restored by the
  effect's own setup, so React 18 StrictMode's development-mode
  double-invoked mount effect left it permanently `false` after the
  very first mount — causing every mutation's success handling
  (clearing its pending flag, applying its refresh) to be silently
  skipped, even though the underlying write had actually succeeded.
  The fix sets the ref back to `true` in the effect's setup, not only
  via its initial value; this is now a dedicated, StrictMode-rendered
  regression test, not just a code comment.
- **Additional performance and navigation enhancements may be
  considered later** — e.g. persisting the active view or selected
  watchlist across a reload, or moving off full-list refetches — but
  none is justified by a concrete need today.
