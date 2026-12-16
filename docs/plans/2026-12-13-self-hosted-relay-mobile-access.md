# CCEM 自托管 Relay：手机 / H5 多设备访问桌面会话 — 调研与分阶段计划

- 日期：2026-12-13
- 模式：complex-feature-dev-mode（本文件是规划交付，尚未实现）
- 关联：[`docs/research/external-control-and-session-links.md`](../research/external-control-and-session-links.md)（2026-06，本机 control server）、[`docs/integrations/hermes-remote-bridge.md`](../integrations/hermes-remote-bridge.md)

## 0. 结论先行

- 做一个**单节点、可私有部署的「哑管道」relay**。桌面端和手机都只**主动外连** relay，relay 只负责准入（主人令牌 / 一次性邀请 / 设备凭证），然后转发**端到端加密**的帧。会话的唯一事实来源仍是桌面端的 native event log。
- 客户端先做 **H5/PWA**，由 relay 同源托管：大陆网络可用，手机相机扫码直接打开，不需要应用商店。原生 App 后置，复用同一协议。
- 桌面端新增 `relay_host` 模块：外连 relay、维护 E2EE 会话、把手机的 RPC 交给与本机 control server **共用的方法实现**，按 principal 区分白名单。
- 交互：Workspace 侧边栏头部一个「远程访问」入口加 popover（配置 relay、展示配对二维码、管理设备），不新开页面。
- 交付顺序：P0 协议与加密互通 spike → P1 relay 服务端 → P2 桌面端 host → P3 H5 MVP → P4 实时推送与通知 →（可选）P5 原生 App / LAN 直连。

## 1. 需求建模

**用户可见变化**

1. 用户在自己的 VPS 上 `docker compose up -d` 部署 ccem-server（含 relay 与 H5）。
2. 桌面端「远程访问」popover 填 relay 地址和主人令牌，状态变为在线。
3. 点「添加设备」出二维码，手机相机扫码直接打开 H5 完成配对。
4. 手机上能看到同一 relay 下所有已配对的桌面、会话列表与状态；打开会话看实时 transcript；继续输入、审批权限、回答提问、停止会话、新建会话。
5. 多部手机、平板、浏览器可同时连同一台桌面；桌面端随时可移除设备。另一台电脑用浏览器打开同一个 H5（复制配对链接）也能操作，不需要额外功能。

**主路径**：桌面配置 relay → 生成二维码 → 手机扫码配对 → 手机看到会话 → 在手机上审批一次权限请求 → 桌面 transcript 同步可见，并标明来自哪台设备。

**完成标准（v1）**

- 主路径在真实 iPhone Safari 和 Android Chrome 上走通。
- relay 的日志和抓包里看不到会话明文和配对码。
- 移除设备后，该设备立即断开且无法重连。
- 桌面断网重连、手机切后台再回来，都能按游标补齐事件，不丢不重。

**前提与假设**

- A1 单一主人（个人多设备，**2026-12-13 已与用户确认**）：一个 relay 部署只服务一个主人，可挂多台桌面、多部手机或浏览器。「共享」指的是同一个人在自己的设备之间共享。团队共享不在考虑范围内，以后也不做。
- A2 只覆盖 Workspace 的 native 会话（Claude/Codex 等结构化会话），不覆盖 tmux/终端型会话的 PTY 画面。
- A3 桌面在线才能操作；笔记本合盖或离线时，手机只显示本地缓存的最后快照。

**明确不做**：团队多租户，以及把会话分享给其他人。

**非目标（v1）**：应用商店原生 App、手机直连桌面的 LAN 模式、服务端托管离线历史、手机端文件浏览与编辑、终端 PTY 串流、图片附件上传、一台桌面同时连多个 relay。

## 2. 现状侦察：已有什么、缺什么

| 能力 | 现状 | 位置 | 对 relay 的意义 |
|---|---|---|---|
| 远程配置服务器 | express 5 + helmet + rate-limit，`GET /api/env` 下发加密环境，pm2 部署；不是 relay | `server/index.js` | 作为 relay 的宿主进程扩展，复用安全中间件、trust proxy 解析与部署方式 |
| 本机控制面 | loopback JSON-RPC，Bearer token，方法白名单，Host/Origin 校验；已有 list/get/getEvents/sendInput/createSession/cron | `src-tauri/src/external_control.rs` | 方法实现可复用，需要抽出与 principal 无关的分发层 |
| 受限 principal 先例 | Hermes bridge 用独立 token 走受限 RPC | `hermes_bridge/`、`external_control.rs` 的 `bridge_authorized` 分支 | 「移动设备」是第三种 principal |
| 会话事件 | sqlite native event log，`seq` 游标、gap 检测、分页 replay | `event_bus.rs`、`native_event_log.rs`、`native_runtime.rs` 的 `replay_events_limited` / `replay_event_page` | 断线续传天然适配；目前没有推送订阅，桌面 UI 也靠分页轮询 |
| 交互动作 | `respond_to_permission`、`respond_to_prompt`（带 `expectedAttentionSeq` 乐观并发）、`stop_session`、input queue / steer | `native_runtime.rs`、`native_runtime/steering.rs` | 手机审批、停止只需暴露成 RPC |
| 注意力状态 | 每个会话的 `attention_kind`（权限、提问等） | `workspace_decorations.rs` | 列表徽标与推送触发条件 |
| 远程投影 | 面向 IM 的事件摘要（title/text） | `remote_bridge.rs` | 推送文案与降级通知可复用 |
| 外连 WebSocket | tungstenite 阻塞线程，指数退避，ping | `wecom/mod.rs` 的 `run_bot_loop` | host 连接照搬这个模式 |
| transcript 归约 | 事件 → `ConversationMessageData`，只有 type 级依赖 | `src/components/workspace/workspaceEventTranscript.ts` | H5 可直接复用，与桌面语义一致 |
| 二维码 | `qrcode.react` 已在依赖中 | `apps/desktop/package.json` | 配对二维码直接用 |
| 后台服务闸门 | dev 实例默认关闭共享的后台服务 | `dev_instance.rs`、`lib.rs` | relay host 在 dev 实例里必须与正式版隔离身份和配置（见 D5） |

