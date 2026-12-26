# Antigravity Proxy Launcher

让 **Antigravity 桌面版 / Antigravity IDE / Antigravity CLI** 在 Windows 与 Linux 上走你指定的代理。

跨平台移植自 [OpsinTech/AntigravityProxyLauncher](https://github.com/OpsinTech/AntigravityProxyLauncher)（macOS 版，MIT 许可）。

> 本仓库是独立维护的**非官方 Windows / Linux 移植版**，与 OpsinTech、Google 均无关联，也未获其背书。

---

## 为什么需要它

Antigravity 的界面是 Electron/Chromium 的，**它读系统代理**；但真正干活的
`language_server.exe` 是一个 **Go 语言服务器**，它**不读系统代理**，直连 Google 公网 IP：

```
ERROR ... Post "https://play.googleapis.com/log": dial tcp 172.217.115.4:443: i/o timeout
error getting token source: You are not logged into Antigravity.
```

于是界面能联网、后台却连不上，表现为「登录成功但一直转圈 / 提示未登录」。

macOS 版用 dylib 注入绕过这一点；**Windows / Linux 根本不需要那么复杂**——
Go 的 `net/http` 遵循 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 环境变量，
只要在启动 Antigravity 时把它们注入进去就够了：

```
language_server.exe  ──HTTPS_PROXY──▶  127.0.0.1:7890  ──▶  Google
```

本项目就是做这件事：替你启动 Antigravity，并把它需要的环境变量装好。

> ⚠️ **但只注入环境变量还不够。** Google 登录的「换 token」那一步走的是
> Antigravity 自建的一套 HTTP transport，**只读配置文件里的 `gateway.proxy`**，
> 不读环境变量。少这一步，登录必然失败在 `Sign-in failed while exchanging
> authorization code.` —— 详见
> [Google 登录链路：两套出网方式](#google-登录链路两套出网方式实测踩坑记录)。

---

## 实测结论（本机验证）

`packages/shared/test/ab-verify.ts` 做的 A/B 实验，直接观察 `language_server.exe` 的 TCP 连接：

| | 基线（不带代理） | 实验（带代理） |
|---|---|---|
| `language_server.exe` 的连接 | `→ 211.95.34.130:443`（公网直连） | `→ 127.0.0.1:7890`（本地代理） |
| 公网连接数 | 1 | **0** |
| 直连超时日志 | 有 | 无 |

> 复现：`node packages/shared/test/ab-verify.ts --wait 50`

---

## 使用

### 1. 装好 Antigravity

本启动器**不附带** Antigravity，需要你自己先安装好。

### 2. 运行本启动器

- **Windows**：`Antigravity Proxy Launcher-Setup-1.0.0-x64.exe`（安装）或
  `Antigravity Proxy Launcher-Portable-1.0.0-x64.exe`（免安装）
- **Linux**：解压 `Antigravity Proxy Launcher-1.0.0-x64.tar.gz`，
  运行 `antigravity-proxy-launcher`（需 `chmod +x`）

### 3. 配置代理

打开「代理设置」标签页：

| 字段 | 说明 |
|---|---|
| 代理地址 / 端口 | 例如 `127.0.0.1` / `7890` |
| 协议 | `mixed`（推荐，Clash 等的混合端口）/ `http` / `socks5` |
| 额外 NO_PROXY | 追加的直连域名/IP，**回环地址始终自动保留** |
| 注入 Chromium 代理开关 | 给 Electron 界面加 `--proxy-server` |
| Electron 禁用更新 | 设 `ELECTRON_NO_UPDATER`，避免更新器重启丢掉环境变量 |
| IDE 写入 http.proxy | 往 IDE 的 `settings.json` 写 `http.proxy` |
| 用户级环境变量模式 | 写用户级环境变量，影响全局，**默认关闭** |

点「检测连通性」确认代理可用，然后到「运行状态」点「启动」。

### 4. 托盘

关闭主窗口只是隐藏到托盘。托盘菜单：

```
启动 Antigravity · 停止 Antigravity · ─ · 网络自检 · 显示窗口 · ─ · 退出
```

图标会随 Antigravity 的运行状态变色。

---

## 五个标签页

| 标签页 | 内容 |
|---|---|
| **运行状态** | 三个目标的安装情况 / 版本 / 路径来源 / 运行态；启动、带基线启动、停止、指定路径 |
| **代理设置** | 代理端点、NO_PROXY、四个开关；连通性自检结果（出口 IP、国家、耗时） |
| **模型路由** | MITM 开关、网关状态、CA 证书信任、服务商与路由规则编辑 |
| **日志** | 桌面 LS 日志、main.log、最新 CLI 日志、网关日志；支持关键字过滤与「只看失败行」 |
| **系统诊断** | 平台 / 版本 / 代理配置 / MITM 网关状态 / 目标路径 / IDE 设置 / 日志健康度；一键复制报告 |

---

## 为什么这样就够了

代码事实（解包 `resources/app.asar` 确认）：

- `dist/languageServer.js:291` — `const env = { ...process.env, ...loginShellEnv }`
- `dist/loginShellEnv.js:191` — win32 上 `readLoginShellEnv` 直接返回 `{}`，
  所以 `process.env` **干净透传**，我们注入的变量能直达 Go 进程
- `language_server.exe` 里含有 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` 字符串
  （Go `http.ProxyFromEnvironment`），**不含** `AGY_PROXY_URL`
- `dist/wsl.js:90` — `DEFAULT_WSL_NO_PROXY = 'localhost,127.0.0.1,::1'`
- 应用**从不**对主窗口 `setProxy`；`setProxy` 只出现在 `transport.js` / `scriptJail.js` /
  `beyondcorpPac.js`，后者需要本地 PAC 文件（本机日志证实 `No local BeyondCorp PAC file found`）

所以 **Windows / Linux 不需要** dylib/LD_PRELOAD 注入、改签名、
Info.plist/codesign/xattr/LaunchDaemon/osascript —— 这些是 macOS 独有的复杂度。

### 三个关键约束

1. **NO_PROXY 恒含回环**
   Antigravity 的语言服务器监听 `127.0.0.1:62891`(gRPC) / `62892`(HTTP)，
   sidecar 用 `:62897`，模型目录用 `:3425`。代理掉回环会白屏 / 死锁。

2. **凭据只进环境变量**
   Chromium 的 `--proxy-server` 无法携带认证信息，所以带用户名密码的代理
   只能靠 `HTTP_PROXY` 传给 Go 进程。

3. **`windowsHide` 必须 false**
   传 `true` 会给子进程 `SW_HIDE`，首个窗口永不出现。

---

## 项目结构

```
packages/
  shared/          纯 Node，不 import electron —— 所以能直接 node --test
    src/config/    路径、schema、读写（read-modify-write 保留未知键）、模型路由 schema
    src/proxy/     端点解析、agent 选择、三级连通性探测
    src/targets/   目标描述、候选路径、版本探测
    src/launch/    环境变量拼装、Antigravity 配置改写、Chromium flags、spawn
    src/process/   进程枚举、进程树终止、孤儿清理
    src/gateway/   网关进程生命周期、CA 信任安装/卸载、模型路由 schema
    src/logs/      日志来源、失败/成功标记、IDE 设置写入
  launcher/        Electron 应用
    src/main/      主进程：窗口、托盘、IPC、动作层、网关管理
    src/preload/   contextBridge 暴露的具名通道
    src/renderer/  五个标签页
  gateway/         Go MITM 网关（移植自上游 tools/mitm_proxy）
```

设计要点：

- **`shared` 不依赖 electron** —— 所有业务逻辑可单元测试
- **`resolveEffectiveProxy` 是唯一真相来源** —— `mitm.enabled` 打开时
  自动切到 `127.0.0.1:18081`，全部流量一键改道到 MITM 网关
- **配置 schema 保留上游全部 key** —— 读改写时保留未知键，
  不会因为上游新增字段而丢失配置
- **启动前会改 Antigravity 自己的配置** —— `applyAntigravityProxy()` 只写
  `~/.gemini/config/config.json` 的 `gateway.proxy`，`applyAntigravityAuthMode()`
  只写 `gateway.enabled`。两个字段都要对：前者决定换 token 能不能连上 Google，
  后者决定 Google 登录入口出不出现。其余段原样保留。

---

## 开发

```bash
npm install
npm run verify        # typecheck + 单元测试
npm run test:go       # Go 网关的 go test
npm run dev           # 开发模式启动 Electron
npm run dist:win      # Windows 安装包 + 便携版
npm run dist:linux    # Linux tar.gz
npm run dist:linux-full   # 在 Linux 上构建 AppImage / deb
```

> `dist:*` 会先自动交叉编译 MITM 网关二进制（`packages/gateway/dist/<os>-<arch>/`），
> 再打进安装包的 `resources/gateway/`。需要 Go 1.27+ 在 PATH 上
> （或设置环境变量 `GO` 指向 go 可执行文件）。

### 排查脚本

```bash
node packages/shared/test/live-probe.ts 127.0.0.1 7890 mixed   # 代理连通性
node packages/shared/test/live-detect.ts                        # 目标探测
node packages/shared/test/ab-verify.ts --wait 50                # 端到端 A/B
```

---

## Linux 验收清单

> ⚠️ **本项目的 Windows 部分已在本机完整实测通过；Linux 部分未在真实 Linux 机器上验证过**，
> 因为当前开发环境只有 Windows，且没有 WSL / Docker。
> 以下是需要在 Linux 上逐项确认的清单。

### 构建

- [ ] `./build/build-linux.sh` 能产出 `AppImage` 与 `deb`（deb 需要 `gem install fpm`）
- [ ] `tar.gz` 解压后 `antigravity-proxy-launcher` 可执行
- [ ] 托盘图标正常显示（部分桌面环境需要 `libayatana-appindicator`）

### 目标探测

- [ ] 「运行状态」能识别 Antigravity 桌面版（`~/.local/share/antigravity/antigravity`）
- [ ] 能识别 Antigravity IDE（`/opt/Antigravity IDE/bin/antigravity-ide`）
- [ ] 能识别 CLI（`~/.local/bin/agy`）
- [ ] 非标准安装路径可通过「指定路径…」手动指定

### 连通性（最关键）

- [ ] 「检测连通性」显示出口 IP 与国家
- [ ] 启动 Antigravity 后，`language_server` 的 TCP 连接指向 `127.0.0.1:<代理端口>`
- [ ] 不再出现 `dial tcp <公网IP>:443: i/o timeout`
- [ ] 出现 `Auth succeeded` / `Wrote hub discovery file`
- [ ] Antigravity 内置终端能正常访问 Google

### 进程管理

- [ ] 「停止」能干净结束进程树，`language_server` 无残留
- [ ] 停止桌面版时**不会**误杀正在运行的 CLI
- [ ] 重复启动时明确提示 `already-running`，而不是静默退出

### MITM 网关（Phase 2）

- [ ] `node packages/gateway/build/build-gateway.mjs --os linux` 能编出
      `packages/gateway/dist/linux-amd64/mitm-gateway`（`file` 应显示 ELF）
- [ ] 系统里装了 NSS 的 `certutil`（`libnss3-tools` 或 `nss-tools`），
      否则「安装 CA 证书」会失败
- [ ] 「安装 CA 证书」后 `certutil -L -d sql:$HOME/.pki/nssdb` 能列出
      `Antigravity Proxy Launcher MITM CA`
- [ ] Go 语言服务器信任合并根证书包：启动 Antigravity 后
      `cat /proc/<language_server pid>/environ | tr '\0' '\n' | grep SSL_CERT_FILE`
      能看到指向 `combined_ca.pem`
- [ ] 合并包里的证书数 ≥ 100（`grep -c 'BEGIN CERTIFICATE' combined_ca.pem`）——
      不足说明系统根证书源不对，此时不应注入 `SSL_CERT_FILE`
- [ ] 「启动网关」后 `ss -ltnp | grep 18081` 显示只监听 `127.0.0.1`
- [ ] 「停止网关」后端口释放，且 `mitm_proxy.log` 里有
      `[CONNECT] MITM intercept: generativelanguage.googleapis.com:443`
- [ ] 开启 MITM 后 Antigravity 的 `:62897` / `:3425` **仍然直连**
      （日志里不应出现 `CONNECT 127.0.0.1:...`）

---

## Phase 2：MITM 跨厂商模型路由

在连通性修复之上，本项目还内置了一个 **MITM 网关**（Go + goproxy，移植自上游
macOS 版的 `tools/mitm_proxy`），它能解开 Antigravity 发往 Google / Anthropic /
OpenAI 的 HTTPS 请求，按 `model_routing.json` 里的规则改写模型后再转发给
第三方 provider。

```
Antigravity ──▶ 127.0.0.1:18081 (MITM 网关) ──▶ 你的上游代理 ──▶ api.deepseek.com
                     │
                     └─ 只拦截白名单域名，其余 CONNECT 隧道透传
```

### 开启步骤

1. 到「**模型路由**」标签页
2. 勾选「启用 MITM 网关」（端口默认 `127.0.0.1:18081`）
3. 点「**安装 CA 证书**」—— 网关用自己的 CA 给上游域名签发证书，
   不装的话 Antigravity 会报 `ERR_CERT_AUTHORITY_INVALID`
4. 在「服务商」里添加 provider（填 API 端点与 API Key，勾选启用）
5. 在「路由规则」里把源模型映射到目标 provider + 目标模型
6. 点「**保存路由配置**」，网关会自动热重载，**不需要重启 Antigravity**
7. 回「运行状态」启动 Antigravity

> ⚠️ **如果 Antigravity 配了第三方本地网关，本项目不会自动接管。**
> 实测发现 Antigravity 的语言服务器读的是 `~/.gemini/config/config.json`
> （**不是** `~/.antigravity/settings.json`），其中的 `gateway.url` 指向哪里，
> 模型请求就走哪里。若那里写着别的本地网关端口，需要手动改成 MITM 网关的端口，
> 否则网关日志里一条拦截记录都不会有。

### CA 证书在两个平台上的装法（本机实测）

| | Chromium / Electron | Go 语言服务器 |
|---|---|---|
| **Windows** | `certutil -user -f -addstore Root`（装进**当前用户**根证书库，免管理员） | 同一份用户根证书库 —— Go 走平台验证器，**装完即生效** |
| **Linux** | `certutil -A -d sql:$HOME/.pki/nssdb`（NSS 数据库，Chromium 不认系统根证书库） | `SSL_CERT_FILE` 指向「系统根 + MITM CA」的合并包（替换语义，不能只给 MITM CA） |

Linux 上还需要系统里装有 NSS 的 `certutil`（`libnss3-tools` / `nss-tools` 包），
它和 Windows 上那个 `certutil` 不是同一个程序。

### 关于 `--proxy-bypass-list`

上游 macOS 版在 MITM 模式下用 `--proxy-bypass-list=<-loopback>`（意思是
「去掉 Chromium 默认的回环绕过规则」）。**本项目实测后不采用这一写法**：

| bypass 写法 | 回环目标（`:62897` sidecar / `:3425` 模型目录） | MITM 目标 |
|---|---|---|
| 无参数（Chromium 默认） | 绕过代理 ✅ | 走代理 ✅ |
| `localhost;127.0.0.1;[::1]`（本项目采用） | 绕过代理 ✅ | 走代理 ✅ |
| `<-loopback>`（上游写法） | **走代理** ❌ 破坏 Antigravity 自己的回环服务 | 走代理，但报 `ERR_TUNNEL_CONNECTION_FAILED` |

所以本项目沿用 Phase 1 的 `localhost;127.0.0.1;[::1]`，两种模式都不受影响。

### 网关源码与配置

- 源码：`packages/gateway/`（Go 模块 `github.com/agl-launcher/gateway`）
- 配置：`model_routing.json`，与上游 macOS 版的格式完全一致（`providers` /
  `routing_rules` / `llm_router`），可与 macOS 版共用同一份文件
- 日志：`mitm_proxy.log`（与启动器配置同目录）

### 构建网关二进制

Go 天然支持交叉编译（纯 Go，无 cgo），在 Windows 上就能编出 Linux 版，
不需要 Docker / WSL：

```bash
node packages/gateway/build/build-gateway.mjs            # 当前平台
node packages/gateway/build/build-gateway.mjs --all      # windows + linux
node packages/gateway/build/build-gateway.mjs --os linux
```

产物在 `packages/gateway/dist/<os>-<arch>/mitm-gateway[.exe]`，
打包时会按目标平台自动放进 `resources/gateway/`。

> ⚠️ **网关默认只监听 `127.0.0.1`**。上游 macOS 版固定绑 `0.0.0.0`
> （那台机器上跑着 launchd 托管的常驻网关，需要让局域网内其它设备也能用）。
> 本项目的网关是「启动器按需拉起的本地组件」，绑全网卡等于在用户不知情的情况下
> 把一个能解密任意 HTTPS 流量的 MITM 代理暴露到整个局域网。需要跨机访问时用
> `MITM_BIND_ADDR` 显式打开。

---

## 真实 Antigravity 实测（Antigravity 2.38.0，Windows）

用真实安装的 Antigravity 桌面版（`%LOCALAPPDATA%\Programs\antigravity`）
跑完整链路，逐条结论都有网关日志佐证。

### 实测结论

| 环节 | 结果 | 证据 |
|---|---|---|
| 启动器识别目标 | ✅ 不再误判「已在运行」 | 真实 IDE `pid` 正确启动，第三方 `antigravity.launcher-1.5.1-win-x64.exe` 不再被误认 |
| CA 证书安装 | ✅ | `certutil -user -f -addstore Root` 成功，`ca.status` 报 `installed: true` |
| 网关解密 Google API | ✅ | `[CONNECT] MITM intercept: daily-cloudcode-pa.googleapis.com:443` |
| 模型发现 | ✅ | Antigravity 从网关 `/v1/models` 取到模型列表，Tier 3 解析成功 |
| 跨厂商改写 | ✅ | `[Gemini] Rule matched: gemini-3-pro -> mock-model @ mock` → `[Translator] Translated Gemini request` |
| 请求转发 | ✅ | mock 上游收到 `{"model":"mock-model","messages":[...],"stream":true}`，`Stream completed normally, chunks=3` |

网关解密能力可以脱离 Antigravity 单独验证：

```
不带 CA  → SEC_E_UNTRUSTED_ROOT（证明确实在中间人解密）
带 CA    → 200 + Google 真实响应
```

### Antigravity 的模型发现分两层（实测踩坑记录）

`language_server.log` 里 `model_discovery.go` 的逻辑是：

```
Tier 2 —— 读配置里 models.listSource 指向的 URL，要 Google 目录格式
Tier 3 —— 读网关 base URL 下的 /v1/models，要 OpenAI 格式（顶层 data 数组）
```

两层格式**不一样**，搞错任一层客户端就报：

- Tier 2 拿到 OpenAI 格式 → `unable to parse remote catalog JSON format`
- Tier 3 拿到 Google 目录格式 → `gateway discovery returned no valid model entries in Vertex AI or OpenAI formats`

Tier 2 失败**不影响**使用 —— 客户端会自动 fallback 到 Tier 3。所以网关的
`/v1/models` 默认返回 OpenAI 格式（`data` 数组），只有显式带
`?format=antigravity` 时才返回 Google 目录格式（`models` map + `agentModelSorts`）。

Google 目录格式的数值字段是 **int64**，按 protobuf JSON 的惯例要写成**字符串**
（`"maxTokens": "1048576"`），写成数字客户端解析不了。

### 本机环境相关的两点

1. **Antigravity 的语言服务器读 `~/.gemini/config/config.json`**
   （不是 `~/.antigravity/settings.json` —— 后者是 CLI 侧的配置）。
   若那里配了 `gateway.url` 指向别的本地网关（如 `127.0.0.1:3425`），
   模型请求**根本不会**经过 MITM 网关，也就看不到任何拦截日志。
   要用本项目接管，得把 `gateway.url` 指向 MITM 网关端口。

2. **未登录 Google 时 Antigravity 不发模型请求**
   日志里会有 `error getting token source: You are not logged into Antigravity`，
   此时只有模型发现（日志目录请求），没有推理请求。

### 认证模式：Enterprise Gateway vs. 个人 Google 账号

Antigravity 有两种认证模式，由 `~/.gemini/config/config.json` 的
**`gateway.enabled`** 决定：

| `gateway.enabled` | 界面显示 | Google 登录入口 |
|---|---|---|
| `true` | `Your plan: Enterprise Gateway` / `Authenticated via Enterprise Gateway` | **不出现** |
| `false` | `Continue with Google` / `Use Business Account` | 出现 |

这是「明明装了梯子还是登不上自己的账号」最常见的一个原因：
`gateway.enabled: true` 时 Antigravity 根本不触发 Google OAuth，
界面只告诉你「你在企业网关上」，没有地方登录个人账号。

本启动器新增配置项 `launcher.antigravity_auth_mode`（`google` / `gateway`，
默认 `google`），启动前会把它写进 Antigravity 的 `gateway.enabled`。

> 注意 `gateway.enabled`（认证模式）与 `gateway.proxy`（出网代理）是**两件事**，
> 两者都要对：前者决定能不能出现登录入口，后者决定换 token 时能不能连上 Google。

### Google 登录链路：两套出网方式（实测踩坑记录）

Antigravity 的 Go 语言服务器**同时用两条路出网，互不相通**：

| 通道 | 走哪套代理 | 实测证据 |
|---|---|---|
| gRPC（`play.googleapis.com` 等） | Go 标准库 `http.ProxyFromEnvironment` → **认环境变量** | 注入 `HTTPS_PROXY` 后 `netstat` 显示连到 `127.0.0.1:7890` |
| OAuth 换 token（`oauth2.googleapis.com/token`） | `jetski/gateway` 包自建的 transport → **只读配置文件 `gateway.proxy`** | 只注入环境变量时直连 `64.233.189.95:443` 并超时 |

第二条是关键。**只注入环境变量的话，Google 登录必然失败在换 token 那一步**，
界面报：

```
Sign-in failed while exchanging authorization code.
```

日志（`login_telemetry.go`）会明确指向：

```
[auth-login] attempt=1 step=callback_received ms_to_callback=54420
[auth-login] attempt=1 step=code_exchanged    ms_code_exchanged=55423
```

修复方式：启动 Antigravity 前，把代理写进 `~/.gemini/config/config.json` 的
`gateway.proxy` 字段。启动器已经做了这件事（`applyAntigravityProxy`），
只改 `gateway.proxy` 这一个字段，`plugins` / `sidecars` / `userSettings`
等 Antigravity 自己写的段原样保留。

写完之后，登录链路全程走代理（`netstat` 只见 `127.0.0.1:7890`，零直连），
`code_exchanged` 成功、`has_token=true`。

> 排查这类问题时，**先看 `language_server.log` 的 `[auth-login]` 行**，
> 它把失败点分成 `browser_open` / `callback_received` / `code_exchanged`
> / `ineligible` 四个阶段，比界面提示精确得多。

### 浏览器回调的坑：Edge 会把 `localhost` 也丢给代理

OAuth 授权完成后浏览器要跳回 `http://localhost:<port>/auth/callback?...`。
若浏览器把 `localhost` 也发给系统代理，回调就送不到 LS，表现为
`callback_error=state_mismatch` 或页面显示「网络错误」。

三个可用的应对：

- 在浏览器代理设置的「例外/绕过列表」里显式加 `localhost` 与 `127.0.0.1`
- 用 Antigravity 界面的 **「Trouble signing in? Enter authorization code」**
  手动粘贴授权码，完全不依赖回环回调
- 自己用 `http.get('http://127.0.0.1:<port>/auth/callback?...')` 提交
  （回环不走代理，所以一定通）

### 登录成功后仍可能「地区不合格」

`code_exchanged` 成功、`has_token=true` 之后，界面仍可能显示：

```
Sorry, this account is ineligible to use Antigravity
Your current account is not eligible for Antigravity,
because it is not currently available in your location.
```

这是 **Google 服务端的资格判定**，不是网络问题。日志里会写明：

```
AICode request for fetch_config failed (PERMISSION_DENIED (code 403):
Your location is not eligible for this service at this time. Detected location: CN.)
```

`Detected location` 这个字符串**不在** Antigravity 的二进制里 —— 它是 Google
服务端返回的原文。

**服务端按什么判？** 按 Google 官方工程师在社区论坛的说明：

> Antigravity checks the country/region officially associated with your Google
> Account on the **Google Terms of Service** page rather than your current IP
> location, which can differ from your general account or payments settings.

官方 FAQ 也写着：

> **Important**: Check the country listed on the Google Terms of Service page.
> If this is the wrong country, you can submit a request to change your
> associated region.

也就是说，**判的是账号在 ToS 上绑定的国家，不是你的出口 IP**。本机实测：
出口是美国 El Segundo（`74.125.181.146`），服务端仍报 `Detected location: CN` ——
换代理节点没用。

中国不在 Antigravity 的支持国家列表里。遇到这种情况只有两条路：

- 提交 [country association form](https://policies.google.com/country-association-form)
  把账号的 ToS 国家改成支持地区（且需该地区确实开放）
- 换用一个 ToS 国家在支持列表里的账号

另外两个常见的连带原因：

- **年龄未验证** —— Antigravity 不对 18 岁以下开放，
  见 [age-verification](https://myaccount.google.com/age-verification)
- **账号类型** —— Google Workspace / Cloud Identity 的组织账号不算「个人账号」，
  界面会走「Use Business Account」分支

### 实测中发现并修掉的真实 bug

| bug | 现象 | 根因 | 修复 |
|---|---|---|---|
| 误判「Antigravity 已在运行」 | 启动器报已在运行，真实 IDE 起不来 | `nameHints` 用子串匹配，本机装的第三方 `antigravity.launcher-1.5.1-win-x64.exe` 文件名含 "antigravity" 被误伤 | 改为**可执行文件词干精确匹配**（`exeStem` / `processesByTargetName`） |
| CA 安装误报失败 | `certutil 失败（退出码 1）`，但证书其实装上了 | 首次装入用户 Root 库要 ~9.4s，`runCommand` 默认 15s 超时把进程杀了；且 certutil 输出是 **GBK**，按 UTF-8 解码是乱码 | 专用 `runCertutil`：60s 超时 + `TextDecoder('gbk')` |
| 网关端口不读配置文件 | 改了 `mitm.port` 但网关仍监听 18081 | 网关的端口来自 `MITM_PROXY_PORT` **环境变量**，不读 `proxy_config.json` 的 `mitm.port` | 非 bug（启动器本来就通过环境变量传），已在文档中说明 |
| OAuth 换 token 不走代理 | 界面报 `Sign-in failed while exchanging authorization code.`，日志显示 `dial tcp 64.233.189.95:443: connectex: ... timed out` | jetski gateway 包自建的 transport **只读配置文件 `gateway.proxy`**，不读环境变量 | 启动前 `applyAntigravityProxy()` 写入 `gateway.proxy` |
| 只显示「Enterprise Gateway」，没有登录入口 | `gateway.enabled: true` 让 Antigravity 走企业网关认证，不触发 Google OAuth | `gateway.enabled` 决定认证模式 | 启动前 `applyAntigravityAuthMode()` 写 `gateway.enabled`；新增 `launcher.antigravity_auth_mode` 配置项 |
| Electron 加载 hub 窗口白屏 | 启动了但窗口停在 splash，URL 为空 | Electron 要加载语言服务器的自签名 HTTPS 地址（`https://127.0.0.1:<port>/`），Chromium 只认 Windows 证书库，不认 Go 的 `SSL_CERT_FILE` | Chromium 参数加 `--ignore-certificate-errors` |

---

## 来源、修改与致谢

- **上游项目**：[OpsinTech/AntigravityProxyLauncher](https://github.com/OpsinTech/AntigravityProxyLauncher)（macOS 版，MIT License，Copyright (c) 2024 KevinLiangX）。
- **移植与修改**：本仓库在 Windows / Linux 上以 Electron + TypeScript 重新实现了启动器，将上游的 Go MITM 网关（`tools/mitm_proxy`）移植到 `packages/gateway/`，并在启动前配置改写、Windows 注册表探测、IDE 设置写入、三级连通性自检、合并根证书包、路由热重载等方面做了修改与补充；本 README 记录了对应的实测结论与修复。完整变更历史以仓库提交记录为准。
- **第三方组件**：Go 网关依赖 `goproxy`（BSD-3-Clause）、`godotenv`（MIT）、`golang.org/x/net`、`golang.org/x/text`（BSD-3-Clause）；启动器运行时使用 `asar`、`https-proxy-agent`、`socks-proxy-agent`、`jsonc-parser` 等 MIT / ISC 许可的 npm 包；Electron / Chromium 的许可文件随安装包一同分发。逐项声明与许可证全文见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 许可

本仓库以 **MIT License** 发布，见 [LICENSE](LICENSE)。

- 本仓库修改部分：Copyright (c) 2026 luckyboy720
- 上游代码：Copyright (c) 2024 KevinLiangX（[OpsinTech/AntigravityProxyLauncher](https://github.com/OpsinTech/AntigravityProxyLauncher)）

## 免责声明

本项目仅供技术研究与学习使用，与 Google 及 OpsinTech 均无关联，也未获其背书。本工具不附带 Antigravity 本体，也不包含 Google 的代码或密钥；使用本工具改写客户端配置、设置代理或模型路由所产生的任何后果由使用者自行承担，请遵守目标服务的使用条款。
