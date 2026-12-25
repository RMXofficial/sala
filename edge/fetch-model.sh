#!/bin/sh
# D-FINE object detector (COCO classes), ONNX export by onnx-community of ustc-community/dfine-*-coco (Apache-2.0).
#   sh fetch-model.sh [s|m]
set -e
cd "$(dirname "$0")/models"
size=${1:-m}
base="https://huggingface.co/onnx-community/dfine_${size}_coco-ONNX/resolve/main"
[ -s "dfine_$size.onnx" ] || curl -fL --progress-bar "$base/onnx/model.onnx" -o "dfine_$size.onnx"
[ -s "dfine_$size.config.json" ] || curl -fsSL "$base/config.json" -o "dfine_$size.config.json"
[ -s "dfine_$size.pre.json" ] || curl -fsSL "$base/preprocessor_config.json" -o "dfine_$size.pre.json"
ls -lh "dfine_$size.onnx"
