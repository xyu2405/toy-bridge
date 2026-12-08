# 分欣安全远控桥

让支持 MCP 的 AI 客户端，通过服务器控制 **SVAKOM PLUS 官方远程房间**里的玩具。

它不是蓝牙网页，也不要求 nRF Connect 或 Bluefy。日常使用时，iPhone 只需要打开 SVAKOM PLUS、连接玩具并创建远程房间，然后就可以切回 AI 客户端。

> 目前是私有测试版。只可用于自己的账号、房间和设备，或已经获得设备主人明确同意的会话。

## 工作方式

```text
AI 客户端 → HTTPS MCP 地址 → 安全控制桥 → SVAKOM PLUS 远程房间 → iPhone → 玩具
```

安全桥负责保管九位房间号、限制测试强度、定时停止，并且不会把房间号返回给 AI。

## 需要准备什么

1. 一台安装了 SVAKOM PLUS 的 iPhone 和兼容玩具。
2. 一台能长期运行 Docker 的服务器。
3. 一个支持自定义 MCP 的 AI 客户端。
4. HTTPS 域名或安全隧道。
5. 你有权使用的远程房间 WebSocket 地址。
- **没有云服务器也可以用电脑跑**：如果没有云服务器，可直接用家里的电脑（Windows / Mac / Linux）启动本服务，配合免费内网穿透工具（如 ngrok 或 pinggy）映射出公网 https 网址供 iOS 端连接。

没有服务器时，远端 AI 无法主动连接这座桥。

---

## 一、部署服务器

### 1. 下载项目

```bash
git clone https://github.com/xyu2405/toy-bridge.git
cd toy-bridge
cp .env.example .env
```

仓库是私有的，克隆时需要拥有访问权限。

### 2. 填写配置

先生成两个不同的随机密钥：

```bash
openssl rand -hex 32
openssl rand -hex 32
```

打开 `.env`，填写：

```dotenv
PORT=8787
MCP_API_TOKEN=第一条随机密钥
SETUP_PASSWORD=第二条随机密钥

# 第一次部署先保持 false
TOY_ACTUATION_ENABLED=false
TOY_ALLOWED_CHANNELS=pat,thrust,vibration,wave,suction

# 持续指令 30 秒后自动停止
TOY_COMMAND_LEASE_MS=30000
TOY_SESSION_TTL_MS=1800000

SVAKOM_ROOM_WS_URL=你有权使用的远程房间地址
```

不要把真实的 Token、密码、房间号或 `.env` 发到聊天、截图、日志和 GitHub。

### 3. 启动

```bash
docker compose build
docker compose up -d
docker compose ps
```

检查服务：

```bash
curl http://127.0.0.1:8787/health
```

看到 `"ok":true` 说明服务已启动。

### 4. 配置 HTTPS

容器只监听服务器本机的 `127.0.0.1:8787`。请用 Nginx、Caddy 或安全隧道转发为：

- `https://你的地址/setup`：输入房间号、开始或结束会话
- `https://你的地址/mcp`：填进 AI 客户端
- `https://你的地址/health`：检查服务状态

不要直接把 8787 端口暴露到公网。

---

## 二、添加到 AI 客户端

MCP 地址填写：

```text
https://你的地址/mcp
```

身份验证选择 Bearer Token，并填入 `.env` 中的 `MCP_API_TOKEN`。

如果客户端要求手动填写请求头：

```text
Authorization: Bearer 你的MCP_API_TOKEN
```

连接成功后应该能看到这些工具：

| 工具 | 用途 |
|---|---|
| `toy_status` | 查看会话和安全状态，不会启动玩具 |
| `toy_join_check` | 检查房间连接，不会启动玩具 |
| `toy_test_pulse` | 首次低强度测试，最多 20% / 2 秒 |
| `toy_set_mode` | 设置通道、模式和档位 |
| `toy_stop` | 立即发送多通道停止 |
| `toy_session_end` | 停止并清除本次房间号 |

常见错误：

- `401`：Bearer Token 不正确。
- `404`：地址末尾可能漏了 `/mcp`。
- `403`：反向代理、隧道或防火墙拦截了 MCP 请求。

---

## 三、第一次安全测试

1. 保持 `TOY_ACTUATION_ENABLED=false`。
2. iPhone 打开 SVAKOM PLUS，连接玩具并创建远程房间。
3. 浏览器打开 `https://你的地址/setup`。
4. 输入 `SETUP_PASSWORD` 和九位房间号，勾选本次授权。
5. 在 AI 客户端调用 `toy_status` 和 `toy_join_check`。
6. 上述检查正常后，把服务器 `.env` 中的 `TOY_ACTUATION_ENABLED` 改为 `true`，然后执行：

```bash
docker compose up -d --force-recreate
```

7. 重新开始会话，只做一次最高 **20% 强度、2 秒**的 `toy_test_pulse`。
8. 确认停止可靠后，再测试模式控制。

测试时玩具必须放在手边，并随时准备使用实体电源键。

---

## 四、每天怎么用

1. 打开 SVAKOM PLUS，连接玩具。
2. 创建远程房间，取得九位房间号。
3. 打开 `/setup`，输入会话密码和房间号，勾选授权并开始会话。
4. 切回 AI 客户端，发送模式或档位要求。
5. 结束时说“停止 / stop / 404 / 不要”，或在 `/setup` 点击“立即全停并结束”。

`toy_set_mode` 默认只有 30 秒租约。要继续运行，AI 必须在到期前重新发送；失去续期后服务器会自动发送停止。

## 通道和档位

| 通道 | 含义 | 可调参数 |
|---|---|---|
| `pat` | 拍打 | 模式 1–7 |
| `thrust` | 伸缩 | 模式 1–7 |
| `vibration` | 振动 | 模式 1–10、档位 1–10 |
| `wave` | 波动 | 档位 1–10 |
| `suction` | 吮吸 | 模式 1–10、档位 1–10 |

不同批次设备的动作表现可能不同，第一次使用新设备或新通道时要重新进行低强度测试。

## 最重要的安全说明

- “停止 / stop / 404 / 不要”优先级最高。
- 网络显示“已发送停止”不等于玩具已经物理停止。
- 如果返回 `requiresPhysicalStop: true` 或 `motionState: unknown`，立即使用玩具实体电源键。
- 断网、服务器异常、会话到期或授权撤回时，不要继续使用。
- 不要尝试绕过官方账号认证、房间权限或平台安全机制。

## 更新项目

```bash
git pull
docker compose build --no-cache
docker compose up -d
```

## 来源与许可

项目来源和参考资料见 [docs/PROVENANCE.md](docs/PROVENANCE.md)，安全说明见 [SECURITY.md](SECURITY.md)。

当前为私有测试版，暂未以开源许可证公开发布。
