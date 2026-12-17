#!/usr/bin/env bash
# Starts the local stack (scripts/dev-local-stack.sh) with obviously fake vendor keys in a VENDOR_KEYS_FILE of its own and
# checks that the keys reach the engine's environment alone: the engine process holds MASSIVE_API_KEY and TRADERMADE_API_KEY,
# while the console's processes and the stack's own shell hold neither, and no file in the stack's work directory holds a
# key's value. macOS shows no environment for a process that renames itself, as Next.js's server does, so the check reads
# every process of the console's process group that shows one, which includes the `next` process the stack starts and the
# server inherits its environment from. It runs on config/anvil.toml's genesis, whose markets are crypto alone, so the node opens no
# vendor connection and nothing reaches a vendor. It prints variable names, never their values.
#
# The stack runs on its own ports (default 18545, 18080, 13000, 19464 and 28846; ANVIL_PORT, API_PORT, CONSOLE_PORT,
# METRICS_PORT and ACCESS_SOURCE_PORT move them) and on its own info file, so it never meets a stack already running on the
# defaults. It needs what the stack needs and `lsof`, builds the node (set CARGO_CMD to prefix Cargo, for example with a
# build-slot wrapper), and takes a few minutes, longer while a build slot is taken (it waits up to an hour). ENGINE_DIR
# names the engine checkout.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
export GENESIS_FILE=config/anvil.toml
export ANVIL_PORT="${ANVIL_PORT:-18545}" API_PORT="${API_PORT:-18080}" CONSOLE_PORT="${CONSOLE_PORT:-13000}"
export METRICS_PORT="${METRICS_PORT:-19464}" ACCESS_SOURCE_PORT="${ACCESS_SOURCE_PORT:-28846}"
work="$(mktemp -d "${TMPDIR:-/tmp}/check-stack-vendor-env.XXXXXX")"
export STACK_INFO_FILE="$work/info.json" VENDOR_KEYS_FILE="$work/vendor-keys.env"
# Obviously fake, in the forms the stack reads: exported and quoted, and bare.
massive_value="fake-massive-key-for-a-local-check"
tradermade_value="fake-tradermade-key-for-a-local-check"
printf '%s\n' "export MASSIVE_API_KEY=\"$massive_value\"" "TRADERMADE_API_KEY=$tradermade_value" >"$VENDOR_KEYS_FILE"
stack_pid=""
die() {
  echo "FAIL: $*" >&2
  [[ ! -f "$work/stack.log" ]] || { echo "--- the last lines of the stack's output ---" >&2; tail -n 30 "$work/stack.log" >&2; }
  exit 1
}
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$stack_pid" ]] && kill -0 "$stack_pid" 2>/dev/null; then
    # The stack leads its own process group and stops everything it started on TERM (up to 50 s); give it that and more.
    kill -TERM -- "-$stack_pid" 2>/dev/null || true
    for _ in $(seq 1 350); do kill -0 "$stack_pid" 2>/dev/null || break; sleep 0.2; done
    kill -KILL -- "-$stack_pid" 2>/dev/null || true
    wait "$stack_pid" 2>/dev/null || true
  fi
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "==> Start the stack with fake vendor keys on $GENESIS_FILE (API port $API_PORT)"
python3 -c 'import os, sys; os.setpgid(0, 0); os.execv(sys.argv[1], sys.argv[1:])' "$root/scripts/dev-local-stack.sh" \
  >"$work/stack.log" 2>&1 &
stack_pid=$!
# The stack writes its info file once the console answers.
for _ in $(seq 1 3600); do
  [[ -f "$STACK_INFO_FILE" ]] && break
  kill -0 "$stack_pid" 2>/dev/null || die "the stack exited before it was up"
  sleep 1
done
[[ -f "$STACK_INFO_FILE" ]] || die "the stack was not up within an hour"

# The vendor variables process `$1`'s environment holds, by name, or `unreadable` when its environment cannot be read (macOS
# shows no platform binary's): Linux keeps the environment in /proc, and macOS's `ps -E` prints it after the command.
vendor_names_of() {
  local environment
  if [[ -r "/proc/$1/environ" ]]; then
    environment="$(tr '\0' '\n' <"/proc/$1/environ")"
  else
    environment="$(ps -E -ww -o command= -p "$1" | tr ' ' '\n')"
  fi
  grep -q '^PATH=' <<<"$environment" || { echo unreadable; return; }
  { grep -oE '^(MASSIVE_API_KEY|TRADERMADE_API_KEY)=' <<<"$environment" || true; } | tr -d = | sort -u | paste -sd ' ' -
}
# The process listening on loopback port `$1`.
listener() { lsof -nP -tiTCP:"$1" -sTCP:LISTEN | head -n 1; }

echo "==> Check where the vendor keys are"
engine_pid="$(listener "$API_PORT")"
console_pid="$(listener "$CONSOLE_PORT")"
[[ -n "$engine_pid" && -n "$console_pid" ]] || die "no process listens on the API port $API_PORT or the console port $CONSOLE_PORT"
[[ "$(vendor_names_of "$engine_pid")" == "MASSIVE_API_KEY TRADERMADE_API_KEY" ]] ||
  die "the engine's environment holds \"$(vendor_names_of "$engine_pid")\", not both vendor keys"
# The console inherits the stack's shell's environment; macOS shows none for its own bash, so it is read only where shown.
stack_names="$(vendor_names_of "$stack_pid")"
[[ -z "$stack_names" || "$stack_names" == unreadable ]] || die "the stack's shell holds $stack_names"
console_group="$(ps -o pgid= -p "$console_pid" | tr -d ' ')"
shown=0
for pid in $(ps -A -o pid=,pgid= | awk -v group="$console_group" '$2 == group {print $1}'); do
  names="$(vendor_names_of "$pid")"
  [[ "$names" != unreadable ]] || continue
  shown=$((shown + 1))
  [[ -z "$names" ]] || die "the console's process $pid ($(ps -o comm= -p "$pid")) holds $names"
done
((shown > 0)) || die "no process of the console's process group shows its environment"
work_dir="$(jq -er .workDir "$STACK_INFO_FILE")"
if grep -rlF -e "$massive_value" -e "$tradermade_value" "$work_dir" >/dev/null 2>&1; then
  die "a file in the stack's work directory holds a vendor key's value"
fi
grep -q 'Vendor feeds       Massive and TraderMade' "$work/stack.log" || die "the stack's summary does not name both vendors"
echo "PASS: the engine's environment holds both vendor keys; the console's $shown processes that show theirs and the work directory hold none"