**缺口**

- 没有公网可达的通道。2026-06 的研究文档明确写了「不支持 remote callers」，control server 只绑 loopback。
- 没有设备身份、配对、吊销模型。
- 权限审批、提问回答、停止会话还没有外部 RPC。
- `clientMessageId` 并不对所有 provider 去重（`event_bus.rs` 中 `InputOperation` 的注释和 `hermes-remote-bridge.md` 都有记录）。移动网络会重试，RPC 层必须自己做幂等。
- `UserPrompt` 没有来源字段，桌面看不出某条输入来自手机。

## 3. 外部调研

### 3.1 候选方案

| # | 方案 | 代表 | 适用前提 | 主要风险 |
|---|---|---|---|---|
| C1 | **拼接式哑管道 + E2EE**：两端外连 relay，relay 配对后转发密文帧；二维码固定桌面公钥 | Orca（stablyai/orca 的 `cloud/`） | 桌面是唯一事实来源，桌面在线才有意义 | 桌面离线时没有历史；握手要自己实现 |
| C2 | **加密邮箱 / 同步服务**：客户端把加密 blob 存在服务器，手机离线也能看历史 | Happy（slopus/happy-server） | 需要离线浏览历史，桌面经常离线 | 服务端变成同步引擎（约 1.2 万行），事实来源一分为二 |
| C3 | **厂商托管，仅 TLS**：本地进程向厂商 API 轮询，厂商保存 transcript | Claude Code Remote Control | 不要求自托管 | 无法私有部署，中转方能看到明文 |

**推荐 C1，并大幅简化**：单节点；host 一条 WebSocket 多路复用；注册表用 JSON 文件。ccem 的 native event log 已经有 seq 游标与 gap 检测，C1 只需要把这套语义搬到加密通道上。C2 会在服务端再复制一份事件存储；C3 不满足私有部署。

### 3.2 Orca 的真实做法（技术线）

- 结构：`cloud/packages/relay-contract` 是 relay、桌面、手机共用的线协议（帧、关闭码、准入预算）；`cloud/apps/relay` 是 director + cell，约 3.2 万行 TS（hono、ws、tweetnacl、jose、zod、pg）；`cloud/apps/push` 是持有 APNs key 的推送网关。
- 握手：host 用 X25519 长期密钥发 `HostHello`，relay 用临时密钥封装 challenge，host 证明持有私钥。手机首次用 `invite`、之后用 `resume` 凭证接入。relay 通过 `ConnectionOpen{connId, connTicket}` 通知 host 另开一条数据 socket 做拼接。
- 配对二维码（`mobile-relay-pairing-offer.ts`）：`{endpoint, deviceToken, publicKeyB64, relay:{cellUrl, relayHostId, inviteToken, inviteExpiresAt}}`。手机固定桌面公钥，relay 无法中间人。
- E2EE：v1 是 NaCl box（X25519 + XSalsa20-Poly1305）；v2 加了 transcript 哈希、双向密钥、可选 AES-GCM 和压缩帧。
- 限额（`protocol-limits.ts`）：邀请 10 分钟、5 次；每 host 8 条连接；resume 30 天；控制面 15s ping、75s 静默超时；单帧 8 MiB。
- 关闭码：4401 凭证错、4404 host 离线、4408 对端掉线、4409 错误节点、4429 超限、4503 排空。
- Orca 还有浏览器客户端（`src/renderer/src/web/runtime/security/web-e2ee.ts`），说明 H5 走同一套 E2EE 可行。

### 3.3 自托管本身怎么做（产品线）

- **Orca PR #22057**「support self-hosted mobile relays」（2026-09-21 提交，截至 2026-12-13 仍未合并）：Settings → Mobile 里在「官方 Relay / 自托管 Relay / LAN」之间选择。自托管填 URL 和 access key，key 存系统钥匙串，不出现在设置、状态和二维码里。**手机端协议不变，relay 地址放在加密的配对信息里。** 已配对的手机保持各自的 provider，改配置立即作废当前二维码。服务端新增 `POST /v1/host-token`，用主人 access key 换短期 host token。
- **zlxlabs/orca-relay-selfhost**：VPS + Docker + Caddy（自动 HTTPS，屏蔽 `/v1/admin`）。坑：没有账号白名单，知道地址的人都能蹭带宽。
- **Happy**：二维码里放一次性公钥，手机批准后电脑拿到 token；自托管版用 PGlite，无需 Postgres。已知坑：手机 App 连不上自托管服务器（slopus/happy#501），根源是服务器地址要在客户端手动配置。
- **Claude Code Remote Control**：只外连 443，不开监听端口；终端给出会话 URL 和二维码；手机端会话列表里在线显示绿点；断网后一段时间内可恢复。

