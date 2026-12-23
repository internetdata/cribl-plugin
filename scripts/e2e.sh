#!/bin/bash
# The Pack in Cribl Stream's own image, in a single instance and in a Leader with a Worker, side by side: its sample
# events, live events, and the databases replaced under them without an event lost.
#   bash scripts/e2e.sh [<cribl version>]
# MODES=single runs that one alone, which is all a Cribl before 4.21 can, and LOGS=<folder> keeps what each Cribl logged.
set -euo pipefail

version="${1:-4.21.2}"
read -ra modes <<< "${MODES:-single distributed}"
node="${NODE_IMAGE:-node:24-slim}"
here="$(cd "$(dirname "$0")/.." && pwd)"
name="internetdata-cribl-$$"
work="$(mktemp -d)"
cribls=()
trap 'docker ps -aq --filter "network=$name" | xargs -r docker rm -f > /dev/null; docker network rm "$name" > /dev/null
    for cribl in "${cribls[@]}" ; do docker volume rm "$name-$cribl" > /dev/null || true; done; rm -rf "$work"' EXIT
docker network create "$name" > /dev/null
bash "$here/scripts/build.sh" "$work/pack.crbl"

# Two worker processes each, where Cribl would start one for nearly every core. The Worker Group sets its own.
mkdir -p "$work/seed/local/cribl" "$work/seed/state/internetdata"
printf 'api: { host: 0.0.0.0, port: 9000, disabled: false }\nauth: { type: local }\nworkers: { count: 2, minimum: 1, memory: 1024 }\n' \
    > "$work/seed/local/cribl/cribl.yml"
cp "$here/data/lookups/tor_ip_v1_example.mmdb" "$work/seed/state/internetdata/tor_ip_v1.mmdb"
start() {
    cribls+=("$1")
    docker volume create "$name-$1" > /dev/null
    docker run --rm -v "$name-$1:/volume" -v "$work/seed:/seed:ro" "$node" cp -r /seed/. /volume/
    docker run --rm --detach --network "$name" --network-alias "$1" --name "$name-$1" -e CRIBL_VOLUME_DIR=/volume \
        -v "$name-$1:/volume" "${@:2}" "cribl/cribl:$version" > /dev/null
}

for mode in "${modes[@]}" ; do
    case "$mode" in
        single) start single ;;
        distributed)
            start leader -e CRIBL_DIST_MODE=master -e CRIBL_DIST_MASTER_URL=tcp://criblmaster@0.0.0.0:4200
            start worker -e CRIBL_DIST_MODE=worker -e CRIBL_DIST_MASTER_URL=tcp://criblmaster@leader:4200
            ;;
        *) echo "MODES names $mode, neither single nor distributed" >&2; exit 1 ;;
    esac
done
failed=0
declare -A tests
for mode in "${modes[@]}" ; do
    docker run --rm --network "$name" --network-alias "test-$mode" -v "$here:/pack:ro" -v "$work/pack.crbl:/pack.crbl:ro" \
        "$node" node "/pack/scripts/e2e-$mode.mjs" > "$work/$mode.log" 2>&1 &
    tests[$mode]=$!
done
for mode in "${modes[@]}" ; do
    wait "${tests[$mode]}" || failed=1
    cat "$work/$mode.log"
done
for cribl in "${cribls[@]}" ; do
    [ -z "${LOGS:-}" ] || docker logs "$name-$cribl" > "$LOGS/$cribl.log" 2>&1
    [ "$failed" = 0 ] || docker logs "$name-$cribl" 2>&1 | grep '"level":"error"' | tail -5 | cut -c1-500 >&2 || true
done
exit "$failed"
