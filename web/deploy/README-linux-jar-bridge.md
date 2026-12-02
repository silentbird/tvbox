# Linux (Ubuntu 24.04 x86_64 / ARM64) 部署 Android JAR 桥接指南

适用场景：在支持 `binder_linux` / `binderfs` 的 Linux VPS（如腾讯云 Ubuntu 24.04 `6.8.x` 内核、4 GB 内存、无 `/dev/kvm`）上，通过 Docker 运行轻量 **Redroid（容器化 Android 11，约 400～600 MB 内存）** 承载饭太硬 / 肥猫 / 王二小等 `.jar` 源。

**全自动下载 + 安装 + 自愈**：`docker compose up -d` 启动后，`tvbox` 容器会自动连接 `redroid:5555`、从 GitHub Release 自动下载 `TVBox_debug-java64.apk`（国内网络直连失败会自动回退 `gh-proxy.com`）、安装进 Redroid 并拉起 `SpiderBridgeService`。无需手动传 APK，也无需跑额外脚本。

---

## 1. 宿主机一次性配置开机加载 `binder_linux`（仅做一次）

```bash
echo "binder_linux" | sudo tee /etc/modules-load.d/tvbox-binder.conf
echo 'options binder_linux devices="binder,hwbinder,vndbinder"' | sudo tee /etc/modprobe.d/tvbox-binder.conf
```

---

## 2. 复制 Linux 专用 `.env` 并启动

```bash
cd /path/to/tvbox/web
cp .env.linux.example .env
# 编辑 .env 设置 TVBOX_PASSWORD（x86_64 如需跑带 ARM64 .so 壳的饭太硬/王二小，将 REDROID_IMAGE 改为含 libndk_translation 的镜像）
docker compose up -d --build
```

查看自动初始化日志：

```bash
docker logs -f tvbox-web
# 依次出现：
#   [jar-bridge] 本地未找到 APK，正在自动下载: ...
#   [jar-bridge] SpiderBridge APK 自动下载完成 ...
#   [jar-bridge] Redroid SpiderBridge 自动就绪 (http://redroid:9978, Android 11, ...)
```

打开 Web 端 **「设置」→「Android JAR 爬虫桥接」**：状态徽章显示绿色 **`运行中`**，即可直接使用饭太硬 / 肥猫 / 王二小等全部 `.jar` 站点。
