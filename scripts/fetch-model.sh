#!/bin/sh
# Run before hosting a source-only checkout. Needs curl, tar and sha256sum or shasum.
set -eu

root=$(CDPATH='' cd "$(dirname "$0")/.." && pwd)
dest="$root/dist/vendor"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
trap 'exit 1' HUP INT TERM

fetch() {
  curl --proto '=https' -fsSL --retry 3 --connect-timeout 20 --max-time 180 -o "$temp/$1" "$2"
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$temp/$1")
  else
    actual=$(shasum -a 256 "$temp/$1")
  fi
  if [ "${actual%% *}" != "$3" ]; then
    echo "Checksum did not match for $1" >&2
    exit 1
  fi
}

fetch tasks.tgz \
  'https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-0.10.21.tgz' \
  343736570f433c0100ffc360dbe70f09cc502a5fc573f5cd95954692edc9cfde
fetch face_landmarker.task \
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task' \
  64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff

tar -xzf "$temp/tasks.tgz" -C "$temp" \
  package/vision_bundle.mjs package/vision_bundle.mjs.map \
  package/wasm/vision_wasm_internal.js package/wasm/vision_wasm_internal.wasm \
  package/wasm/vision_wasm_nosimd_internal.js package/wasm/vision_wasm_nosimd_internal.wasm
mkdir -p "$dest/wasm"
cp "$temp"/package/vision_bundle.mjs* "$temp/face_landmarker.task" "$dest/"
cp "$temp"/package/wasm/* "$dest/wasm/"
echo 'Installed MediaPipe Tasks Vision 0.10.21 and Face Landmarker v1.'

fetch lite.tgz 'https://registry.npmjs.org/@litertjs/core/-/core-2.6.0.tgz' \
  93293a3b6c9413e5023bc7713a7e7c3d06a4db8b07001580dfcd390e72b4942a
fetch utils.tgz 'https://registry.npmjs.org/@litertjs/wasm-utils/-/wasm-utils-2.6.0.tgz' \
  932c3f440332f87eef12cda562f96eb516bae46aea91d537519e0d4206611211
mkdir -p "$dest/lite" "$temp/core" "$temp/utils"
tar -xzf "$temp/lite.tgz" -C "$temp/core" package/dist/index.js \
  package/wasm/litert_wasm_compat_internal.js package/wasm/litert_wasm_compat_internal.wasm
tar -xzf "$temp/utils.tgz" -C "$temp/utils" package/dist/index.js
cp "$temp/core"/package/wasm/* "$dest/lite/"
sed -e 's|@litertjs/wasm-utils|./utils.js|' -e '/^\/\/# sourceMappingURL=/d' "$temp/core/package/dist/index.js" >"$dest/lite/index.js"
sed '/^\/\/# sourceMappingURL=/d' "$temp/utils/package/dist/index.js" >"$dest/lite/utils.js"
chmod 644 "$dest/lite/"*
echo 'Installed LiteRT.js 2.6.0 CPU fallback.'
