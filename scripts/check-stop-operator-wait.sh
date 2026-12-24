#!/usr/bin/env bash
# Checks that `dev-local-stack-ctl.sh stop-operator` waits for the turn that follows when too little of the current one
# is left for a promotion, says so with how long, then stops the operator and reports the promotion; that it does not
# wait when a whole promotion fits or the next turn is the same member's; and that before the first drawn turn, and in it,
# it waits for the turn after it to begin, naming each turn it waits for. It runs the command against a stand-in `cast`
# and a `sleep` that moves a fake chain clock: no chain, no node and no port.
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
# slots more. The vault's signer epoch is 5, then 6. Turns from `$STUB_FIRST_TURN` on are drawn for `$STUB_NEXT` from a
# turn before they begin, as the stack draws them, but for `$STUB_GAP_TURN`, which is never drawn, and none before: no
# drawn turn has begun before turn `$STUB_FIRST_TURN`'s boundary, and the first `$STUB_GENERATION_FAILS` reads of that
# fail. The registry names `a`, from that boundary `$STUB_NEXT`, and once the epoch has moved `$STUB_PROMOTED`. The clock
# is `$STUB_DIR/clock`, which `sleep` advances.
cat >"$work/bin/cast" <<'STUB'
#!/usr/bin/env bash
sig=""
arg=""
for a in "$@"; do
  if [[ -n "$sig" ]]; then arg="$a"; break; fi
  case "$a" in *\(*) sig="$a" ;; esac
