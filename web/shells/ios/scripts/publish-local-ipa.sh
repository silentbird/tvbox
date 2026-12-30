#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IOS_SHELL_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$IOS_SHELL_DIR/../../.." && pwd)"
PROJECT_PATH="$IOS_SHELL_DIR/CineBoxShell.xcodeproj"
DERIVED_DATA="$IOS_SHELL_DIR/DerivedData"
OUT_DIR="$IOS_SHELL_DIR/build"

RELEASE_TAG="latest"
ENGINE_MODE="ksplayer"
VERSION=""
SKIP_TESTS=0
NO_UPLOAD=0
REGENERATE=0

usage() {
  cat <<'EOF'
Usage: publish-local-ipa.sh [options]

Build CineBox iOS unsigned IPA locally with Xcode and publish to GitHub Release.

Options:
  --version <X.Y.Z>   Explicit MARKETING_VERSION (default: auto bump patch above GitHub 'latest')
  --tag <tag>         GitHub Release tag (default: latest)
  --avplayer-only     Build lightweight AVPlayer-only IPA (default: ksplayer dual engine)
  --skip-tests        Skip iOS Simulator unit tests
  --regenerate        Force regenerating CineBoxShell.xcodeproj via XcodeGen
  --no-upload         Build and package IPA locally without uploading to GitHub Release
  -h, --help          Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      VERSION="${2:-}"
      shift 2
      ;;
    --tag)
      RELEASE_TAG="${2:-latest}"
      shift 2
      ;;
    --avplayer-only|--no-ksplayer)
      ENGINE_MODE="avplayer"
      REGENERATE=1
      shift
      ;;
    --skip-tests)
      SKIP_TESTS=1
      shift
      ;;
    --regenerate)
      REGENERATE=1
      shift
      ;;
    --no-upload)
      NO_UPLOAD=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

for cmd in xcodebuild zip /usr/libexec/PlistBuddy; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Required tool not found: $cmd" >&2
    exit 1
  fi
done

if [ "$NO_UPLOAD" -eq 0 ]; then
  if ! command -v gh >/dev/null 2>&1; then
    echo "GitHub CLI (gh) is required for uploading. Install via 'brew install gh' or pass --no-upload." >&2
    exit 1
  fi
  gh auth status >/dev/null
fi

cd "$REPO_ROOT"

# 1. Ensure vendored KSPlayer/FFmpegKit & Xcode project exist
if [ "$ENGINE_MODE" = "ksplayer" ]; then
  if [ ! -f "$REPO_ROOT/ios/Vendor/KSPlayer/Package.swift" ] || [ ! -f "$REPO_ROOT/ios/Vendor/FFmpegKit/Package.swift" ]; then
    echo "==> Fetching vendored KSPlayer & FFmpegKit..."
    sh "$REPO_ROOT/ios/scripts/fetch-ksplayer.sh"
  fi
fi

if [ "$REGENERATE" -eq 1 ] || [ ! -d "$PROJECT_PATH" ]; then
  echo "==> Generating CineBoxShell.xcodeproj ($ENGINE_MODE)..."
  if [ "$ENGINE_MODE" = "avplayer" ]; then
    "$SCRIPT_DIR/generate-project.sh" --avplayer-only
  else
    "$SCRIPT_DIR/generate-project.sh" --ksplayer
  fi
fi

# 2. Resolve version (auto bump patch above current GitHub 'latest' iOS IPA)
if [ -z "$VERSION" ]; then
  RAW_VER="$(grep -E 'MARKETING_VERSION:' "$IOS_SHELL_DIR/project.yml" | head -n 1 | awk '{print $2}' | tr -d '"' || true)"
  BASE_VER="$(printf '%s' "${RAW_VER:-1.0.0}" | awk -F. '{print $1 "." $2}')"
  NEXT_PATCH=1

  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    CURRENT_VER="$(
      gh release view "$RELEASE_TAG" --json assets --jq '.assets[].name' 2>/dev/null \
        | sed -nE 's/^CineBox-iOS-v([0-9]+\.[0-9]+\.[0-9]+).*\.ipa$/\1/p' \
        | sort -t. -k1,1n -k2,2n -k3,3n \
        | tail -n 1 || true
    )"
    if [ -n "$CURRENT_VER" ]; then
      CUR_BASE="$(printf '%s' "$CURRENT_VER" | awk -F. '{print $1 "." $2}')"
      CUR_PATCH="$(printf '%s' "$CURRENT_VER" | awk -F. '{print $3}')"
      if [ "$CUR_BASE" = "$BASE_VER" ] && [ -n "$CUR_PATCH" ]; then
        NEXT_PATCH=$((CUR_PATCH + 1))
      fi
    fi
  fi
  VERSION="${BASE_VER}.${NEXT_PATCH}"
fi

BUILD_NUM="$(printf '%s' "$VERSION" | awk -F. '{print $NF}')"
if ! printf '%s' "$BUILD_NUM" | grep -Eq '^[0-9]+$'; then
  BUILD_NUM="1"
