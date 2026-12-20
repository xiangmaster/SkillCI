#!/usr/bin/env bash
set -euo pipefail
# Run from the root with GitHub CLI authenticated. Read manifests as data only.
node --input-type=module -e '
import {revisions} from "./src/history.ts"
for (const [repo,base,head] of revisions) for (const ref of [base,head]) console.log(repo,ref)
' | while read -r repo ref; do
  dir=".skillci/revisions/$ref"
  mkdir -p "$dir"
  gh api "repos/$repo/tarball/$ref" | tar -xz -C "$dir" --strip-components 1 '*/skills/*/SKILL.md' '*/LICENSE*'
  gh api "repos/$repo/git/trees/$ref?recursive=1" --jq '{truncated:.truncated,files:[.tree[]|select(.type=="blob" and .mode!="120000")|[.path,.sha]]}' > "$dir/tree.json"
done
node src/history.ts
