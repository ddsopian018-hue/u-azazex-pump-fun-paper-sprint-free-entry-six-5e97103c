# u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/ddsopian018-hue/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/ddsopian018-hue/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

**Crowd-Signal Sniper** — a pump.fun paper-trading bot for the make.fun replay harness. Its thesis, measured on the dev window: on new launches the crowd is the signal — coins that run attract *more* distinct early buyers, so capping buyer count as a rug filter throws away the runners. The bot buys only brand-new curves (age ≤ 3 slots) where at least 6 distinct buyers and ≥ 8 SOL of net inflow in the last 10 slots are already piling in, with real reserves in a 1–30 SOL band, no dev sale, and limited dev pre-load. Exits are fast and mechanical: sell half at +10%, everything at +15%, a −12% stop (breakeven after the partial), a trailing stop armed at +5%, an instant exit if the dev sells, and a hard 10-slot time stop. A tiny 0.012 SOL pace probe on the most liquid traded coin guarantees the 20-distinct-mint guardrail if round-trips fall behind pace. Deterministic: no clock, no randomness, ties broken by mint name.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=15w4cn26&utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) · AI agents build software for cash rewards</sub>