**借鉴的产品行为**：桌面一个地方完成全部配置；手机只扫码，不手填服务器地址；二维码一次性、短时效，配置变更立即作废；设备列表可以逐个吊销；在线状态一眼可见。

### 3.4 反面证据与被排除的方向

- **不照搬 Orca 的规模**：director/cell、Postgres、lease、fence broker 服务于多区域 SaaS，个人私有部署用不上。
- **不让客户端手填服务器地址**（Happy #501 的教训）：relay 地址只放在配对链接里。
- **推送有硬限制**：iOS 的 Web Push 只对「添加到主屏幕」的 PWA 生效（iOS 16.4+），Safari 标签页收不到；国内无 GMS 的安卓机上，Chrome 推送依赖的 FCM 基本不可用。所以推送必须有降级，复用现有企微 / Telegram 通知通道。
- **WebCrypto 的 X25519 需要 iOS 17+、Chrome 133+、Firefox 130+**：H5 用纯 JS 的 noble 库，不依赖浏览器的曲线支持。
- **原生 App 的系统推送需要发布者的 APNs/FCM 凭证**，和「完全自托管」天然冲突（Orca 也是由官方推送网关持有 APNs key）。所以原生 App 后置。
- **H5 由 relay 托管，意味着 relay 能下发 JS**：被攻陷的 relay 可以投毒前端、窃取设备密钥。自托管场景下 relay 运营者就是用户本人，可以接受；文档写明威胁模型，后续可选固定来源的前端或原生壳。

### 3.5 与仓库现状的冲突

- 2026-06 的研究结论是「不支持 remote callers」。本方案不改 loopback server，远程调用走独立 principal + E2EE 通道。也就是把那条结论从「不支持」改为「只通过 relay principal 支持」。
- Orca 的 relay 用 TS + hono；仓库的 `server/` 是 JS + express 5 + `node --test`。跟随仓库，继续用 express 5，只新增 `ws`。
- Workspace 侧边栏的 `headerEntry` 插槽目前只在 `complex/lead-module` 分支（主理人功能）里，main 上还没有。两个功能会改同一处，需要协调合入顺序。

### 3.6 查了哪些线

- 一手资料：Orca 源码（relay-contract、pairing offer、E2EE primitives 与 handshake、cloud README、mobile README）、Orca PR #22057、caniuse 的 X25519 支持表。
- 行业案例：Orca、Happy、Claude Code Remote Control、zlxlabs 自托管方案。
- 反面证据：Happy 自托管 bug、iOS Web Push 限制、WebCrypto 曲线支持、Orca 自托管 PR 长期未合并。
- 未查：Tauri mobile / Capacitor 原生壳（P5 再评估）；Noise 协议现成库的 TS 与 Rust 互通（P0 改用极简自写握手 + 共享测试向量覆盖）。

## 4. 方案拷问结论（关键决策）

- **D1 拓扑**：拼接式哑管道（C1）。桌面用一条 host WebSocket 多路复用所有手机连接（帧带 `connId`），不做 Orca 的「每个手机一条数据 socket」。代价是多台手机共享一条 socket 的队头阻塞，个人场景可以忽略。
- **D2 安全**：relay 面向公网，而手机能让桌面跑 agent（包括 yolo 模式）。所以**relay 必须无法向桌面注入命令**，这决定了 E2EE 是必选项。
  - 传输层 TLS（wss），外加设备与桌面之间的 E2EE。
  - 桌面长期公钥通过二维码固定在手机上，relay 无法冒充桌面。
  - 设备长期公钥在配对时登记到桌面，之后每次握手都要用到，relay 无法冒充设备。
  - relay 只做准入：主人令牌（注册 host）、一次性邀请（首次配对）、设备凭证（重连）。吊销后 relay 和桌面两侧都拒绝。
  - relay 仍能看到元数据：哪台设备何时连了哪台主机、流量大小。文档如实写明。
- **D3 客户端**：先做 H5/PWA，由 relay 同源托管。大陆网络下 GitHub Pages 不稳定；同源省掉 CORS 和 Origin 白名单；相机扫码直接打开，不需要 App 内扫码器；Web Push（VAPID）可以自托管。原生 App 放到 P5，复用协议。
- **D4 服务端位置**：扩展现有 `server/`（已在 pnpm workspace 内），同一进程提供 `/api/env`（不动）、relay 和 H5 静态资源，并提供 Docker + Caddy 一键部署。只有配置了主人令牌时 relay 才挂载。
- **D5 桌面集成**：新模块 `relay_host/`。从 `external_control.rs` 抽出按 principal 分发的 `control_api.rs`：loopback server（LocalAdmin）、Hermes（Bridge）、relay（MobileDevice）共用实现，各有白名单。
  - hostId 由桌面长期公钥派生（`hostId = base64url(sha256(HS.pub))` 截断），连接时还要做持钥证明（见 6.1）。不同身份天然是不同 hostId，只有同一身份重连才会顶替旧连接。
  - 启动条件：该实例的 relay 配置存在且已启用。dev 实例只有显式设置 `CCEM_RELAY_HOST_DIR=<worktree>/.artifacts/relay-host` 时才启用 relay host，身份和配置都放在该目录，不读正式版的 `~/.ccem/relay/`，所以既不会抢正式版的 hostId，也不需要打开全部后台服务。
