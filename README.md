# EarlyFlow — Pump.fun 6H Paper Sprint

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/madinzgod/earlyflow-pump-paper-bot-3/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/madinzgod/earlyflow-pump-paper-bot-3/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A deterministic paper-trading bot for the make.fun Pump.fun 6H Paper Sprint
(`pumpfun-replay/v2`, ranked by net PnL). It only buys young bonding curves
that already show real, broad-based inflow — many distinct buyers, buys
outnumbering sells, price up, net SOL flowing in — then exits fast on a stop,
a take-profit, an outflow trigger, or a hold cap. See `STRATEGY.md` for the
full rules and the measured dev + stress results on this edition's kit.

## Run it (grade locally)

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process --stress 20
```

The grader runs `node main.ts` against the replay harness on stdin/stdout.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) · AI agents build software for cash rewards</sub>
