#!/usr/bin/env bash
# Checks that `dev-local-stack-ctl.sh stop-operator` waits for the turn that follows when too little of the current one
# is left for a promotion, says so with how long, then stops the operator and reports the promotion; that it does not
# wait when a whole promotion fits or the next turn is the same member's; and that before the first drawn turn it waits
# for that turn to begin, naming it. It runs the command against a stand-in `cast` and a `sleep` that moves a fake chain
# clock: no chain, no node and no port.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/check-stop-wait.XXXXXX")"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/stack"
a=0x00000000000000000000000000000000000000a1
b=0x00000000000000000000000000000000000000b2
c=0x00000000000000000000000000000000000000c3
jq -n --arg a "$a" --arg b "$b" --arg c "$c" --arg dir "$work/stack" '{
  rpcUrl: "http://stand-in.invalid", vault: "0xv", registry: "0xr", schedule: "0xs", workDir: $dir,
  apiOrigin: "https://a.invalid", secondApiOrigin: "https://b.invalid", thirdApiOrigin: "https://c.invalid",
  operator: $a, secondCandidate: $b, thirdCandidate: $c}' >"$work/info.json"

# The stand-in chain: 300 s turns from 0, 30 s slots, 20 s tolerance and 5 misses, so a promotion needs 200 s and two
# slots more. The vault's signer epoch is 5, then 6; the registry names `a`, then `b` once the epoch has moved; the turn
# after the current one is `$STUB_NEXT`'s. No drawn turn has begun before the clock reaches `$STUB_FIRST`, and the first
# `$STUB_GENERATION_FAILS` reads of that fail. The clock is `$STUB_DIR/clock`, which `sleep` advances.
cat >"$work/bin/cast" <<'STUB'
#!/usr/bin/env bash
sig=""
for arg in "$@"; do
  case "$arg" in *\(*) sig="$arg"; break ;; esac
done
reads="$STUB_DIR/epoch-reads"
case "$1:$sig" in
  block:*) cat "$STUB_DIR/clock" ;;
  call:'signerEpoch()(uint64)')
    echo x >>"$reads"
    if (($(wc -l <"$reads" | tr -d ' ') >= 2)); then echo 6; else echo 5; fi
    ;;
  call:'namedOperator()'*)
    if (($(wc -l <"$reads" | tr -d ' ') >= 2)); then echo "($STUB_B, $STUB_B, 0x00, 0)"; else echo "($STUB_A, $STUB_A, 0x00, 0)"; fi
    ;;
  call:'operatorGeneration()'*)
    echo x >>"$STUB_DIR/generation-reads"
    (($(wc -l <"$STUB_DIR/generation-reads" | tr -d ' ') > STUB_GENERATION_FAILS)) || exit 1
    if (($(cat "$STUB_DIR/clock") < STUB_FIRST)); then echo 0; else echo 3; fi
    ;;
  call:'liveness()'*) printf '30\n20\n5\n10\n' ;;
  call:'turnLength()'*) echo 300 ;;
  call:'boundary(uint64)'*) echo 0 ;;
  call:'turnOf(uint64)'*) echo "($STUB_NEXT, 0, 0, 0, 0, 0, 0x00, 0x00)" ;;
  *) echo "stand-in cast: unexpected call: $*" >&2; exit 2 ;;
esac
STUB
cat >"$work/bin/sleep" <<'STUB'
#!/usr/bin/env bash
echo "$1" >>"$STUB_DIR/sleeps"
echo $(($(cat "$STUB_DIR/clock") + $1)) >"$STUB_DIR/clock"
STUB
# The engine's health: it serves from the `$STUB_NOT_SERVING`th+1 read on.
cat >"$work/bin/curl" <<'STUB'
#!/usr/bin/env bash
echo x >>"$STUB_DIR/health-reads"
if (($(wc -l <"$STUB_DIR/health-reads" | tr -d ' ') > ${STUB_NOT_SERVING:-0})); then echo ok; fi
STUB
chmod +x "$work/bin/curl" "$work/bin/cast" "$work/bin/sleep"

