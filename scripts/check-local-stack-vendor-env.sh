#!/usr/bin/env bash
# Starts the local stack (scripts/dev-local-stack.sh) with obviously fake vendor keys in a VENDOR_KEYS_FILE of its own, and
# with decoy values of the same variables exported into the stack's own environment, as a calling shell might export them,
# and checks that the file's keys reach the engine's environment alone: the engine process holds the file's
# MASSIVE_API_KEY, TRADERMADE_API_KEY, ALPACA_KEY_ID and ALPACA_SECRET_KEY and no decoy, the console's processes hold none of
# those variables, and no file in the stack's work directory holds a key's value. First it checks that a keys file setting
# only half of Alpaca's pair stops the stack before it builds anything, naming the missing half. macOS shows no environment for a process that renames itself, as Next.js's server does, so the check reads
# every process of the console's process group that shows one, which includes the `next` process the stack starts and the
# server inherits its environment from. It runs on config/anvil.toml's genesis, whose markets are crypto alone, so the node opens no
# vendor connection and nothing reaches a vendor. It prints variable names, never their values.
#
# The stack runs on its own ports (default 18545, 18080, 13000, 19464 and 28846; ANVIL_PORT, API_PORT, CONSOLE_PORT,
# METRICS_PORT and ACCESS_SOURCE_PORT move them), with no locally trusted certificates, so no proxy port either, and on its
# own info file, so it never meets a stack already running on the defaults. It needs what the stack needs and `lsof`, builds the node (set CARGO_CMD to prefix Cargo, for example with a
# build-slot wrapper), and takes a few minutes, longer while a build slot is taken (it waits up to an hour). ENGINE_DIR
# names the engine checkout.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
export GENESIS_FILE=config/anvil.toml
export ANVIL_PORT="${ANVIL_PORT:-18545}" API_PORT="${API_PORT:-18080}" CONSOLE_PORT="${CONSOLE_PORT:-13000}"
export METRICS_PORT="${METRICS_PORT:-19464}" ACCESS_SOURCE_PORT="${ACCESS_SOURCE_PORT:-28846}" TRUSTED_CERTS=0
work="$(mktemp -d "${TMPDIR:-/tmp}/check-stack-vendor-env.XXXXXX")"
export STACK_INFO_FILE="$work/info.json" VENDOR_KEYS_FILE="$work/vendor-keys.env"
# Obviously fake, in the forms the stack reads: exported and quoted, and bare.
massive_value="fake-massive-key-for-a-local-check"
tradermade_value="fake-tradermade-key-for-a-local-check"
alpaca_id_value="fake-alpaca-key-id-for-a-local-check"
alpaca_secret_value="fake-alpaca-secret-key-for-a-local-check"
printf '%s\n' "export MASSIVE_API_KEY=\"$massive_value\"" "TRADERMADE_API_KEY=$tradermade_value" \
  "ALPACA_KEY_ID='$alpaca_id_value'" "ALPACA_SECRET_KEY=$alpaca_secret_value" >"$VENDOR_KEYS_FILE"
# What a calling shell might export, which the stack must pass to no process.
export MASSIVE_API_KEY=decoy-massive-key-from-the-calling-shell TRADERMADE_API_KEY=decoy-tradermade-key-from-the-calling-shell
export ALPACA_KEY_ID=decoy-alpaca-key-id-from-the-calling-shell ALPACA_SECRET_KEY=decoy-alpaca-secret-key-from-the-calling-shell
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

