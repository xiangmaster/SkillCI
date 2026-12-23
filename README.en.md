# SkillCI

Run `npm ci` and `node plugin/install.mjs examples/triage`, then open OpenCode in `examples/triage` and run `/skillci demo` followed by `/skillci diagnose`. The host chat may incur model charges. Run `node plugin/verify.mjs` from the repository root for an entirely scripted local provider. [Plugin guide](plugin/README.md) · [Upstream fixes](patches/README.md)

A local regression workbench for OpenCode skills. Compare skill loading, tool calls, outputs and file changes across revisions.

Run `npm run skillci -- findings` to inspect 96 additional real executions. All outputs passed, while restoring only the description recovered routing from 11/32 to 32/32. These are synthetic mutations. See [diagnosis and SQLite checkpoints](docs/DIAGNOSIS.md).

Use Node.js 24.5+ and run `npm ci`, then `npm run dev`. Open http://127.0.0.1:4317. The Studio interface is in Chinese. For live execution install OpenCode 1.19.0 and configure a supported provider. Only run trusted skills locally.

- Open public/experiment.html directly to inspect 16 real execution pairs. All outputs passed, yet the candidate missed four required skill loads.
- Run `npm run bench` to replay the recorded samples offline. The combined strategy retained 194,263 of 451,783 tokens on one constructed change. This estimate includes the calibration batch. The separate BM25 dataset has 210 authored queries across 30 public skill descriptions.
- Run `npm test` and `npm run build` for local verification. With OpenCode installed, `npm run verify:stage3` uses a local fixture.
- Run `npm run skillci -- check PATH` for manifest checks. For Git comparisons use `npm run skillci -- diff --base main --head HEAD` with both commits available.
- The composite action in action.yml runs static checks with a checked-out candidate and both commits available. Use a trusted action revision, read-only permissions and no secrets. The bundled workflow also tests the Docker runner with scripted responses.

See docs/BENCHMARK.md for methods, bench/ for data and notices, and patches/ for the upstream patch. SkillCI is available under the MIT license. See LICENSE.
