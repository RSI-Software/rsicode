#!/usr/bin/env bash
# Agent context budget gate: no value in agentContextBudget.json grows past
# the base's. The hyprws Agent Context Budget workflow and `vp run fork:ci`
# both run this file. CI passes the PR's base commit and reads the checked-out
# merge; fork:ci passes the trunk and its head, and reads their merge, as CI will.
# ALLOW_INCREASE=true (the agent-context-increase label) accepts growth.
#
# Usage: bash scripts/fork-context-budget.sh <base-ref> [<head-ref>]
set -euo pipefail

base="${1:?usage: fork-context-budget.sh <base-ref> [<head-ref>]}"
head="${2:-}"
budget=apps/server/src/provider/agentContextBudget.json

base_sha=$(git rev-parse --verify --quiet "$base^{commit}") || {
  echo "::error::$base does not resolve; fetch it, then rerun."
  exit 1
}
if ! git cat-file -e "$base_sha:$budget" 2>/dev/null; then
  echo "$base has no agent context budget yet."
  exit 0
fi
if [ -n "$head" ]; then
  head_sha=$(git rev-parse --verify --quiet "$head^{commit}") || {
    echo "::error::$head does not resolve; fetch it, then rerun."
    exit 1
  }
  # CI judges a merge commit, so a head that does not merge cleanly is red.
  if ! merged=$(git merge-tree --write-tree --name-only "$base_sha" "$head_sha"); then
    printf '::error::%s does not merge cleanly with %s; rebase it.\n%s\n' "$head" "$base" "$merged"
    exit 1
  fi
  current=$(git show "${merged%%$'\n'*}:$budget")
else
  current=$(cat "$budget")
fi
grown=$(jq -rn --argjson base "$(git show "$base_sha:$budget")" --argjson current "$current" '
  $current | to_entries[]
  | select($base[.key] != null and .value > $base[.key])
  | "\(.key): \($base[.key]) -> \(.value) (+\(.value - $base[.key]))"
')
if [ -z "$grown" ]; then
  echo "Agent context is not larger than $base."
  exit 0
fi
printf 'Agent context grew compared to %s:\n%s\n' "$base" "$grown"
if [ "${ALLOW_INCREASE:-}" = "true" ]; then
  echo "Accepted by the agent-context-increase label."
  exit 0
fi
echo "::error file=$budget::Agent context grew compared to $base. Cut the added text and rerun the evals that cover it (evals/README.md), or ask a maintainer to add the agent-context-increase label."
exit 1
