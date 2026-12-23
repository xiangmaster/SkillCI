# Discover OpenCode project skills

Target [ahnafyy/skills-evals at 135f53c](https://github.com/ahnafyy/skills-evals/tree/135f53cf144cbe24fd3206ca5c275a290a601b6a). The walker skips .opencode before classify can inspect SKILL.md. This patch adds the directory to the existing allowlist and tests discovery, unrelated hidden folders and explicit exclusions. The new test failed on the original revision and all 56 tests passed with the patch.

From a clean checkout at that revision, run the following with the absolute patch path.

```sh
git apply --check /path/to/skills-evals-opencode.patch
git apply /path/to/skills-evals-opencode.patch
npm test
```

Submitted as [upstream PR #1](https://github.com/ahnafyy/skills-evals/pull/1). The installed dependency is unchanged. See LICENSE.skills-evals.

## Routing regressions

Both patches target the same upstream revision independently. Apply each in a clean checkout, then run `npm test` and `npm run evals`.

| Upstream review | Reproduction | Local verification |
| --- | --- | --- |
| [#2](https://github.com/ahnafyy/skills-evals/pull/2) · [patch](skills-evals-owner.patch) | A tied negative owner could pass based on catalog order alone. Check both orders and a strict win. | 56 tests, 7 trigger checks |
| [#3](https://github.com/ahnafyy/skills-evals/pull/3) · [patch](skills-evals-folded.patch) | A folded description lost its routing terms. Indented text could also change the skill name. | 58 tests, 7 trigger checks |

The links track upstream review. SkillCI continues to use the pinned dependency and its own YAML parser.
