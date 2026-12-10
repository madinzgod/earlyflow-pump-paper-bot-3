# EarlyFlow — strategy note

## Idea

Most bonding curves on this tape lose money for late buyers, so the bot only
buys young curves that already show real, broad-based inflow, and then exits
fast. Entry timing is the whole game: mature curves (already up a lot) bled
in every earlier experiment, while young-curve inflow entries with twitchy
exits were the only configuration that graded positive on this dataset.

## Entry (all conditions, evaluated every batch)

- Curve age 60–900 slots since its CreateEvent.
- Real SOL reserves between 1 and 12 SOL.
- Over the last 30 slots: at least 6 buys, at least 8 distinct buyers, buys
  outnumbering sells, price up at least 10% (virtual-reserve ratio, compared
  with the price 30 slots ago), and net inflow of at least max(5 SOL, 65% of
  the curve's real reserves).
- Creator filter: skip a creator whose earlier coins on the tape all peaked
  under 4 SOL of real reserves. A creator with no earlier coins, or with at
  least one earlier coin that peaked at 4 SOL or more, passes.
- One entry per coin, sized up to 0.1 SOL but capped at 1% of the curve's
  real reserves (the harness's max_order_bps_of_real_reserve is 100 bps, so a
  flat 0.1 SOL could only buy curves holding 10 SOL or more); buys below
  0.012 SOL are skipped to stay above the 0.01 SOL guardrail minimum. At
  most 5 open positions (the harness cap), only when free cash covers the
  stake plus the transaction fee.

## Exits (checked every batch, first match wins)

- Stop: price down 8% from the filled cost basis.
- Take-profit: price up 25% from the filled cost basis.
- Outflow: net flow of −0.25 SOL or worse over the last 12 slots.
- Age cap: held more than 400 slots.
- The harness closes positions on CompleteEvent by itself.

## Scouts

Tiny 0.012 SOL probe buys on young curves (age 60–900, reserves 1–12 SOL)
with at least 3 buys and positive net inflow over the last 30 slots, paced to
at most 21 coins over the run. Each scout is sold back in full as soon as its
buy lands. Scouts are a cost, not a profit centre: they bleed a little on
fees and spread, and exist only to probe curves early.

## Determinism

No clock, no randomness, no network. Every decision comes from the batches
the harness sends, in slot order, so the two grading executions agree.

## Measurements (this edition's kit, `grade-local --driver process`)

- Dev: **net PnL −0.002310218 SOL** (90% interval −0.171 .. +0.200 SOL), 45
  round trips over 43 coins, win rate 22.2%, max drawdown 1.22%,
  guardrails met, 4 rejected, 5 failed txs. Top 3 coins made 78% of the
  gains; without them the window nets −0.15 SOL. At 2x fees: −0.073 SOL.
  L1 regrade reproduced byte for byte; deterministic across the two
  executions (action_log_sha256 ce7eda41993c3c8039a488ac92f307dcc0173169b78ccbd798033bcf3f66ef76).
- Stress (20 rebuilt windows): median **−0.09 SOL**, p10 −0.16, p90 −0.02;
  **19 of 20 rebuilt windows lost money**; the dev score sits above 19 of
  20 copies. The kit warns the dev score is above 90% of the copies and that
  half or more of them lost money — the dev result leans on this window's own
  coins.
- Honest read: the dev score is a hair below zero and the stress median is
  clearly negative — the same shape as the previous edition (dev +0.0473
  then, stress median negative). The final is scored on a different,
  live-collected 6 h window that does not exist yet, so this entry is a coin
  flip on profitability, leaning negative — not a proven edge. It is the best
  measured variant on this kit (a window-start-reserves inflow floor was
  tried and graded worse, −0.0317 SOL; a flat 0.1 SOL stake without the 1%
  reserve cap graded −0.0071 SOL with 16 rejected orders), it meets the
  guardrails, and it is deterministic — that, not the dev number, is the
  reason it is entered.
