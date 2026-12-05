#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IOS_SHELL_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$IOS_SHELL_DIR/../../.." && pwd)"

MODE="ksplayer"
for arg in "$@"; do
  case "$arg" in
    --avplayer-only|--no-ksplayer)
      MODE="avplayer"
      ;;
    --ksplayer)
      MODE="ksplayer"
      ;;
    -h|--help)
      echo "Usage: $0 [--ksplayer | --avplayer-only]"
      echo "  --ksplayer       Generate project with KSPlayer (FFmpeg + Metal) + AVPlayer dual engine (default)"
      echo "  --avplayer-only  Generate lightweight zero-dependency project with AVPlayer only"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "xcodegen is not installed. Install via: brew install xcodegen" >&2
  exit 1
fi

cd "$IOS_SHELL_DIR"

if [ "$MODE" = "ksplayer" ]; then
  if [ ! -f "$REPO_ROOT/ios/Vendor/KSPlayer/Package.swift" ] || [ ! -f "$REPO_ROOT/ios/Vendor/FFmpegKit/Package.swift" ]; then
    echo "Vendored KSPlayer/FFmpegKit not found under ios/Vendor; running ios/scripts/fetch-ksplayer.sh..."
    sh "$REPO_ROOT/ios/scripts/fetch-ksplayer.sh"
  fi
  xcodegen generate --spec project.yml
  echo "Generated CineBoxShell.xcodeproj (Dual Engine: KSPlayer + AVPlayer)"
else
  xcodegen generate --spec project-avplayer.yml
  echo "Generated CineBoxShell.xcodeproj (Lightweight: AVPlayer only)"
fi