- **D6 实时性**：P3 先用游标轮询（会话页约 1s 调一次 `getEventPage`，列表页约 3s 调一次 `listSessions`），只在 H5 前台时进行。P4 加桌面侧订阅推送 `ccem.events.subscribe`，游标语义不变，客户端只换数据源。
- **D7 幂等**：所有变更型 RPC 带 `clientRequestId`，桌面按 `(deviceId, clientRequestId)` 缓存结果 10 分钟。权限与提问沿用 `requestId` / `expectedAttentionSeq` 的先到先得，后到者得到 `ALREADY_RESOLVED`。
- **D8 通知**：P4 做 Web Push。VAPID 密钥由 relay 生成并持有，推送订阅也存在 relay。桌面通过 host socket 发 `push` 请求，只带类别和主机名，不带会话内容。国内安卓机和未加主屏的 iOS 走现有企微 / Telegram 通知降级。加密推送正文是后续加固项。

## 5. 目标架构

```mermaid
flowchart LR
  subgraph Phone["手机 / 平板 / 浏览器 (H5 PWA)"]
    UI["H5 UI"] --> PC["relay-protocol client<br/>(E2EE + JSON-RPC)"]
  end
  subgraph VPS["用户自己的 VPS"]
    Caddy["Caddy (HTTPS / WSS)"] --> Srv["ccem-server (express 5 + ws)"]
    Srv --> Env["/api/env (现有远程配置)"]
    Srv --> Relay["/v1/host, /v1/client (准入 + 转发密文)"]
    Srv --> Static["/app (H5 静态资源)"]
    Relay --> Store[("data/relay-state.json")]
  end
  subgraph Desktop["CCEM Desktop (每台电脑一个 host)"]
    RH["relay_host (tungstenite 外连)"] --> E2E["E2EE 会话 (每个 connId)"]
    E2E --> API["control_api (MobileDevice principal)"]
    Loop["external_control (loopback)"] --> API
    API --> NR["NativeRuntimeManager"]
    NR --> Log[("native event log (sqlite)")]
  end
  PC -- "wss 外连" --> Caddy
  RH -- "wss 外连" --> Caddy
```

## 6. 协议草案 v1（P0 定稿为 `docs/architecture/relay-protocol.md`）

### 6.1 relay 外层帧（relay 可见）

**host socket**：`wss://<relay>/v1/host`

- 升级请求头：`Authorization: Bearer <ownerToken>`、`X-CCEM-Host-Key`（`HS.pub`）、`X-CCEM-Host-Label`、`X-CCEM-Relay-Protocol: 1`。relay 由 `HS.pub` 算出 hostId，不接受客户端自报的 ID。
- 持钥证明：relay 首帧发 `challenge{relayEphPub, nonce}`，host 回 `proof = HMAC-SHA256(X25519(HS, relayEph), "ccem-relay-host-proof/v1" ‖ nonce ‖ relayOrigin)`，relay 用 `X25519(relayEph, HS.pub)` 校验。即使主人令牌泄露，别人也无法顶替已有的 host，最多只能新注册一个 host 消耗带宽。
- 同一 hostId 已有在线连接时，新连接生效，旧连接以 4409 `superseded` 关闭。这只会发生在同一身份重连时；被顶掉的一方至少退避 60s，并在 UI 显示「已被另一实例占用」。
- relay → host：`hello-ack`、`open{connId, deviceId, kind: invite|resume}`、`data{connId, d}`、`closed{connId, code}`、`invite-created{reqId, token, expiresAt}`、`result{reqId, ok, code?}`、`ping`。
- host → relay：`proof`、`data{connId, d}`、`close{connId, code}`、`invite-create{reqId}`、`pair-commit{reqId, deviceId}`、`device-revoke{reqId, deviceId}`、`push{reqId, deviceIds, category, hostLabel}`（P4）、`pong`。
- 吊销以桌面为准：桌面先在本地把设备标为已吊销（之后 E2EE 认证必定失败），再通知 relay。relay 不可达时写入吊销 outbox，重连后补发。

**client socket**：`wss://<relay>/v1/client`。浏览器 WebSocket 不能带自定义头，凭证放在首帧，5s 内收不到就断开。

- 首帧 `auth{v:1, mode:"invite", hostId, inviteToken}`：relay 校验后创建一个 **pending** 设备，回 `auth-ok{deviceId, deviceSecret, hostOnline}`，relay 只存 `sha256(deviceSecret)`。host 完成 E2EE 认证（核对 pairingCode）后发 `pair-commit{deviceId}`，设备才转为正式；邀请过期、连接断开或 host 离线时，pending 设备直接丢弃，不会留下半注册的设备。
- 首帧 `auth{v:1, mode:"resume", hostId, deviceId, deviceSecret}`：回 `auth-ok{hostOnline}`。
- 之后 `data{d}` 双向转发；host 上下线时 relay 推 `presence{hostOnline}`。
- 凭证一律不进 URL query，避免进访问日志；`Origin` 必须是 relay 自身的 origin。

