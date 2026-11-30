#!/usr/bin/env bash
# Run the HIL suite on one bench: the bench lock, both serial bridges, a Vite
# dev server, an optional flash of the image under test, then e2e/run-all.mjs
# on the HIL route and the pass/fail report. Everything it starts, it stops.
# The same script runs a bench by hand and in .github/workflows/hil.yml.
#
#   e2e/hil/bench.sh [--image <file> --name <version>] [--out <dir>]
#
#   --image, --name  flash <file> first, through the app's Firmware page over
#                    the programming port; <version> is the FIRMWARE_VERSION
#                    stamped in it, which the run then expects the board to
#                    report. Without them the board must already run
#                    $MAD_HIL_FIRMWARE.
#   --out            where the logs, results and reports go (default
#                    e2e/artifacts/hil-<time>)
#   SCENARIOS        the scenario ids to run, comma-separated (default all)
#
# The bench, from the environment (a runner reads it from its .env file;
# docs/dev/hil-bench.md):
#   MAD_HIL_CONTROL_SERIAL  the control port's adapter (J4, P53/P55)
#   MAD_HIL_PROG_SERIAL     the programming port's adapter (J1)
#   MAD_HIL_CONTROL_USB     the control adapter's USB id, vid:pid (0403:6001)
#   MAD_HIL_FW_DIR          the bench's firmware images, <version>.bin; the
#                           flashed image is copied in as the bench image
#   MAD_HIL_PROFILE         the bench's machine profile (default
#                           e2e/hil/bench-profile.json)
#   MAD_HIL_LOCK            the bench lock (default ~/.mad-hil/bench.lock):
#                           every run on this bench, by hand or CI, takes it
#   MAD_HIL_LOCK_WAIT       seconds to wait for the lock (default 600)
#
# Exit 75: the bench stayed busy for MAD_HIL_LOCK_WAIT seconds. Exit 3: an
# adapter is not connected.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
APP=$(cd "$HERE/../.." && pwd)
LOCK=${MAD_HIL_LOCK:-$HOME/.mad-hil/bench.lock}
WAIT=${MAD_HIL_LOCK_WAIT:-600}

say() { echo "bench.sh $(date +%H:%M:%S): $*"; }

# Take the bench lock and run the rest of this script under it.
if [ -z "${MAD_HIL_LOCKED:-}" ]; then
  mkdir -p "$(dirname "$LOCK")"
  touch "$LOCK"
  say "waiting up to ${WAIT}s for the bench lock $LOCK"
  export MAD_HIL_LOCKED=1
  if command -v lockf >/dev/null; then
    exec lockf -t "$WAIT" -k "$LOCK" "$0" "$@"
  fi
  exec flock -w "$WAIT" -E 75 "$LOCK" "$0" "$@"
fi

IMAGE='' NAME="${MAD_HIL_FIRMWARE:-}" OUT=''
while [ $# -gt 0 ]; do
  case $1 in
    --image) IMAGE=$2; shift 2 ;;
    --name) NAME=$2; shift 2 ;;
    --out) OUT=$2; shift 2 ;;
    *) echo "bench.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done
: "${MAD_HIL_CONTROL_SERIAL:?the control port adapter}"
: "${MAD_HIL_PROG_SERIAL:?the programming port adapter}"
: "${MAD_HIL_CONTROL_USB:?the control adapter USB id, vid:pid}"
: "${MAD_HIL_FW_DIR:?the bench firmware directory}"
[ -n "$NAME" ] || { echo 'bench.sh: no firmware version: pass --image and --name, or set MAD_HIL_FIRMWARE' >&2; exit 2; }
[ -z "$IMAGE" ] || [ -f "$IMAGE" ] || { echo "bench.sh: no image at $IMAGE" >&2; exit 2; }
say 'holding the bench lock'
for adapter in "$MAD_HIL_CONTROL_SERIAL" "$MAD_HIL_PROG_SERIAL"; do
  [ -e "$adapter" ] || { echo "bench.sh: $adapter is not connected: check the bench's USB cables" >&2; exit 3; }
