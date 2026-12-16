# ccem-server

同一个进程提供两样东西：

- `GET /api/env`：远程配置下发（原有功能，行为不变）。
- **自托管 Relay + 手机 H5**（可选）：`/v1/host`、`/v1/client` 两个 WebSocket 端点和 `/app/` 静态页面。桌面与手机都主动外连，relay 只做准入和转发密文。协议见 [`docs/architecture/relay-protocol.md`](../docs/architecture/relay-protocol.md)。

只有在设置了 `CCEM_RELAY=1` 或 `CCEM_RELAY_OWNER_TOKEN`（或数据目录里已有 `owner-token`）时才会挂载 relay；不设置就是原来的 `/api/env` 服务器。

## 环境变量

| 变量 | 说明 |
|---|---|
| `CCEM_RELAY=1` | 启用 relay。首次启动生成主人令牌到 `<数据目录>/owner-token`（0600），只在日志里打印一次 |
| `CCEM_RELAY_OWNER_TOKEN` | 直接指定主人令牌（优先于文件） |
| `CCEM_RELAY_PUBLIC_ORIGIN` | **必填**。手机和桌面访问的地址，例如 `https://relay.example.com`。桌面的持钥证明绑定这个值 |
| `CCEM_RELAY_DATA_DIR` | 数据目录，默认 `server/data`（`relay-state.json`、`owner-token`） |
| `CCEM_TRUST_PROXY` | 在反向代理后面时设为 `1` |
| `HOST` / `PORT` | 监听地址，默认 `127.0.0.1:3000` |

## 桌面通过 HTTP 代理接入

在「远程访问」中填写与 `CCEM_RELAY_PUBLIC_ORIGIN` 一致的 HTTPS 地址和访问令牌，打开「代理与目标 IP」。已连接时先点「更改」。

- **HTTP 代理**填写本机可访问的 HTTP CONNECT 代理，例如 `http://127.0.0.1:17890`。支持无认证代理，暂不支持 SOCKS 或代理账号密码。
- **Relay 目标 IP** 仅在需要绕过域名解析时填写，例如代理能访问的 Tailscale IP。端口取自 Relay 地址。留空时由代理解析域名。也可以只填 IP，直接连接该地址。

证书校验、主机验证和配对链接始终使用原域名。设置仅影响本机桌面到 Relay 的连接，手机仍需能访问原地址。代理不可用时不会回退到直连。关闭开关并连接即可清除这两项设置。

## 方案 A：VPS + 域名（推荐）

前提：一台有公网 IP 的 VPS，一个解析到它的域名（如 `relay.example.com`），开放 80/443。

```bash
git clone https://github.com/Genuifx/ccem.git && cd ccem/server
cp deploy/.env.example deploy/.env      # 把 RELAY_DOMAIN 改成你的域名
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.yml logs ccem-server | grep -A1 "owner token"
```

Caddy 自动申请证书。之后点桌面端 Workspace 顶栏的远程访问胶囊，填 `https://relay.example.com` 和上面的令牌即可。

忘了令牌：`docker compose -f deploy/docker-compose.yml exec ccem-server cat /data/owner-token`。
轮换令牌：删除该文件后重启容器，然后在桌面端重新填写。已配对的手机不受影响。

## 方案 B：没有 VPS

在家里常开的机器或 NAS 上运行，再用隧道暴露 HTTPS：

```bash
cd ccem && pnpm install
CCEM_RELAY=1 CCEM_RELAY_PUBLIC_ORIGIN=https://<隧道域名> PORT=3000 pnpm --filter ccem-server start
```

- **Tailscale Serve（只在自己的 tailnet 内可访问，单人自用推荐）**：`tailscale serve --bg 3000`，`CCEM_RELAY_PUBLIC_ORIGIN` 填 `https://<机器名>.<tailnet>.ts.net`。手机要装 Tailscale 并保持连接；relay 不暴露到公网。
- **Tailscale Funnel**：`tailscale funnel 3000`，地址同上，但会**公开到互联网**，只在手机无法常驻 Tailscale 时使用。
- **Cloudflare Tunnel**：`cloudflared tunnel --url http://127.0.0.1:3000`（或命名隧道绑定自己的域名）。WebSocket 默认可用；relay 每 20s 发应用层心跳，低于 Cloudflare 的 100s 空闲超时。

隧道在本机终止 TLS 时设 `CCEM_TRUST_PROXY=1`。

## 方案 C：已有 nginx + pm2 部署

在原有 `location` 之外补上 WebSocket 升级，并让 pm2 带上 relay 环境变量：

```nginx
location ~ ^/v1/(host|client)$ {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 120s;   # 必须大于 relay 的 20s 心跳
}
location /app/ {
    proxy_pass http://127.0.0.1:3000;
}
```

```bash
CCEM_RELAY=1 CCEM_RELAY_PUBLIC_ORIGIN=https://relay.example.com CCEM_TRUST_PROXY=1 pm2 restart ecosystem.config.cjs --update-env
```

H5 静态资源：`pnpm --filter @ccem/mobile-web build && rsync -a --delete apps/mobile-web/dist/ server/public/app/`。

## 大陆服务器提示

- 使用 80/443 对外提供网站服务的大陆服务器需要 ICP 备案，否则会被拦截。没有备案可以用香港或海外 VPS，或者改用非标准端口（例如 `https://relay.example.com:8443`，同时修改 Caddy 和 `CCEM_RELAY_PUBLIC_ORIGIN`）。
- H5 不依赖任何境外 CDN，所有资源同源加载。
- 推送：iOS 只有「添加到主屏幕」的 PWA 才能收到 Web Push；国内无 GMS 的安卓机基本收不到，请在桌面端配置企微 / Telegram 通知作为降级。

## Relay 能看到什么

relay 看不到会话内容和配对码（配对码只在二维码链接的 `#` 片段里，浏览器不会发给服务器；会话内容端到端加密）。它能看到元数据：哪台设备何时连接了哪台主机、流量大小。H5 由 relay 托管，因此 relay 本身被攻陷时可以下发恶意前端——自托管场景下运营者就是你自己，页面启用了严格 CSP。

## 重置

- 删除 `<数据目录>/relay-state.json`：所有设备需要重新配对。
- 删除 `<数据目录>/owner-token`：所有桌面需要重新填写令牌。

## 测试

```bash
pnpm --filter ccem-server test
```