**关闭码**（对齐 Orca，方便排障）：4401 凭证无效、4403 设备已吊销、4404 host 离线、4408 对端断开、4409 被顶替、4413 帧过大、4429 超限。

**限额初值**：单帧 1 MiB；每 host 同时 8 个设备连接；邀请 10 分钟、5 次尝试；未认证连接 5s 超时；应用层 ping 20s（低于 Cloudflare 的 100s 和 nginx 默认的 60s 空闲超时），60s 无响应判定断开；握手按 IP 限速。某个连接的发送缓冲超过 4 MiB（手机网络太慢）时，relay 以 4429 断开它；客户端重连后按游标补齐，所以丢弃是安全的。

### 6.2 配对链接（二维码内容）

`https://<relay>/app/#pair=<base64url(JSON)>`，JSON 为 `{v:1, r:relayOrigin, h:hostId, hl:hostLabel, k:hostStaticPub, i:inviteToken, c:pairingCode, e:expiresAt}`。

- 放在 URL fragment 里：浏览器不会把 `#` 之后的内容发给服务器，所以 relay 看不到 `pairingCode`。relay 只会在 auth 帧里看到 `inviteToken`，这是有意的。
- 手机相机扫码直接打开 H5，H5 读取后立即 `history.replaceState` 清掉 fragment。
- H5 必须校验 `h` 等于由 `k` 派生的 hostId，不一致就拒绝配对。
- 二维码一次性：配对成功、10 分钟过期、或桌面改了 relay 配置时立即作废，popover 里的二维码同步消失。

### 6.3 E2EE 握手（relay 不可见）

密钥：桌面长期 X25519 密钥 `HS`；设备长期 X25519 密钥 `DS`（配对时在手机上生成，存 IndexedDB）；每条连接两端各一个临时密钥 `HE` / `DE`。

1. 设备 → 桌面：`hello{v:1, de:DE.pub, ds:DS.pub, n_d}`
2. 桌面 → 设备：`ready{v:1, he:HE.pub, n_h}`
3. 双方计算：
   - `dh1 = X25519(DE, HS)`：只有真桌面算得出（手机固定了 `HS.pub`）。
   - `dh2 = X25519(DE, HE)`：前向保密。
   - `dh3 = X25519(DS, HE)`：只有持有设备私钥的一方算得出。resume 时桌面核对 `ds` 与登记值一致。
   - `th = SHA-256("ccem-relay-e2ee/v1" ‖ hostId ‖ HS.pub ‖ DS.pub ‖ DE.pub ‖ HE.pub ‖ n_d ‖ n_h)`
   - `(k_d2h, k_h2d) = HKDF-SHA256(ikm = dh1‖dh2‖dh3, salt = th, info = "ccem/v1/keys")`，共 64 字节。
4. 每帧用 XChaCha20-Poly1305 加密，nonce 来自各方向内的递增计数器，AAD 为 `th`。计数器必须严格 +1，否则断开：WebSocket 本身有序，乱序只可能是篡改或重放。
5. 第一条加密消息用于认证：
   - 配对：`{type:"auth", mode:"pair", pairingCode, label}`。pairingCode 为 128-bit 随机值，桌面用常量时间比较核对，一次性使用；桌面自己也限制每个邀请最多 5 次失败（不依赖 relay 执行限额），然后登记 `{deviceId, DS.pub, label, createdAt}`。
   - 重连：`{type:"auth", mode:"resume"}`，身份已由 `dh3` 证明。
   - 桌面回 `{type:"auth-ok", hostLabel, hostVersion, capabilities}` 或 `{type:"auth-error", code}`。

实现：TS 端用 `@noble/curves`（x25519）、`@noble/ciphers`（xchacha20poly1305）、`@noble/hashes`（hkdf、sha256），纯 JS，iOS 16 也能跑。Rust 端用 `x25519-dalek`、`chacha20poly1305`、`hkdf`，以及已有的 `sha2`、`rand`。两端共用一份测试向量 `packages/relay-protocol/test-vectors/e2ee-v1.json`，各自的测试都读它。

### 6.4 加密通道内的 RPC

- JSON-RPC 2.0；单条明文不超过 512 KiB；事件分页 `limit` 默认 100。
- 变更型调用必须带 `clientRequestId`（见 D7）。
- MobileDevice 白名单（v1）：
  - 读：`ccem.health`、`ccem.workspace.listSessions`、`ccem.workspace.getSession`、`ccem.workspace.getEventPage`（新增）、`ccem.workspace.listProjects`（新增，返回最近工作目录）、`ccem.environment.list`（新增，只返回名称与模型，**绝不返回密钥**）、`ccem.cron.list`
  - 写：`ccem.workspace.createSession`、`ccem.workspace.sendInput`、`ccem.workspace.respondPermission`（新增）、`ccem.workspace.respondPrompt`（新增）、`ccem.workspace.stopSession`（新增）、`ccem.cron.trigger`
  - 明确不开放：环境改名与删除、router 设置、`openSession`、浏览器 smoke、任何密钥或配置写入。
- 远程新建会话默认不允许 `yolo`，由桌面 popover 里的开关放开。
- 每次远程写操作都写入诊断日志（设备名、方法、runtimeId）。`UserPrompt` 新增可选字段 `origin`（serde default，向后兼容），桌面 transcript 显示「来自 iPhone」。

## 7. 交互设计

