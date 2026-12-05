# Project Agent Guidelines

## Docker 自动重建约定

每次修改完 `web/` 下的前端或服务端代码并完成一个版本改动后：

1. 先检查本机 Docker 是否处于运行状态，且 `tvbox-web` 容器正在运行（或 Docker 守护进程可用）：
   ```bash
   docker info >/dev/null 2>&1
   ```
2. 如果 Docker 正在运行，在完成类型检查/构建验证后，**自动执行 Docker 重建**（仅重建 `tvbox` 服务，不重启隧道等附属容器）：
   ```bash
   cd web && docker compose up -d --build --no-deps tvbox
   ```
3. 重建完成后，确认 `tvbox-web` 容器状态正常（`docker ps --filter name=tvbox-web`）并在回复中告知用户 Docker 已同步更新。
4. 如果本机 Docker 未启动，跳过重建并在回复中简单说明即可。