fi

SUFFIX=""
if [ "$ENGINE_MODE" = "avplayer" ]; then
  SUFFIX="-AVPlayer"
fi
IPA_NAME="CineBox-iOS-v${VERSION}${SUFFIX}-unsigned.ipa"

echo "==> Target version: v${VERSION} (build ${BUILD_NUM}), engine: ${ENGINE_MODE}, artifact: ${IPA_NAME}"

# 3. Run unit tests on iOS Simulator
if [ "$SKIP_TESTS" -eq 0 ]; then
  SIM_UDID="$(
    xcrun simctl list devices available \
      | grep -E "iPhone (17|16|15|14)" \
      | head -n 1 \
      | sed -E 's/.*\(([A-F0-9-]+)\).*/\1/' || true
  )"
  if [ -z "$SIM_UDID" ]; then
    SIM_UDID="$(
      xcrun simctl list devices available \
        | grep "iPhone" \
        | head -n 1 \
        | sed -E 's/.*\(([A-F0-9-]+)\).*/\1/' || true
    )"
  fi
  if [ -z "$SIM_UDID" ]; then
    echo "No available iPhone simulator found. Pass --skip-tests to skip unit tests." >&2
    exit 1
  fi
  echo "==> Running CineBoxShellTests on Simulator ($SIM_UDID)..."
  xcodebuild test \
    -project "$PROJECT_PATH" \
    -scheme CineBoxShell \
    -configuration Debug \
    -destination "platform=iOS Simulator,id=$SIM_UDID" \
    -derivedDataPath "$DERIVED_DATA" \
    ONLY_ACTIVE_ARCH=YES \
    CODE_SIGNING_ALLOWED=NO
fi

# 4. Build Release iOS App (arm64, unsigned for sideloading)
echo "==> Building Release iOS App (arm64, unsigned)..."
xcodebuild build \
  -project "$PROJECT_PATH" \
  -scheme CineBoxShell \
  -configuration Release \
  -destination "generic/platform=iOS" \
  -derivedDataPath "$DERIVED_DATA" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=NO \
  MARKETING_VERSION="$VERSION" \
  CURRENT_PROJECT_VERSION="$BUILD_NUM" \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGNING_ALLOWED=NO

APP_PATH="$DERIVED_DATA/Build/Products/Release-iphoneos/CineBox.app"
if [ ! -d "$APP_PATH" ]; then
  echo "Built CineBox.app not found at $APP_PATH" >&2
  exit 1
fi

BUILT_VER="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP_PATH/Info.plist")"
if [ "$BUILT_VER" != "$VERSION" ]; then
  echo "Version mismatch in built Info.plist: expected $VERSION, got $BUILT_VER" >&2
  exit 1
fi

# 5. Package Unsigned IPA
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT
mkdir -p "$OUT_DIR" "$STAGE_DIR/Payload"
cp -R "$APP_PATH" "$STAGE_DIR/Payload/"
IPA_PATH="$OUT_DIR/$IPA_NAME"
rm -f "$IPA_PATH"
(cd "$STAGE_DIR" && zip -qry "$IPA_PATH" Payload)

echo "==> Packaged IPA:"
ls -lh "$IPA_PATH"

if [ "$NO_UPLOAD" -eq 1 ]; then
  echo "==> Skipping GitHub Release upload (--no-upload)."
  exit 0
fi

# 6. Publish to GitHub Release (upload new asset first, then clean older CineBox-iOS-*.ipa on 'latest')
echo "==> Publishing $IPA_NAME to GitHub Release '$RELEASE_TAG'..."
if ! gh release view "$RELEASE_TAG" >/dev/null 2>&1; then
  if [ "$RELEASE_TAG" = "latest" ]; then
    gh release create "$RELEASE_TAG" \
      --latest \
      --title "CineBox Latest Builds" \
      --notes "自动构建的最新客户端安装包（支持 Windows .exe、Android .apk 与 iOS .ipa）。"
  else
    gh release create "$RELEASE_TAG" \
      --title "CineBox $RELEASE_TAG" \
      --generate-notes
  fi
fi

gh release upload "$RELEASE_TAG" "$IPA_PATH" --clobber

if [ "$RELEASE_TAG" = "latest" ]; then
  EXISTING_IPAS="$(
    gh release view "$RELEASE_TAG" --json assets --jq '.assets[].name' \
      | grep -E '^CineBox-iOS-.*\.ipa$' || true
  )"
  for old_name in $EXISTING_IPAS; do
    if [ "$old_name" != "$IPA_NAME" ]; then
      echo "==> Removing previous asset: $old_name"
      gh release delete-asset "$RELEASE_TAG" "$old_name" --yes || true
    fi
  done
fi

echo "==> Published successfully!"
gh release view "$RELEASE_TAG" --json url,assets --jq '{url, iosAssets: [.assets[] | select(.name | startswith("CineBox-iOS-")) | {name, size, updatedAt}]}'