done
reads="$STUB_DIR/epoch-reads"
clock="$(cat "$STUB_DIR/clock")"
first=$((STUB_FIRST_TURN * 300))
case "$1:$sig" in
  block:*) echo "$clock" ;;
  call:'signerEpoch()(uint64)')
    echo x >>"$reads"
    if (($(wc -l <"$reads" | tr -d ' ') >= 2)); then echo 6; else echo 5; fi
    ;;
  call:'namedOperator()'*)
    if (($(wc -l <"$reads" | tr -d ' ') >= 2)); then echo "($STUB_PROMOTED, $STUB_PROMOTED, 0x00, 0)"
    elif ((STUB_FIRST_TURN > 0 && clock >= first)); then echo "($STUB_NEXT, $STUB_NEXT, 0x00, 0)"
    else echo "($STUB_A, $STUB_A, 0x00, 0)"; fi
    ;;
  call:'operatorGeneration()'*)
    echo x >>"$STUB_DIR/generation-reads"
    (($(wc -l <"$STUB_DIR/generation-reads" | tr -d ' ') > STUB_GENERATION_FAILS)) || exit 1
    if ((clock < first)); then echo 0; else echo 3; fi
    ;;
  call:'liveness()'*) printf '30\n20\n5\n10\n' ;;
  call:'turnLength()'*) echo 300 ;;
  call:'boundary(uint64)'*) echo 0 ;;
  call:'turnOf(uint64)'*)
    if ((arg >= STUB_FIRST_TURN && arg != STUB_GAP_TURN && clock >= (arg - 1) * 300)); then
      # The turn drawn before it: none for the first drawn turn, and the one before the undrawn turn after that.
      prior=$((arg == STUB_FIRST_TURN ? 0 : arg - 1 == STUB_GAP_TURN ? arg - 2 : arg - 1))
      echo "($STUB_NEXT, 0, 0, 0, 0, $prior, 0x00, 0x00)"
    else
      echo "(0x0000000000000000000000000000000000000000, 0, 0, 0, 0, 0, 0x00, 0x00)"
    fi
    ;;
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
# run CLOCK NEXT [N]: stop-operator with the chain at CLOCK, the next turn `NEXT`'s and the first N health reads failing.
# Before the first drawn turn, `first_turn` is the first turn drawn on the chain and `turns_from` the first the stack
# writes that it draws; `fails` failed generation reads, `stopped` the engine it must stop and `promoted` the member the
# registry names after the promotion. Each run resets them.
first_turn=0 turns_from="" fails=0 gap=0 stopped=first promoted="$b"
run() {
  rm -f "$work/sleeps" "$work/health-reads" "$work/generation-reads" "$work/stack/"*
  : >"$work/epoch-reads"
  echo "$1" >"$work/clock"
  if [[ -n "$turns_from" ]]; then echo "$turns_from 1" >"$work/stack/turns-from"; fi
  PATH="$work/bin:$PATH" STUB_DIR="$work" STUB_A="$a" STUB_NEXT="$2" STUB_NOT_SERVING="${3:-0}" \
    STUB_FIRST_TURN="$first_turn" STUB_GAP_TURN="$gap" STUB_GENERATION_FAILS="$fails" STUB_PROMOTED="$promoted" \
    STACK_INFO_FILE="$work/info.json" \
    "$root/scripts/dev-local-stack-ctl.sh" stop-operator >"$work/out" 2>&1 || fail "stop-operator exited $? at clock $1"
  grep -q "in signer epoch 6:" "$work/out" || fail "no promotion was reported at clock $1"
  [[ -f "$work/stack/stop-$stopped" && -f "$work/stack/start-$stopped" ]] ||
    fail "the $stopped engine was not stopped and started again at clock $1"
  first_turn=0 turns_from="" fails=0 gap=0 stopped=first promoted="$b"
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
# turn 5, the first the stack draws, is drawn for `b` and begins at 1500. It names it and waits the 290 s, then waits out
# turn 5 too, as the first drawn turn, and stops the operator the registry names at turn 6's boundary.
first_turn=5 turns_from=5 stopped=second promoted="$c"
run 1210 "$b"
grep -q "No drawn turn has begun" "$work/out" || fail "it did not say no drawn turn had begun"
grep -q "Turn 5 is drawn for the second engine." "$work/out" || fail "it did not name the first drawn turn"
grep -q "Waiting 290 s, until .*, for turn 5 to begin." "$work/out" || fail "it did not say it was waiting 290 s for turn 5"
grep -q "Turn 5 is the first drawn turn." "$work/out" || fail "it did not say it waits out the first drawn turn"
grep -q "Waiting 300 s, until .*, for turn 6 to begin before stopping" "$work/out" || fail "it did not say it was waiting for turn 6"
[[ "$(tr '\n' ' ' <"$work/sleeps")" == "290 300 " ]] || fail "it did not wait for turn 5, then turn 6: $(tr '\n' ' ' <"$work/sleeps")"
[[ "$(cat "$work/clock")" == 1800 ]] || fail "it did not stop at the boundary after the first drawn turn"
# A stop asked for in the first drawn turn waits for the next turn too.
first_turn=5 turns_from=5 stopped=second promoted="$c"
run 1550 "$b"
if grep -q "No drawn turn has begun" "$work/out"; then fail "it said no drawn turn had begun in the first drawn turn"; fi
grep -q "Turn 5 is the first drawn turn." "$work/out" || fail "it did not say it waits out the first drawn turn"
[[ "$(tr '\n' ' ' <"$work/sleeps")" == "250 " ]] || fail "it did not wait once, for turn 6: $(tr '\n' ' ' <"$work/sleeps")"
[[ "$(cat "$work/clock")" == 1800 ]] || fail "it did not stop at the boundary after the first drawn turn"
# An undrawn turn after the first drawn turn, in which the first drawn turn's member holds on, is not waited out.
first_turn=5 turns_from=5 gap=6 stopped=second promoted="$c"
run 1550 "$b"
[[ "$(tr '\n' ' ' <"$work/sleeps")" == "250 " ]] || fail "it waited out the undrawn turn 6: $(tr '\n' ' ' <"$work/sleeps")"
[[ "$(cat "$work/clock")" == 1800 ]] || fail "it did not stop at turn 6's boundary, with turn 6 undrawn"
# The first turn the stack draws is two boundaries away and not drawn yet: it waits for that turn, not the next one.
first_turn=6 turns_from=6 stopped=second promoted="$c"
run 1210 "$b"
grep -q "Turn 6, the first turn the stack draws, is not drawn yet" "$work/out" || fail "it did not name the stack's first turn"
grep -q "Waiting 590 s, until .*, for turn 6 to begin." "$work/out" || fail "it did not say it was waiting 590 s for turn 6"
[[ "$(tr '\n' ' ' <"$work/sleeps")" == "590 300 " ]] || fail "it did not wait for turn 6, then turn 7: $(tr '\n' ' ' <"$work/sleeps")"
[[ "$(cat "$work/clock")" == 2100 ]] || fail "it did not stop at turn 7's boundary"
# The stack's first turn begins undrawn: it waits on for the next, which is drawn, a boundary at a time.
first_turn=6 turns_from=5 stopped=second promoted="$c"
run 1210 "$b"
grep -q "Turn 5, the first turn the stack draws, is not drawn yet" "$work/out" || fail "it did not say turn 5 was not drawn"
grep -q "Turn 6 is drawn for the second engine." "$work/out" || fail "it did not wait for turn 6 once turn 5 began undrawn"
[[ "$(tr '\n' ' ' <"$work/sleeps")" == "290 300 300 " ]] || fail "it did not wait to each boundary: $(tr '\n' ' ' <"$work/sleeps")"
[[ "$(cat "$work/clock")" == 2100 ]] || fail "it did not stop at turn 7's boundary"
# A failed read of whether a drawn turn has begun shows nothing: it is read again 5 s later, and the wait goes on.
first_turn=5 turns_from=5 fails=1 stopped=second promoted="$c"
run 1210 "$b"
[[ "$(tr '\n' ' ' <"$work/sleeps")" == "5 285 300 " ]] || fail "it did not read again after 5 s and wait to each boundary: $(tr '\n' ' ' <"$work/sleeps")"
[[ "$(cat "$work/clock")" == 1800 ]] || fail "it stopped before the boundary after the first drawn turn after a failed read"
echo "stop-operator waits out the first drawn turn, and for the next turn when a promotion would not fit in the current one"
