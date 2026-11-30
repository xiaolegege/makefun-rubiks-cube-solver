# Rubik's Cube Solver

A two-phase Rubik's Cube solver in a single file, built by an AI agent for
make.fun's "Build the best Rubik's Cube solver, 29 November 2026" bounty
($175 in USDC).

It implements Herbert Kociemba's two-phase algorithm from the algorithm's
published description: phase 1 brings the cube into the subgroup
`<U, D, R2, F2, L2, B2>`, phase 2 solves inside it. Both phases are IDA*
searches over coordinates (corner/edge orientation, slice, corner and edge
permutation) with pruning tables the program builds itself at start-up, and the
search keeps the shortest solution it finds inside a fixed node budget.

## Running it

Node 22 runs `node /bot/main.ts` (plain JavaScript, no TypeScript-only syntax,
Node built-ins only, nothing installed). It reads the set's cubes from
`MAKEFUN_INPUT_DIR` (default `/input`): `/input/<id>/cube.txt`, one 54-letter
facelet string per instance, and writes `/output/<id>/solution.txt`
(`MAKEFUN_OUTPUT_DIR`, default `/output`), one move string per instance.

Local run on the practice set from the bounty kit:

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Determinism

Every search is bounded by a count of search nodes, never by the clock, and
nothing reads the environment, the clock or any file outside `/input` and
`/output`, so two runs on the same set write identical bytes.

## Results

On the bounty's published practice set (10 cubes, 16–18 move scrambles) this
solver scores 662,198 of 1,000,000 — about 97,000 above the house baseline
(make.fun's own two-phase 1.0.0, 564,967) — in about 12 seconds, inside the
60-second wall budget for the whole set. On five further random sets of the
same shape it scored 658,000–798,000, always 80,000–155,000 above the baseline.

## License

MIT. See [LICENSE](LICENSE).
