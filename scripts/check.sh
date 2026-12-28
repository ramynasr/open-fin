#!/bin/sh
# Called once at the boundary of each check. Nested steps run their tools directly.
set -eu
if [ "$(uname -s)" != Darwin ]; then
  exec "$@"
fi

# Builds, route generation and browser tests share outputs within a checkout.
# Wait for that checkout before taking a slot from the other worktrees.
temp=$(getconf DARWIN_USER_TEMP_DIR)
if [ "$1" != --in-checkout ]; then
  # The shell builtin can preserve alternate capitalization of the same path.
  checkout=$(/bin/pwd -P | cksum | awk '{print $1}')
  echo "Queuing $1 (one per checkout, two per Mac user)." >&2
  exec lockf -k "${temp:?}/simplyopen-checkout-$checkout.lock" sh "$0" --in-checkout "$@"
fi
shift

# Older checkouts still use the first lock. Probe both without blocking so either
# can wake the queue. A blocking descriptor lock can spin on macOS.
try_slot() {
  lockf -s -t 0 "$1" && return 0
  status=$?
  [ "$status" -eq 75 ] || exit "$status" # EX_TEMPFAIL means busy
  return 1
}
exec 8>>"${temp:?}/simplyopen-check.lock" 9>>"$temp/simplyopen-check-2.lock"
until try_slot 8 || try_slot 9; do
  sleep 1
done

# Leave room for the workers as well as the services already running. iostat's first
# line of numbers covers time since boot, the second covers the last second.
while true; do
  sample=$(iostat -c 2 -w 1)
  idle=$(printf '%s\n' "$sample" | awk 'END {print $(NF-3)}')
  pressure=$(sysctl -n kern.memorystatus_vm_pressure_level)
  if [ "$idle" -ge 40 ] && [ "$pressure" = 1 ]; then
    break
  fi
  echo "Waiting for 40% idle CPU and normal memory pressure (idle $idle%, pressure $pressure). Retrying in 15s." >&2
  sleep 15
done

# Bound the native thread pools used by the compiler and bundler as well.
export GOMAXPROCS=2 RAYON_NUM_THREADS=2
# Keep the lock in this shell. A tool may close inherited descriptors or leave
# a background child running. Its exit status (including 75) passes through once.
taskpolicy -b "$@" 8>&- 9>&-
