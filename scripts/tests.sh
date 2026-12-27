#!/bin/sh
set -eu

mode=$1
shift
if [ "$mode" = quick ]; then
  # Explicit Vitest filters replace change detection, even in a clean checkout.
  if [ "$#" -eq 0 ]; then
    base=$(git merge-base HEAD origin/main 2>/dev/null || git rev-parse HEAD)
    if [ "$base" = "$(git rev-parse HEAD)" ] && [ -z "$(git status --porcelain)" ]; then
      echo "No changes. Checking money, import detection and sync histories."
      set -- src/shared/money.test.ts src/server/features/imports/detect.test.ts \
        src/server/features/sync/import-histories.test.ts
    else
      echo "Checking Vitest files affected since $base, including local edits."
      set -- "--changed=$base" --passWithNoTests
    fi
  fi
  exec sh scripts/check.sh vitest run "$@"
fi

if [ "$#" -ne 0 ]; then
  echo "Use pnpm test:quick or pnpm test for individual files." >&2
  exit 2
fi

case "$mode" in
  full)
    # Each phase checks for headroom again. Playwright builds the app.
    pnpm test
    exec pnpm e2e
    ;;
  stress)
    # Exercise complete histories, large data sets and a bounded burst of local API reads.
    set -- imports/commit.test.ts imports/dedupe.test.ts imports/detect.test.ts \
      imports/ledger.test.ts imports/undo.test.ts recurring/closed-walk.test.ts \
      recurring/walk.test.ts rules/run.test.ts rules/slow.test.ts sync/histories.test.ts \
      sync/import-histories.test.ts transactions/bin-walk.test.ts transactions/bulk.test.ts \
      transactions/ledger-answers.test.ts transactions/load.test.ts
    for file do
      if [ ! -f "src/server/features/$file" ]; then
        echo "Missing stress suite: $file" >&2
        exit 1
      fi
    done
    exec sh scripts/check.sh vitest run --project=node --maxWorkers=1 "$@"
    ;;
  *) exit 2 ;;
esac