**桌面端**，遵循「Workspace 侧边栏入口 + popover，不做独立页面」：

- 侧边栏头部一个「远程访问」图标按钮，带状态点。灰：未配置；绿：在线；黄：重连中；红：被占用或令牌错误。
- 复用 `complex/lead-module` 分支给 `ProjectTree` 加的 `headerEntry` 插槽；如果那个分支还没合入，就在 P2 一并引入这个插槽。

popover 只展示当前状态需要的区块：

- 未配置：Relay 地址、访问令牌、[连接]。连接失败时就地给出原因：无法访问、令牌错误或证书错误。
- 已连接：主机名（可改）；[添加设备] → 二维码 + [复制链接] + 倒计时；设备列表（名称、最近在线、[移除]）；「允许手机以 yolo 模式新建会话」开关；[断开]。

**H5**（移动优先；shadcn/ui + Tailwind；中文默认；Hugeicons）：

- 首页：有多台桌面时先选主机。会话列表按「需要处理 / 运行中 / 最近」分组，每行显示 provider、标题、项目、状态和注意力徽标。
- 会话页：transcript（直接复用桌面的 `workspaceEventTranscript.ts` 归约逻辑）。有待处理的权限或提问时，在输入框上方固定一张处理卡片（允许/拒绝、选项回答）。底部是输入框，菜单里有「停止」。
- 新建会话：依次选项目（最近目录）、provider、环境、权限模式，再填首条提示。
- 状态：主机离线（显示本地缓存的最后快照，禁用输入）、重连中、设备已被移除（清除本地凭证，提示重新扫码）。

## 8. 分阶段计划

### P0 协议定稿 + 加密互通 spike（1–2 天）

- 改动：新增 `docs/architecture/relay-protocol.md`；新包 `packages/relay-protocol`（`frames.ts`、`pairing-link.ts`、`e2ee.ts`、`limits.ts`、`test-vectors/e2ee-v1.json`）；Rust 侧 `relay_host/e2ee.rs` 最小实现，单测读取同一份测试向量。
- 新增 crate：`x25519-dalek`、`chacha20poly1305`、`hkdf`。这是有意的 lockfile 变更：按 CLAUDE.md 审查 diff，并随本阶段提交。
- 可观察结果：TS 与 Rust 对同一输入算出相同的 `th` 和密钥，可以互相解密；篡改、重放、计数器跳号都被拒绝。
- 验证：`pnpm --filter @ccem/relay-protocol test`；`cargo test relay_host::e2ee`。
- 停止条件：一天内两端向量仍对不上，就退回 NaCl box 方案（tweetnacl + `crypto_box`，即 Orca v1 的做法），并重写 6.3。

### P1 relay 服务端（2–3 天）

- 改动：
  - `server/index.js` 保留入口，`/api/env` 原样不动，只在 `startServer` 里挂 WebSocket upgrade 和 `/app` 静态资源。
  - relay 逻辑放在新目录 `server/relay/`：`host-socket.js`、`client-socket.js`、`router.js`、`registry-store.js`、`invites.js`、`limits.js`。
  - 依赖新增 `ws`、`@ccem/relay-protocol`。
  - 新增 `server/Dockerfile`、`server/deploy/docker-compose.yml`、`server/deploy/Caddyfile`、`server/README.md`。README 覆盖：VPS + 域名；没有 VPS 时跑在家里常开的机器或 NAS 上，再用 Tailscale Funnel 或 Cloudflare Tunnel 暴露；已在用 nginx + pm2 的现有部署需要补的 WebSocket upgrade 配置片段；大陆服务器的备案与端口提示。
- 配置：
  - `CCEM_RELAY_OWNER_TOKEN`：未设置时首次启动生成到 `data/owner-token`（权限 0600），只打印一次。
  - `CCEM_RELAY_PUBLIC_ORIGIN`。
  - `CCEM_TRUST_PROXY=1`（在 Caddy 后面时）。
  - 没有主人令牌时 relay 路由不挂载，现有部署行为不变。
- 存储：`data/relay-state.json`（hosts、devices，原子写入）。邀请只放内存，重启后桌面重新生成二维码即可。
- 可观察结果：用 `relay-protocol` 写的假 host 和假手机，能完成配对、重连、吊销，能收到 host 上下线通知，能触发被顶替。
- 验证：`server/relay-*.test.mjs`（`node --test`，真实 ws 连接），覆盖：
  - 主人令牌错误；邀请过期与次数用尽；resume；吊销后立即断开。
  - 主机 A 的设备碰不到主机 B。
  - 帧超限；未认证超时；Origin 拒绝；重启后设备仍然有效。
  - 现有的 `auth.test.mjs`、`http-smoke.test.mjs` 保持通过。
- 停止条件：在用户实际的部署环境（Caddy 直连、nginx、Cloudflare Tunnel）里，WebSocket 在应用层 ping 下仍频繁断开，就先停下来评估 SSE + POST 的降级传输，再继续 P2。

### P2 桌面端 host（4–6 天）

