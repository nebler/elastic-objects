#!/bin/sh
# Copies ../../runtime to work/runtime, installs it and applies the patch there. Run from this directory.
set -e
mkdir -p work
rsync -a --exclude node_modules --exclude .wrangler ../../runtime/ work/runtime/
rsync -a --exclude node_modules ../../examples/ work/examples/   # two test files import from it
(cd ../.. && git apply --directory=experiments/see-more/work experiments/see-more/see-more.patch)
(cd work/runtime && npm ci --no-audit --no-fund)