done
OUT=${OUT:-$APP/e2e/artifacts/hil-$(date +%Y%m%d-%H%M%S)}
mkdir -p "$OUT" "$MAD_HIL_FW_DIR"
OUT=$(cd "$OUT" && pwd)
cd "$APP"

PIDS=()
stop() {
  for pid in ${PIDS[@]+"${PIDS[@]}"}; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
}
trap stop EXIT

free_port() {
  node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'
}
wait_port() {
  for _ in $(seq 1 60); do
    node -e "require('net').connect($1,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))" && return 0
    sleep 0.5
  done
  echo "bench.sh: nothing is listening on port $1 ($2); see $OUT" >&2
  exit 1
}

CONTROL_PORT=$(free_port)
MAD_SERIAL=$MAD_HIL_CONTROL_SERIAL PORT=$CONTROL_PORT node tools/hw-ws-bridge.mjs >"$OUT/bridge-control.log" 2>&1 &
PIDS+=($!)
PROG_PORT=$(free_port)
MAD_SERIAL=$MAD_HIL_PROG_SERIAL PORT=$PROG_PORT node tools/hw-ws-bridge.mjs >"$OUT/bridge-prog.log" 2>&1 &
PIDS+=($!)
APP_PORT=$(free_port)
npx vite --host 127.0.0.1 --port "$APP_PORT" --strictPort >"$OUT/vite.log" 2>&1 &
PIDS+=($!)
wait_port "$CONTROL_PORT" 'control bridge'
wait_port "$PROG_PORT" 'programming bridge'
wait_port "$APP_PORT" 'Vite'
say "bridges on $CONTROL_PORT (control) and $PROG_PORT (programming), the app on $APP_PORT"

export APP_URL=http://127.0.0.1:$APP_PORT/
export BRIDGE_URL=ws://127.0.0.1:$CONTROL_PORT
export E2E_PROG_BRIDGE_URL=ws://127.0.0.1:$PROG_PORT
export E2E_PORT_USB=$MAD_HIL_CONTROL_USB
export E2E_HIL_CONTROL_SERIAL=$MAD_HIL_CONTROL_SERIAL
export E2E_HIL_BRIDGE_LOG=$OUT/bridge-control.log
export E2E_PROG_BRIDGE_LOG=$OUT/bridge-prog.log
export E2E_HIL_FW_DIR=$MAD_HIL_FW_DIR
export E2E_HIL_PROFILE=${MAD_HIL_PROFILE:-$HERE/bench-profile.json}
export E2E_HIL_FIRMWARE=$NAME
export E2E_HIL_RESULTS=$OUT/hil-results.jsonl

if [ -n "$IMAGE" ]; then
  cp "$IMAGE" "$MAD_HIL_FW_DIR/$NAME.bin"
  say "flashing $NAME over the programming port"
  BRIDGE_URL=$E2E_PROG_BRIDGE_URL MAD_FIRMWARE=$MAD_HIL_FW_DIR/$NAME.bin MAD_LOG_OUT=$OUT/flash-app-log.json \
    node e2e/hw-flash.mjs 2>&1 | tee "$OUT/flash.log"
fi

# The suite checks the board reports $NAME before the first scenario.
KEEP_AWAKE=()
command -v caffeinate >/dev/null && KEEP_AWAKE=(caffeinate -i)
STATUS=0
say "running ${SCENARIOS:-every scenario} on firmware $NAME"
E2E_ROUTE=hil ${KEEP_AWAKE[@]+"${KEEP_AWAKE[@]}"} node e2e/run-all.mjs 2>&1 | tee "$OUT/run.log" || STATUS=$?

if [ -s "$E2E_HIL_RESULTS" ]; then
  node e2e/hil/report.mjs "$E2E_HIL_RESULTS" >"$OUT/REPORT.md" || true
  node e2e/hil/report-html.mjs "$E2E_HIL_RESULTS" >"$OUT/hil-report.html" || true
fi
say "results in $OUT"
exit "$STATUS"