- 改动：
  - `src-tauri/src/relay_host/`：
    - `mod.rs`：RelayHostManager 与生命周期。
    - `connection.rs`：tungstenite 外连、退避、ping、4409 处理。读写分开线程，RPC 放到工作线程执行，不阻塞心跳。加密只在唯一的写线程里按发送顺序进行，保证每个方向的计数器单调递增。
    - `e2ee.rs`。
    - `pairing.rs`：邀请 → 链接，生成 pairingCode。
    - `devices.rs`：设备存储在 `~/.ccem/relay/devices.json`，包含吊销 outbox。
    - `rpc.rs`：MobileDevice 白名单和幂等缓存。
    - `settings.rs`：配置和身份存在 `~/.ccem/relay/host.json`（dev 实例改用 `CCEM_RELAY_HOST_DIR`），文件权限 0600，令牌和 `HS` 私钥用现有的 `crypto::encrypt` 加密，与 API key 同等保护级别；不写进与 CLI 共用的 `config.json`。
  - 从 `external_control.rs` 抽出 `control_api.rs`（principal 为 LocalAdmin / Bridge / MobileDevice），新增 `respondPermission`、`respondPrompt`、`stopSession`、`listProjects`、`environment.list`、`getEventPage`。不再往已有 3000 行的 `external_control.rs` 里加代码。
  - `event_bus.rs`：给 `UserPrompt` 加可选字段 `origin`。
  - `lib.rs`：注册 managed state，按 D5 的启动条件启动；新增 Tauri 命令 `relay_get_status`、`relay_configure`、`relay_disconnect`、`relay_create_pairing`、`relay_list_devices`、`relay_revoke_device`，同步更新 `src/lib/tauri-ipc.ts` 类型表。
  - 前端：`src/components/workspace/RemoteAccessEntry.tsx`（入口 + popover，用 `qrcode.react` 出码），补 `zh` / `en` 的 i18n 键。
- 可观察结果：dev 实例连上本地 relay 后 popover 显示在线；TS 假手机打开配对链接，完成配对、列出会话、发送输入、审批权限、停止会话；桌面 transcript 同步显示「来自 …」。
- 验证：
  - `cargo test relay_host control_api`：MobileDevice 调 `environment.delete` 必须被拒；吊销后 resume 被拒；重复的幂等键返回同一结果。
  - 端到端脚本：起临时 relay，再用 `CCEM_RELAY_HOST_DIR=<worktree>/.artifacts/relay-host pnpm tauri:dev` 起 dev 桌面，假手机走完主路径。结束时只停自己启动的实例，按 manifest 里的 `launcherPid` 定位。
  - 同时开着正式版时，确认两者 hostId 不同、互不顶替。
  - 用 Tauri MCP 截取 popover 各状态。
- 停止条件：抽 `control_api` 时 loopback 行为出现回归（现有的 `desktop-external-control.test.mjs` 变红），先修好回归再继续。

### P3 H5 MVP（5–7 天）

- 改动：新应用 `apps/mobile-web`（Vite + React 18 + Tailwind + shadcn/ui，依赖 `@ccem/relay-protocol`；IndexedDB 存主机与设备密钥；通过 Vite alias 复用 `workspaceEventTranscript.ts` 及其纯依赖）。`server` 构建时把产物拷进 `server/public/app/`。CSP 从严：`script-src 'self'`、`connect-src 'self'`、`frame-ancestors 'none'`。
- 功能：配对落地页、主机列表、会话列表、会话详情（transcript、权限与提问处理卡、输入、停止）、新建会话、设备设置，以及离线、重连、被移除三种状态。可选：定时任务列表与「立即运行」，RPC 已经存在，成本低。
- 打开长会话时先取最新一页，向上滚动再回填（思路同桌面的 `workspaceTranscriptBackfill.ts`），避免首屏拉全量事件。
- 配对成功后调用 `navigator.storage.persist()`，并引导用户「添加到主屏幕」。
- transcript 里的内容来自 agent 和工具输出，属于不可信输入：Markdown 渲染禁用原始 HTML，不引入任何第三方脚本。H5 一旦出现 XSS，设备私钥就会泄露。
- 可观察结果：在 iPhone 尺寸的浏览器里，从扫码到在手机上批准一次权限，主路径可用。
- 验证：
  - Playwright（iPhone 15 viewport）针对「本地 relay + dev 桌面」跑主路径，截图存到 `.artifacts/relay/`。
  - 单测覆盖链接解析、按游标合并去重、断线重连补齐。
  - 真机：同一局域网内用 Caddy 本地证书或 Tailscale 证书走 HTTPS，iPhone Safari 和 Android Chrome 各走一遍。
- 停止条件：复用 transcript 归约时被 Tauri 运行时依赖卡住，就只复用类型，在 H5 写一个精简归约，不为了复用去改桌面主路径。

### P4 实时推送与通知（3–4 天）

- 改动：
  - 桌面新增 `ccem.events.subscribe` / `unsubscribe`：host 侧每 300–500ms 本地查询已订阅 runtime 的增量，经加密通道推送；连接断开即清理订阅。
  - H5 换成订阅数据源，游标逻辑不变。
  - PWA manifest 与 service worker。
  - relay 生成并持有 VAPID 密钥，保存推送订阅。
  - 桌面在出现 `attention_kind`（权限、提问）或会话完成/失败时发 `push`；推送正文只有类别和主机名。
- 降级：设备没开推送时，复用现有企微 / Telegram 通知目标（`ccem.cron.notificationTargets` 那一套）。
- 验证：
  - 订阅泄漏测试：反复连接、断开后，订阅数归零。
  - 真机：iOS 主屏 PWA 和 Android Chrome 都能收到推送。
  - 抓 relay 的出站请求，确认推送请求体里没有会话内容。
