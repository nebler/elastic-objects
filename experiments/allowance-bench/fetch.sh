#!/bin/sh
# Third-party inputs, into the git-ignored third-party/. ThrottleKit (MIT) is needed for system D.
# The traces (CC-BY 4.0) are needed only to rebuild traces/*.json with prep.py.
set -eu
cd "$(dirname "$0")"
TK=867678dd73c9fee472289a0c17178f788c687cac
mkdir -p third-party/throttlekit/src third-party/azure third-party/burstgpt
[ -d third-party/throttlekit/src/.git ] || git clone -q https://github.com/AmeyaBorkar/throttlekit third-party/throttlekit/src
git -C third-party/throttlekit/src checkout -q "$TK"
[ -f third-party/azure/AzureLLMInferenceTrace_conv.csv ] || curl -sfL -o third-party/azure/AzureLLMInferenceTrace_conv.csv \
  https://raw.githubusercontent.com/Azure/AzurePublicDataset/master/data/AzureLLMInferenceTrace_conv.csv
[ -f third-party/burstgpt/BurstGPT_1.csv ] || curl -sfL -o third-party/burstgpt/BurstGPT_1.csv \
  https://raw.githubusercontent.com/HPMLL/BurstGPT/main/data/BurstGPT_1.csv
