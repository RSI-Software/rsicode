#!/usr/bin/env bash
# The agent job's two ends of a fork sync: start the driver, and hand its marker to rsibot.
# `.rsi/workflows/fork-sync.yaml` mounts this one file from trunk, so it imports nothing beside it.
set -euo pipefail

usage='usage: fork-sync-job.sh run [<fork:sync args>] | hand-off [--trial <name>] <summary>'
die() {
  echo "fork-sync-job: $1" >&2
  exit 1
}

# The kept worktree shares the main checkout's git dir; the job's HEAD and state live in the latter.
root=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
cd "$root"

case "${1:-}" in
run)
  shift
  # The sandbox installs the checkout on its first `node`; the driver then calls the job's `vp` by name.
  [ -x node_modules/.bin/vp ] || node --version >/dev/null
  mkdir -p /tmp/fork-bin
  ln -sf "$root/node_modules/.bin/vp" /tmp/fork-bin/vp
  PATH=/tmp/fork-bin:$PATH exec vp run fork:sync "$@"
  ;;
hand-off)
  shift
  state=.t3/fork-sync ref=refs/fork-sync/resolution trial=
  if [ "${1:-}" = --trial ]; then
    trial=${2:?$usage}
    state=$state/trial/$trial ref=refs/fork-sync/trial/$trial/resolution
    shift 2
  fi
  summary=${1:?$usage}
  marker=$(git rev-parse --verify --quiet "$ref^{commit}") || die "no marker at $ref; run the sync first"
  tag=$(git show -s --format='%(trailers:key=Fork-Sync-Tag,valueonly)' "$marker" | head -n 1)
  [ -n "$tag" ] || die "$ref holds no fork-sync marker"
  base=$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}") || die "tag $tag is not fetched"
  # A failed run keeps the last marker. The kept worktree's tip proves it current; its report only once that is gone.
  if [ -e "$state/worktree" ]; then
    want=$(git rev-parse "$marker^") have=$(git -C "$state/worktree" rev-parse HEAD)
  else
    want=$marker
    have=$(node -p 'JSON.parse(fs.readFileSync(process.argv[1], "utf8")).marker?.commit ?? ""' "$state/$tag.json" 2>/dev/null || true)
  fi
  if [ "$have" != "$want" ]; then
    die "the $tag marker is older than this run; rerun the sync before the hand-off"
  fi
  git update-ref --no-deref HEAD "$marker"
  # A trial's fix job submits no `type`: it runs outside the saved workflow.
  node -p 'const [trial, summary, base] = process.argv.slice(1);
    JSON.stringify({ ...(trial ? {} : { type: "branch" }), outcome: "committed", summary, prerequisites: [base] })' \
    "$trial" "$summary" "$base"
  ;;
*) die "$usage" ;;
esac