fail() {
  echo "FAIL: $*" >&2
  cat "$work/out" >&2
  exit 1
}
# run CLOCK NEXT [N [FIRST [FAILS]]]: stop-operator with the chain at CLOCK, the next turn `NEXT`'s, the first N health
# reads failing, no drawn turn begun before FIRST and the first FAILS reads of that failing.
run() {
  rm -f "$work/sleeps" "$work/health-reads" "$work/generation-reads" "$work/stack/stop-first" "$work/stack/start-first"
  : >"$work/epoch-reads"
  echo "$1" >"$work/clock"
  PATH="$work/bin:$PATH" STUB_DIR="$work" STUB_A="$a" STUB_B="$b" STUB_NEXT="$2" STUB_NOT_SERVING="${3:-0}" \
    STUB_FIRST="${4:-0}" STUB_GENERATION_FAILS="${5:-0}" STACK_INFO_FILE="$work/info.json" \
    "$root/scripts/dev-local-stack-ctl.sh" stop-operator >"$work/out" 2>&1 || fail "stop-operator exited $? at clock $1"
  grep -q "in signer epoch 6:" "$work/out" || fail "no promotion was reported at clock $1"
  [[ -f "$work/stack/stop-first" && -f "$work/stack/start-first" ]] || fail "the engine was not stopped and started again at clock $1"
}

# 150 s into a turn, 150 s are left, short of the 260 s a promotion needs: it waits those 150 s, once, and stops at the boundary.
run 1050 "$b"
grep -q "Waiting 150 s" "$work/out" || fail "it did not say it was waiting 150 s"
[[ "$(awk '{s += $1} END {print s}' "$work/sleeps")" == 150 ]] || fail "it did not wait 150 s in all"
[[ "$(cat "$work/clock")" == 1200 ]] || fail "it did not stop at the turn's boundary"
# 40 s into a turn, 260 s are left, which is enough: no wait.
run 1240 "$b"
if grep -q "Waiting" "$work/out" || [[ -s "$work/sleeps" ]]; then fail "it waited with a whole promotion's time left"; fi
# The next turn is the same member's: no wait however little is left.
run 1050 "$a"
if grep -q "Waiting" "$work/out" || [[ -s "$work/sleeps" ]]; then fail "it waited for a turn the same member holds"; fi
# An operator that does not serve yet, as one that has not taken its turn: it waits for it, then stops it.
run 1205 "$b" 2
grep -q "does not serve yet" "$work/out" || fail "it did not say it waited for the engine to serve"
[[ "$(tr '\n' ' ' <"$work/sleeps")" == "5 5 " ]] || fail "it did not poll twice before stopping: $(cat "$work/sleeps" | tr "\n" " ")"
# Before the first drawn turn it waits for that turn to begin, though the 290 s left of turn 4 hold a whole promotion:
# turn 5, drawn for `b`, begins at 1500, and it names it, waits the 290 s and only then stops the operator.
run 1210 "$b" 0 1500
grep -q "No drawn turn has begun" "$work/out" || fail "it did not say no drawn turn had begun"
grep -q "Turn 5 is drawn for the second engine." "$work/out" || fail "it did not name the first drawn turn"
grep -q "Waiting 290 s, until .*, for turn 5 to begin" "$work/out" || fail "it did not say it was waiting 290 s for turn 5"
[[ "$(tr '\n' ' ' <"$work/sleeps")" == "290 " ]] || fail "it did not wait once, 290 s: $(tr '\n' ' ' <"$work/sleeps")"
[[ "$(cat "$work/clock")" == 1500 ]] || fail "it did not stop at the first drawn turn's boundary"
# A turn that begins undrawn leaves no drawn turn in effect, so it waits on, a boundary at a time: turn 5 begins at 1500
# undrawn, and turn 6, the first drawn, at 1800.
run 1210 0x0000000000000000000000000000000000000000 0 1800
grep -q "Turn 5 is not drawn yet" "$work/out" || fail "it did not say turn 5 was not drawn"
grep -q "for turn 6 to begin" "$work/out" || fail "it did not wait for turn 6 once turn 5 began undrawn"
[[ "$(tr '\n' ' ' <"$work/sleeps")" == "290 300 " ]] || fail "it did not wait to each boundary: $(tr '\n' ' ' <"$work/sleeps")"
[[ "$(cat "$work/clock")" == 1800 ]] || fail "it did not stop at turn 6's boundary"
# A failed read of whether a drawn turn has begun shows nothing: it is read again 5 s later, and the wait goes on.
run 1210 "$b" 0 1500 1
[[ "$(tr '\n' ' ' <"$work/sleeps")" == "5 285 " ]] || fail "it did not read again after 5 s and wait to the boundary: $(tr '\n' ' ' <"$work/sleeps")"
[[ "$(cat "$work/clock")" == 1500 ]] || fail "it stopped before the first drawn turn's boundary after a failed read"
echo "stop-operator waits for the first drawn turn, and for the next turn when a promotion would not fit in the current one"
