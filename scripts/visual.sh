#!/bin/sh
# The visual spec on this machine, for the platform's own baselines (`-darwin` on a Mac, `-linux` on Linux).
#
#   sh scripts/visual.sh check             compare this platform's baselines (the default)
#   sh scripts/visual.sh update            rewrite them
#   sh scripts/visual.sh fresh             list those that differ from this run's pictures by any amount, worst first
#
# `check` passes a very pale or very small change, so a baseline can go stale unseen. `fresh` finds those: it takes every
# picture again into apps/desktop/test-results-visual/pictures and leaves the baselines alone.
#
# Native only.
#
# Look at each PNG that changed, then commit them. Run `pnpm build` first (the spec drives the built app). On Linux with no
# display it runs on a virtual display (scripts/e2e-headless.sh). On a Mac the native run is background-only, like all e2e.
set -eu
cd "$(dirname "$0")/.."

mode=${1:-check}
case $mode in
  check | update | fresh) ;;
  *)
    echo "usage: sh scripts/visual.sh [check|update|fresh]" >&2
    exit 1
    ;;
esac

platform=darwin
if [ "$(uname -s)" = Linux ]; then platform=linux; fi

run="pnpm --filter @agent-board/desktop test:visual"
# Only `fresh` has a folder of its own: one left in the shell must not stand in for the baselines.
unset AGENT_BOARD_VISUAL_PICTURES
if [ "$mode" = update ]; then
  run="$run --update-snapshots"
  # Regenerate from nothing, so a baseline for a shot that no longer exists is removed.
  rm -f apps/desktop/e2e/visual.spec.ts-snapshots/*-visual-"$platform".png
fi
if [ "$mode" = fresh ]; then
  # playwright.config.ts reads this, in Playwright's workers too: scrubPlaywrightEnv in fake-harness's board-guard.ts keeps it.
  export AGENT_BOARD_VISUAL_PICTURES="$PWD/apps/desktop/test-results-visual/pictures"
  # From nothing, so every picture is missing and is taken, and none of an earlier run's is listed as this one's.
  rm -rf "$AGENT_BOARD_VISUAL_PICTURES"
  # Not `all`, which would write over the baselines if a worker ever missed the folder above.
  run="$run --update-snapshots=missing --output test-results-visual"
fi
if [ "$platform" = linux ] && [ -z "${DISPLAY:-}" ]; then run="sh scripts/e2e-headless.sh $run"; fi
status=0
$run || status=$?
# A test that fails still leaves the other pictures to compare.
if [ "$mode" = fresh ]; then node scripts/stale-baselines/main.ts "$AGENT_BOARD_VISUAL_PICTURES"; fi
exit "$status"
