#!/bin/sh
# Exercise the real file locks without competing with local builds.
set -eu
check=$(cd "$(dirname "$0")" && pwd)/check.sh
queue=$(mktemp -d)
export queue
trap 'touch "$queue/stop"; wait; rm -rf "$queue"' EXIT
mkdir "$queue/bin" "$queue/a" "$queue/b" "$queue/c"

stub() {
  printf '%s\n' '#!/bin/sh' "$2" >"$queue/bin/$1"
  chmod +x "$queue/bin/$1"
}

if [ "$(uname -s)" = Linux ]; then
  # Ubuntu CI has the same kernel locking primitive under a different CLI.
  stub lockf 'if [ "$1" = -k ]; then shift; exec flock "$@"; fi
    exec flock -n -E 75 "$4"'
  sh "$check" true
fi
stub uname 'echo Darwin'
stub getconf 'echo "$queue"'
stub iostat 'echo "90 0 0 0"'
stub sysctl 'echo 1'
stub taskpolicy 'test "$1" = -b && test "$GOMAXPROCS:$RAYON_NUM_THREADS" = 2:2 || exit 1
  if ( : >&8 ) 2>/dev/null || ( : >&9 ) 2>/dev/null; then exit 1; fi
  shift
  exec "$@"'
export PATH="$queue/bin:$PATH"

wait_for() {
  for _ in $(seq 1 100); do
    if [ -f "$queue/$1" ]; then return; fi
    sleep 0.1
  done
  echo "Timed out waiting for $1" >&2
  exit 1
}

job() {
  cd "$queue/$1"
  exec sh "$check" sh -c '
    touch "$queue/$1.started"
    until [ -f "$queue/$1.done" ] || [ -f "$queue/stop" ]; do sleep 0.1; done
  ' -- "$2"
}

job a first &
wait_for first.started
# On case-insensitive volumes, both spellings must take the same lock.
alias_dir=a
if [ -d "$queue/A" ]; then alias_dir=A; fi
job "$alias_dir" same &
job b second &
wait_for second.started
job c third &
sleep 1
test ! -f "$queue/same.started"
test ! -f "$queue/third.started"
touch "$queue/second.done"
wait_for third.started
test ! -f "$queue/same.started"
touch "$queue/first.done"
wait_for same.started
touch "$queue/same.done" "$queue/third.done"
wait

# EX_TEMPFAIL from the tool must never cause a second invocation.
status=0
sh "$check" sh -c 'test ! -f "$queue/calls" || exit 1; touch "$queue/calls"; exit 75' || status=$?
test "$status" -eq 75
test -f "$queue/calls"

# Low CPU headroom, then memory pressure, then a safe start.
stub iostat 'if [ -f "$queue/retry" ]; then echo "40 0 0 0"; else echo "39 0 0 0"; fi'
stub sysctl 'if [ "$(cat "$queue/retry" 2>/dev/null)" = x ]; then echo 2; else echo 1; fi'
stub sleep 'test "$1" = 15 || exit 1
  test "$(cat "$queue/retry" 2>/dev/null)" != xx || exit 1
  printf x >>"$queue/retry"'
sh "$check" true
test "$(cat "$queue/retry")" = xx

# A fatal lock error must stop the check, not try the other slot or run the tool.
stub lockf 'if [ "$1" = -k ]; then shift 2; exec "$@"; fi
  exit 64'
status=0
sh "$check" touch "$queue/unlocked" || status=$?
test "$status" -eq 64
test ! -f "$queue/unlocked"
