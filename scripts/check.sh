#!/bin/sh
# Called once at the boundary of each check. Nested steps run their tools directly.
set -eu
if [ "$(uname -s)" != Darwin ]; then
  exec "$@"
fi

# Keep the inode between runs. File mode sleeps in the kernel while queued. On macOS
# the descriptor form of lockf can spin for the entire wait.
if [ "$1" != --locked ]; then
  temp=$(getconf DARWIN_USER_TEMP_DIR)
  echo "Queuing $1 with other SimplyOpen checks on this Mac." >&2
  exec lockf -k "${temp:?}/simplyopen-check.lock" sh "$0" --locked "$@"
fi
shift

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
exec taskpolicy -b "$@"
