#!/usr/bin/env bash
# 为 macOS（arm64 / x64）编译自包含的 FFmpeg 8.1.1（启用 --enable-whisper）与 whisper.cpp 1.8.2，
# 使用 dylibbundler 将全部非系统动态库改写为 @loader_path 并完成 ad-hoc 签名，
# 最终产出 resources/media-tools/mac-<arch>/ 与 resources/speech/whisper/mac-<arch>/。
set -euo pipefail

RAW_ARCH="${1:-$(uname -m)}"
case "$RAW_ARCH" in
  arm64|aarch64)
    TARGET_ARCH="arm64"
    ;;
  x86_64|x64|amd64)
    TARGET_ARCH="x64"
    ;;
  *)
    echo "Unsupported macOS architecture: $RAW_ARCH" >&2
    exit 1
    ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
TMP_BASE="${TMPDIR:-/tmp}"
WORK_DIR="$(mktemp -d "${TMP_BASE%/}/latentkino-mac-tools.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

WHISPER_VERSION="1.8.2"
FFMPEG_VERSION="8.1.1"
PREFIX="${WORK_DIR}/prefix"
FFMPEG_PREFIX="${WORK_DIR}/ffmpeg-install"
BUNDLE_DIR="${WORK_DIR}/ffmpeg-bundle"
CPU_COUNT="$(sysctl -n hw.ncpu)"

export MACOSX_DEPLOYMENT_TARGET="13.0"

echo "=== [1/5] Installing Homebrew build dependencies (mac-${TARGET_ARCH}) ==="
export HOMEBREW_NO_AUTO_UPDATE=1
export HOMEBREW_NO_INSTALL_CLEANUP=1
brew install cmake pkgconf nasm yasm x264 libvpx libass lame opus dylibbundler

BREW_PREFIX="$(brew --prefix)"
export PKG_CONFIG_PATH="${PREFIX}/lib/pkgconfig:${BREW_PREFIX}/lib/pkgconfig:${BREW_PREFIX}/share/pkgconfig:${PKG_CONFIG_PATH:-}"

echo "=== [2/5] Building portable static whisper.cpp v${WHISPER_VERSION} ==="
mkdir -p "${WORK_DIR}/src" "${PREFIX}" "${BUNDLE_DIR}"
curl -fsSL "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v${WHISPER_VERSION}.tar.gz" \
  | tar -xz -C "${WORK_DIR}/src"

WHISPER_SRC="${WORK_DIR}/src/whisper.cpp-${WHISPER_VERSION}"
cmake -S "${WHISPER_SRC}" -B "${WHISPER_SRC}/build" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_PREFIX="${PREFIX}" \
  -DCMAKE_OSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET}" \
  -DBUILD_SHARED_LIBS=OFF \
  -DGGML_NATIVE=OFF \
  -DGGML_METAL=OFF \
  -DGGML_OPENMP=OFF \
  -DGGML_ACCELERATE=ON \
  -DWHISPER_BUILD_EXAMPLES=ON \
  -DWHISPER_BUILD_TESTS=OFF \
  -DWHISPER_BUILD_SERVER=OFF

cmake --build "${WHISPER_SRC}/build" --parallel "${CPU_COUNT}"
cmake --install "${WHISPER_SRC}/build"

# 安装并自签 whisper-cli（零外部非系统依赖）
WHISPER_TARGET_DIR="${PROJECT_ROOT}/resources/speech/whisper/mac-${TARGET_ARCH}"
mkdir -p "${WHISPER_TARGET_DIR}"
WHISPER_BIN="${WHISPER_SRC}/build/bin/whisper-cli"
if [[ ! -f "$WHISPER_BIN" ]]; then
  WHISPER_BIN="$(find "${WHISPER_SRC}/build" -name whisper-cli -type f | head -n 1)"
fi
cp "$WHISPER_BIN" "${WHISPER_TARGET_DIR}/whisper-cli"
cp "${PROJECT_ROOT}/resources/speech/whisper/LICENSE" "${WHISPER_TARGET_DIR}/LICENSE"
chmod 755 "${WHISPER_TARGET_DIR}/whisper-cli"
codesign --force --sign - "${WHISPER_TARGET_DIR}/whisper-cli"

echo "Verifying standalone whisper-cli (PATH='')..."
PATH="" "${WHISPER_TARGET_DIR}/whisper-cli" --help >/dev/null
otool -L "${WHISPER_TARGET_DIR}/whisper-cli"

# 规范化 whisper.pc，确保 FFmpeg configure 与链接阶段能按静态依赖顺序解析全部 ggml 库
GGML_LIBS=""
for candidate in ggml ggml-cpu ggml-blas ggml-base; do
  if [[ -f "${PREFIX}/lib/lib${candidate}.a" ]]; then
    GGML_LIBS="${GGML_LIBS} -l${candidate}"
  fi