# Starts the stack with a keys file setting only `$1` of Alpaca's pair, and requires it to stop at once, naming `$2`.
half_pair_refused() {
  local pid
  printf '%s\n' "$1=fake-half-pair-for-a-local-check" >"$work/half.env"
  VENDOR_KEYS_FILE="$work/half.env" STACK_INFO_FILE="$work/half.json" \
    python3 -c 'import os, sys; os.setpgid(0, 0); os.execv(sys.argv[1], sys.argv[1:])' "$root/scripts/dev-local-stack.sh" \
    >"$work/half.log" 2>&1 &
  pid=$!
  for _ in $(seq 1 120); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  if kill -0 "$pid" 2>/dev/null; then
    kill -TERM -- "-$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    die "the stack did not stop within a minute with only $1 of Alpaca's pair set"
  fi
  if wait "$pid"; then die "the stack started with only $1 of Alpaca's pair set"; fi
  grep -q "sets $1 but not $2" "$work/half.log" || die "the stack's refusal with only $1 set does not name $2"
}
echo "==> Check that half of Alpaca's pair stops the stack, naming the missing half"
half_pair_refused ALPACA_KEY_ID ALPACA_SECRET_KEY
half_pair_refused ALPACA_SECRET_KEY ALPACA_KEY_ID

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

# Process `$1`'s environment, one variable a line, or `unreadable` when it cannot be read (macOS shows no platform binary's,
# nor that of a process that renames itself): Linux keeps the environment in /proc, and macOS's `ps -E` prints it after the
# command.
environment_of() {
  local environment
  if [[ -r "/proc/$1/environ" ]]; then
    environment="$(tr '\0' '\n' <"/proc/$1/environ")"
  else
    environment="$(ps -E -ww -o command= -p "$1" | tr ' ' '\n')"
  fi
  if grep -q '^PATH=' <<<"$environment"; then printf '%s\n' "$environment"; else echo unreadable; fi
}
# The vendor variables an environment holds, by name.
vendor_names() {
  { grep -oE '^(MASSIVE_API_KEY|TRADERMADE_API_KEY|ALPACA_KEY_ID|ALPACA_SECRET_KEY)=' <<<"$1" || true; } | tr -d = | sort -u |
    paste -sd ' ' -
}
# The process listening on loopback port `$1`.
listener() { lsof -nP -tiTCP:"$1" -sTCP:LISTEN | head -n 1; }

echo "==> Check where the vendor keys are"
engine_pid="$(listener "$API_PORT")" || true
console_pid="$(listener "$CONSOLE_PORT")" || true
[[ -n "$engine_pid" && -n "$console_pid" ]] || die "no process listens on the API port $API_PORT or the console port $CONSOLE_PORT"
# The values are compared here and never printed.
engine_environment="$(environment_of "$engine_pid")"
[[ "$engine_environment" != unreadable ]] || die "the engine's environment cannot be read"
for held in "MASSIVE_API_KEY=$massive_value" "TRADERMADE_API_KEY=$tradermade_value" "ALPACA_KEY_ID=$alpaca_id_value" \
  "ALPACA_SECRET_KEY=$alpaca_secret_value"; do
  grep -qxF "$held" <<<"$engine_environment" ||
    die "the engine's environment does not hold the keys file's ${held%%=*} (it holds: $(vendor_names "$engine_environment"))"
done
console_group="$(ps -o pgid= -p "$console_pid" | tr -d ' ')"
shown=0
for pid in $(ps -A -o pid=,pgid= | awk -v group="$console_group" '$2 == group {print $1}'); do
  environment="$(environment_of "$pid")"
  [[ "$environment" != unreadable ]] || continue
  shown=$((shown + 1))
  [[ -z "$(vendor_names "$environment")" ]] ||
    die "the console's process $pid ($(ps -o comm= -p "$pid")) holds $(vendor_names "$environment")"
done
((shown > 0)) || die "no process of the console's process group shows its environment"
work_dir="$(jq -er .workDir "$STACK_INFO_FILE")"
if grep -rlF -e "$massive_value" -e "$tradermade_value" -e "$alpaca_id_value" -e "$alpaca_secret_value" "$work_dir" >/dev/null 2>&1; then
  die "a file in the stack's work directory holds a vendor key's value"
fi
grep -q 'Vendor feeds       Massive, TraderMade and Alpaca' "$work/stack.log" || die "the stack's summary does not name the three vendors"
echo "PASS: the engine's environment holds the keys file's four values and no decoy; the console's $shown processes that show theirs and the work directory hold none"
