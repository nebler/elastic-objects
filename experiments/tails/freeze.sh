#!/bin/sh
# Writes the changes in build/exp back to patches/experiment.patch.
cd "$(dirname "$0")/build" && diff -ruN base/runtime exp/runtime | sed -E '/^diff /d; s#^--- (base|exp)/([^[:space:]]+).*#--- a/\2#; s#^\+\+\+ (base|exp)/([^[:space:]]+).*#+++ b/\2#' > ../patches/experiment.patch