done
for archive in "${PREFIX}/lib"/libggml*.a; do
  [[ -f "$archive" ]] || continue
  libname="$(basename "$archive" .a)"
  libname="${libname#lib}"
  if [[ " ${GGML_LIBS} " != *" -l${libname} "* ]]; then
    GGML_LIBS="${GGML_LIBS} -l${libname}"
  fi
done

mkdir -p "${PREFIX}/lib/pkgconfig"
cat > "${PREFIX}/lib/pkgconfig/whisper.pc" <<EOF
prefix=${PREFIX}
exec_prefix=\${prefix}
libdir=\${exec_prefix}/lib
includedir=\${prefix}/include

Name: whisper
Description: Port of OpenAI's Whisper model in C/C++
Version: ${WHISPER_VERSION}
Libs: -L\${libdir} -lwhisper${GGML_LIBS} -framework Accelerate -framework Foundation -lc++ -lm
Cflags: -I\${includedir}
EOF

echo "Generated whisper.pc:"
cat "${PREFIX}/lib/pkgconfig/whisper.pc"
pkg-config --modversion --libs whisper

echo "=== [3/5] Building FFmpeg ${FFMPEG_VERSION} (shared, --enable-whisper) ==="
curl -fsSL "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" \
  | tar -xJ -C "${WORK_DIR}/src"

FFMPEG_SRC="${WORK_DIR}/src/ffmpeg-${FFMPEG_VERSION}"
(
  cd "${FFMPEG_SRC}"
  ./configure \
    --prefix="${FFMPEG_PREFIX}" \
    --enable-gpl \
    --enable-version3 \
    --enable-shared \
    --disable-static \
    --disable-doc \
    --disable-ffplay \
    --disable-sdl2 \
    --disable-xlib \
    --disable-libxcb \
    --disable-vaapi \
    --disable-vdpau \
    --disable-lzma \
    --disable-securetransport \
    --enable-pthreads \
    --enable-zlib \
    --enable-bzlib \
    --enable-iconv \
    --enable-videotoolbox \
    --enable-audiotoolbox \
    --enable-libx264 \
    --enable-libvpx \
    --enable-libass \
    --enable-libmp3lame \
    --enable-libopus \
    --enable-whisper \
    --extra-cflags="-I${PREFIX}/include -I${BREW_PREFIX}/include -mmacosx-version-min=${MACOSX_DEPLOYMENT_TARGET}" \
    --extra-ldflags="-L${PREFIX}/lib -L${BREW_PREFIX}/lib -mmacosx-version-min=${MACOSX_DEPLOYMENT_TARGET}"
  make -j"${CPU_COUNT}"
  make install
)

echo "=== [4/5] Bundling dylibs with @loader_path & ad-hoc codesigning ==="
cp "${FFMPEG_PREFIX}/bin/ffmpeg" "${BUNDLE_DIR}/ffmpeg"
cp "${FFMPEG_PREFIX}/bin/ffprobe" "${BUNDLE_DIR}/ffprobe"
chmod 755 "${BUNDLE_DIR}/ffmpeg" "${BUNDLE_DIR}/ffprobe"

dylibbundler -cd -b \
  -x "${BUNDLE_DIR}/ffmpeg" \
  -x "${BUNDLE_DIR}/ffprobe" \
  -d "${BUNDLE_DIR}" \
  -p "@loader_path/" \
  -s "${FFMPEG_PREFIX}/lib" \
  -s "${BREW_PREFIX}/lib"

# Apple Silicon 上经 install_name_tool 改写过的 Mach-O 文件必须重新 ad-hoc 签名
for dylib in "${BUNDLE_DIR}"/*.dylib; do
  [[ -f "$dylib" ]] || continue
  chmod 755 "$dylib"
  codesign --force --sign - "$dylib"
done
codesign --force --sign - "${BUNDLE_DIR}/ffmpeg"
codesign --force --sign - "${BUNDLE_DIR}/ffprobe"

echo "Checking for any leaked non-system library paths..."
BAD_REFS="$(otool -L "${BUNDLE_DIR}/ffmpeg" "${BUNDLE_DIR}/ffprobe" "${BUNDLE_DIR}"/*.dylib | grep -E '^[[:space:]]+' | grep -E '(/opt/homebrew|/usr/local|/tmp/|/var/folders)' || true)"
if [[ -n "$BAD_REFS" ]]; then
  echo "ERROR: Found non-relocated dynamic library references:" >&2
  echo "$BAD_REFS" >&2
  exit 1
fi

echo "=== [5/5] Registering manifest via prepare-media-tools.cjs ==="
node "${PROJECT_ROOT}/scripts/prepare-media-tools.cjs" \
  --source "${BUNDLE_DIR}" \
  --target "mac-${TARGET_ARCH}" \
  --label "FFmpeg ${FFMPEG_VERSION} + whisper.cpp ${WHISPER_VERSION} (mac-${TARGET_ARCH})"

PATH="" "${PROJECT_ROOT}/resources/media-tools/mac-${TARGET_ARCH}/ffmpeg" -hide_banner -filters | grep -q 'whisper'
echo "mac-${TARGET_ARCH} media tools & whisper-cli verified successfully."