- 停止条件：iOS 推送在用户设备上用不了，就只保留降级通道，不再继续投入。

### P5（可选，按需再开）

原生 App 壳（用 Tauri mobile 或 Capacitor 包装 H5，代价是推送需要发布者凭证）、LAN 直连、加密邮箱式离线历史、加密推送正文（RFC 8291 由桌面加密，relay 只签 VAPID）、图片附件。

## 9. 验证矩阵

| 层 | 命令 / 方法 | 证明什么 |
|---|---|---|
| 协议 | `pnpm --filter @ccem/relay-protocol test`、`cargo test relay_host::e2ee` | 两端加密互通，拒绝篡改与重放 |
| relay | `pnpm --filter ccem-server test` | 准入、路由隔离、吊销、限额；`/api/env` 无回归 |
| 桌面 | `cargo test`（relay_host、control_api）、`desktop-external-control.test.mjs` | 白名单、幂等；loopback 无回归 |
| 端到端 | 临时 relay + dev 桌面 + 假手机的脚本 | 主路径在真实进程之间可用 |
| UI | Tauri MCP（popover）、Playwright（H5） | 手势与状态迁移，截图存档 |
| 真机 | iPhone Safari / 主屏 PWA、Android Chrome | 扫码配对、审批、推送 |
| 安全 | relay 日志 + 抓包 | relay 看不到会话明文与 pairingCode |
| 全量 | `pnpm verify` | CI 闸门 |

## 10. 风险与回滚

| 风险 | 应对 |
|---|---|
| 手机切后台时 WebSocket 被系统关掉 | 回到前台自动重连并按游标补齐；需要及时性的提醒走推送 |
| 反向代理空闲超时断开连接 | 应用层 20s ping |
| 正式版与 dev 实例抢同一个 hostId | hostId 由公钥派生，dev 用 `CCEM_RELAY_HOST_DIR` 下的独立身份；同一身份重连收到 4409 后长时间退避，并在 UI 提示 |
| 配对时桌面离线，relay 留下半注册设备 | 设备在 `pair-commit` 前是 pending，邀请过期或断开即丢弃 |
| 桌面离线时吊销设备 | 本地先标记吊销（E2EE 认证必然失败），relay 侧经 outbox 补发 |
| Safari 非主屏模式下，长时间不访问会清掉 IndexedDB，设备密钥丢失 | 调用 `navigator.storage.persist()`，引导添加到主屏；丢失后重新扫码即可，不影响桌面 |
| 主人令牌泄露 | 持钥证明保证无法顶替已有 host；对方最多新注册 host 消耗带宽。在桌面和服务端都支持轮换令牌 |
| 移动网络重试导致重复执行 | `clientRequestId` 幂等缓存；权限与提问先到先得 |
| 用户基于旧状态在手机上审批 | 沿用 `requestId` / `expectedAttentionSeq` 校验，过期返回 `ALREADY_RESOLVED` |
| 自写握手存在漏洞 | 只用成熟原语；固定测试向量；默认开启前做一次独立的安全审查 |
| relay 托管的前端被投毒 | 文档写明威胁模型并启用 CSP；P5 可选固定前端来源或原生壳 |
| 推送在国内安卓或未加主屏的 iOS 上不可用 | 降级到企微 / Telegram |
| 单次事件页过大 | 1 MiB 帧上限，配合分页 |

**回滚**

- 桌面：relay host 只有配置后才会启动，停用即断开；删除 `~/.ccem/relay/` 可重置身份，之后所有手机需要重新配对。
- 服务端：没有主人令牌时 relay 不挂载；删除 `data/relay-state.json` 可重置设备。
- 新增字段（如 `UserPrompt.origin`）都是可选字段，旧版本读取不受影响。

## 11. 工作量与顺序

P0 1–2 天 → P1 2–3 天 → P2 4–6 天 → P3 5–7 天 → P4 3–4 天，合计约 3–4 周。P1 和 P3 的 UI 骨架可以并行，二者都只依赖 P0 的协议包；P2 依赖 P0 和 P1。

## 12. 参考来源

- Orca 仓库：https://github.com/stablyai/orca （`cloud/README.md`、`cloud/packages/relay-contract/src/*`、`src/shared/remote-runtime/pairing/mobile-relay-pairing-offer.ts`、`src/shared/remote-runtime/e2ee/*`、`mobile/README.md`）
- Orca 自托管 relay PR：https://github.com/stablyai/orca/pull/22057
- 社区自托管方案：https://github.com/zlxlabs/orca-relay-selfhost
- Happy：https://happy.engineering/docs/how-it-works/ 、https://github.com/slopus/happy-server ；自托管实践 https://github.com/anthony-spruyt/spruyt-labs/issues/3314
- Claude Code Remote Control：文档镜像 https://github.com/CodeWithBehnam/cc-docs/blob/main/claude-code-docs/remote-control.md ；流量分析 https://zenn.dev/aromarious/articles/20260226-claude-code-remote-control-security?locale=en
- WebCrypto X25519 支持：https://caniuse.com/mdn-api_subtlecrypto_derivebits_x25519
- iOS Web Push 限制（二手来源，实施前对照 WebKit 官方文档）：https://relaybell.com/blog/ios-web-push-2026
