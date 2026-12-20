# Discover OpenCode project skills

Target [ahnafyy/skills-evals at 135f53c](https://github.com/ahnafyy/skills-evals/tree/135f53cf144cbe24fd3206ca5c275a290a601b6a). The walker skips .opencode before classify can inspect SKILL.md. This patch adds the directory to the existing allowlist and tests discovery, unrelated hidden folders and explicit exclusions. The new test failed on the original revision and all 56 tests passed with the patch.

From a clean checkout at that revision, run the following with the absolute patch path.

```sh
git apply --check /path/to/skills-evals-opencode.patch
git apply /path/to/skills-evals-opencode.patch
npm test
```

Submitted as [upstream PR #1](https://github.com/ahnafyy/skills-evals/pull/1). The installed dependency is unchanged. See LICENSE.skills-evals.
