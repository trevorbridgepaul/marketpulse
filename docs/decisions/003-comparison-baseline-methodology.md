# 003. Shared-Baseline Cumulative Return for Multi-Security Comparison

## Status

Accepted

## Context

The multi-security comparison page lets a user select 2–5 registered
securities and a date range and see them plotted together. Absolute
closing prices are not directly comparable across securities — a $900
stock and a $20 stock cannot be read side by side on one price axis in
any way that says anything about relative performance. Some normalized
basis was needed before `ComparisonChart` could plot more than one
security meaningfully.

## Decision

Normalize every included security to its **cumulative percentage
return since a single shared baseline date**, computed client-side in
`frontend/src/lib/comparisonReturns.ts`:

- The baseline date is the **earliest session date present in every
  included security's bars** (securities with zero bars in range are
  excluded up front, not counted toward finding this date). It is
  computed once per comparison, from the actual data, never assumed or
  configured.
- Every included security's return series is computed against its
  own closing price **on that one shared date** — never a different
  baseline date per security. This is what makes the comparison fair:
  two series starting at different dates would make "performed better
  since when?" ambiguous.
- Every included series' first point is therefore exactly `0.00`% on
  the baseline date, by construction.
- A security's series only contains the dates it actually has a bar
  for, on or after the baseline date. No date is fabricated or
  forward-filled to paper over a gap in one security's data.
- At least **two** securities must end up with a usable, normalized
  series, or no comparison is produced at all (see `ComparisonResult`'s
  `'insufficient-data'` status) — there is nothing to compare against
  with only one.
- All arithmetic reuses the existing scaled `bigint` fixed-point
  helpers (`frontend/src/lib/decimal.ts`), never `Number`/`parseFloat`
  on a price string, consistent with `performanceMetrics.ts`.
- The comparison uses **raw, unadjusted closing prices** — the same
  prices the rest of the application stores and serves (see
  [ADR 002](002-market-data-schema.md)). It is a price return, not a
  total return: dividends and other distributions are not reflected.

## Alternatives Considered

- **Per-security baseline (each security normalized against its own
  first bar in range)** — rejected: produces a chart where every line
  starts at 0% regardless of whether the securities actually have
  overlapping history, silently implying a comparison that isn't
  fair when their data coverage differs.
- **Normalize against the overall earliest date across all selected
  securities, forward-filling any security missing a bar on that
  date** — rejected: fabricates a price point for data that was never
  observed, and the application's existing conventions (see
  `performanceMetrics.ts` and ADR 002's raw-only policy) treat
  inventing a value as worse than reporting a gap honestly.
- **Absolute price axis with a secondary/log scale** — rejected: still
  doesn't answer "which performed better," the actual question a
  comparison view exists to answer; percentage return does.
- **Total return (dividend-adjusted)** — rejected: the schema stores
  only raw, unadjusted prices (ADR 002); computing a true total return
  would require corporate-actions data this application does not
  ingest. Deferred until that data exists.

## Consequences

- No comparison is possible for a selection with no session date
  common to every included security (`'insufficient-overlap'`) — this
  is reported to the user rather than silently showing a partial or
  misleading chart.
- A wider date range does not always produce a longer comparable
  series: the shared baseline is bounded by whichever selected
  security's history starts latest, so the effective comparable window
  can be shorter than the requested range.
- Adding total-return support later is additive, not a breaking
  change to this methodology: it would require a corporate-actions
  data source and a separate adjusted-return computation, not a
  change to how the shared baseline itself is chosen.
