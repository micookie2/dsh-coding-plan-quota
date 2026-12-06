# 订阅用量 · Coding Plan quota for DSH

在 DeepSeek Harness（DSH）右侧停靠面板里统一查看多家 Coding Plan 订阅的剩余或已用额度：百分比进度条 + 重置时间为主，原始计数收在明细里。支持同一供应商多账号、面板内增删改，并可复用 DSH 模型账号已配置的凭据引用。

A docked right-sidebar panel for DeepSeek Harness that shows the remaining or consumed quota of several Coding Plan subscriptions (Zhipu GLM, MiniMax, Kimi Code, OpenCode Go, and Volcengine Ark) with per-account management and reuse of DSH model credentials.

![订阅用量面板：顶部供应商筛选与设置/排序/折叠工具栏，多账号用量卡片](docs/quota-panel.png)

## 支持的供应商

| 供应商 | 鉴权 | 取数接口 | 展示 |
|---|---|---|---|
| 智谱 GLM Coding Plan | API Key（国内 `open.bigmodel.cn` / 国际 `api.z.ai`） | `/api/monitor/usage/quota/limit` | 5 小时 / 每周积分或次数窗口（含已用与接口余量） |
| MiniMax M Plan | 订阅 Key（国内 `www.minimax.cn` / 国际 `www.minimax.io`） | `/v1/token_plan/remains` | 按模型池聚合的 5 小时 / 每周百分比；计数字段语义存在版本差异时仅在明细展示原始值，不推断 |
| Kimi Code | 本机登录态（`~/.kimi-code`、`~/.kimi`、`KIMI_CODE_HOME` / `KIMI_CODE_CREDENTIALS_PATH`）或访问令牌 / `KIMI_TOKEN` | `/coding/v1/usages` | 5 小时、每月及专项额度等多窗口 |
| OpenCode Go | API Key（`opencode.ai` 控制台获取） | `opencode.ai/inference/go/v1/usage` | rolling（5 小时）/ weekly / monthly 三个窗口与限流状态 |
| 火山方舟 Coding Plan / Agent Plan（含团队版） | Access Key（控制面 OpenAPI，HMAC-SHA256 V4 签名）或本机 `arkcli` 登录态 | `open.volcengineapi.com` / `arkcli usage plan` | 后端提供的百分比（Agent Plan 附带 AFP 绝对值）与刷新时间，支持多产品自动发现 |

## 卡片与交互

![单张账号卡片：状态指示、获取时间、快速操作、多窗口进度条与重置时间](docs/card-preview.png)

- **紧凑卡片头**：一行展示在线/空闲状态圆点、账号名称、套餐标签、最近获取时间，以及单卡 **刷新 / 编辑 / 折叠** 按钮；折叠后收成一行并保留最紧窗口读数。
- **顶部工具栏**：左侧为可横向滚动的供应商筛选标签（显示各供应商账号数）；右侧集成 **设置（⚙️）**、**全部折叠/展开**、**添加订阅（`+`）** 与 **刷新全部**。
- **设置菜单（⚙️）**：支持全局切换 **显示剩余量 / 显示用量**（保存后跨刷新持久化），以及在多账号时按 **默认顺序 / 剩余最少优先 / 剩余最多优先 / 按名称** 排序。
- **异常容错**：若刷新失败且此前已有成功快照，卡片会保留上次数据并标记为过期快照，不会清空已有读数。

## 安装

需要 DSH `0.2.1-alpha.3` 或更新的 `0.2.x`（推荐 `0.2.1-rc` / `0.2.2+`）。

从本仓库安装（始终获取最新版本）：

```sh
dsh plugin --profile web add github:micookie2/dsh-subscription-quota
```

或从 [GitHub Releases](https://github.com/micookie2/dsh-subscription-quota/releases) 下载对应版本的预构建 `.tgz` 包安装：

```sh
dsh plugin --profile web add -w "<release-tgz-url>"
```

装上后重启 DSH 并从左侧菜单打开 **订阅用量** 即可，无需再手动启用——安装命令会自动把插件登记进 profile 的 `dsh.profile.bundles`（本插件自带 `dsh.bundle` 清单）。

账号配置保存在 profile 的 `cordis.patch.yml`，密钥保存在 DSH 凭据服务里；卸载插件不会删除凭据。

> npm 包 `dsh-subscription-quota` 尚未发布；发布后可直接 `dsh plugin --profile web add dsh-subscription-quota`。

> 更新插件后，若新增或改动了 Remote 方法，**需要重启 DSH**（宿主按包名缓存方法表，禁用再启用不足以刷新）。仅前端改动时刷新页面即可。

## 使用

1. 左侧菜单点击 **订阅用量**，内容在右侧停靠面板打开，中间区域仍是当前会话。
2. 点击右上角 **`+`（添加订阅）**，选择供应商并填入凭据（Kimi Code 与火山方舟也可直接复用本机登录态）；点击 **测试获取** 会用当前表单值做一次只读查询，预览保存后的卡片与返回数据后再保存。
3. **从 DSH 账号导入** 可自动发现 DSH 已配置的模型账号并复用其 `apiKeyEnv` 凭据引用，不复制密钥。
4. 卡片右上角的铅笔按钮进入编辑：支持独立开关定时自动刷新、按账号设置刷新间隔（1–1440 分钟，默认 5 分钟），编辑时留空密钥表示保持原凭据不变。
5. 卡片底部 **明细** 展开各窗口数值与备注；表单内 **高级 → 调试** 展示该账号的脱敏配置引用与最近快照（不含密钥原文），支持一键复制。

## 隐私与边界

- 密钥只在 Host 向对应供应商查询时使用；浏览器端只收到额度快照与脱敏后的配置状态。
- Kimi Code 的登录态过期后需重新执行 `kimi login`，插件不刷新令牌。
- 只做只读查询，不消耗模型推理额度，不保存历史数据库，不抓取控制台 Cookie。

## 开发

```sh
npm install
npm test        # node --test，覆盖 Provider 解析、Volcengine 签名、Host 服务、Client 渲染与交互
```

源码为无构建步骤的 ESM：`index.js`（Host 服务）、`remote.js` / `typert.js`（Remote 方法表）、`client.js`（面板）、`providers/`（各供应商适配器）。新增供应商只需在 `providers/` 实现取数与标准化，并在 `providers/index.js` 注册，面板不改。

## License

[Apache-2.0](LICENSE)。Copyright 2026 micookie2.
