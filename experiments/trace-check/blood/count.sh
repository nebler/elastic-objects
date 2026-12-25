#!/usr/bin/env bash
# Every scenario that the port is compared on, one after the other.
cd "$(dirname "${BASH_SOURCE[0]}")"
for r in ${*:-writes2 writes2stale writes3 writes3x2 rivals rivals2 reads reads2 says-no}; do RUN=$r .blood/bin/parity; done > ../results/blood-counts.txt
