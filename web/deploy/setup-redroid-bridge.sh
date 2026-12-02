#!/usr/bin/env bash
set -euo pipefail

# 在 Ubuntu 24.04 (Linux 6.8+) VPS 上配置持久化 binder_linux、
# 等待 tvbox-redroid 容器启动完成、自动安装 SpiderBridge APK 并启动后台 HTTP 服务。
#
# 用法：
#   bash deploy/setup-redroid-bridge.sh /path/to/TVBox_debug-java64.apk

APK_PATH="${1:-./data/TVBox_debug-java64.apk}"
ADB_TARGET="${ADB_TARGET:-127.0.0.1:5555}"
PKG="com.github.tvbox.osc.jun"
SERVICE="${PKG}/com.github.tvbox.osc.server.SpiderBridgeService"

echo "==> 1. 配置 binder_linux 开机自动加载"
if [ "$(id -u)" -eq 0 ] || command -v sudo >/dev/null 2>&1; then
  SUDO=""
  [ "$(id -u)" -ne 0 ] && SUDO="sudo"
  $SUDO modprobe binder_linux devices="binder,hwbinder,vndbinder" || true
  echo "binder_linux" | $SUDO tee /etc/modules-load.d/tvbox-binder.conf >/dev/null
  echo 'options binder_linux devices="binder,hwbinder,vndbinder"' | $SUDO tee /etc/modprobe.d/tvbox-binder.conf >/dev/null
fi

if ! command -v adb >/dev/null 2>&1; then
  echo "未检测到 adb，正在安装 android-tools-adb..."
  sudo apt-get update && sudo apt-get install -y adb
fi

echo "==> 2. 连接 Redroid (${ADB_TARGET}) 并等待 Android 启动完成"
for i in $(seq 1 45); do
  adb connect "${ADB_TARGET}" >/dev/null 2>&1 || true
  BOOTED="$(adb -s "${ADB_TARGET}" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)"
  if [ "${BOOTED}" = "1" ]; then
    echo "Redroid 已完成启动！"
    break
  fi
  sleep 2
done

if [ "${BOOTED:-}" != "1" ]; then
  echo "错误：等待 Redroid 启动超时，请检查 docker logs tvbox-redroid"
  exit 1
fi

echo "==> 3. 安装 SpiderBridge APK (${APK_PATH})"
if [ ! -f "${APK_PATH}" ]; then
  echo "错误：找不到 APK 文件 ${APK_PATH}"
  echo "请先从开发机拷贝 android/app/build/outputs/apk/java64/debug/TVBox_debug-java64.apk 到 ${APK_PATH}"
  exit 1
fi
adb -s "${ADB_TARGET}" install -r -g "${APK_PATH}"

echo "==> 4. 启动 SpiderBridgeService"
adb -s "${ADB_TARGET}" shell am start-foreground-service -n "${SERVICE}" 2>/dev/null \
  || adb -s "${ADB_TARGET}" shell am startservice -n "${SERVICE}"

echo "==> 5. 检查 /bridge/health"
for i in $(seq 1 15); do
  if RESP="$(curl -fsS http://127.0.0.1:9978/bridge/health 2>/dev/null)"; then
    echo "SpiderBridge 就绪: ${RESP}"
    exit 0
  fi
  sleep 1
done

echo "警告：SpiderBridgeService 已拉起，但 http://127.0.0.1:9978/bridge/health 暂未响应，请执行 adb -s ${ADB_TARGET} logcat 排查。"
exit 1
