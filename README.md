# 订阅用量 · Coding Plan quota for DSH

在 DeepSeek Harness（DSH）右侧停靠面板里统一查看多家 Coding Plan 订阅的剩余额度：剩余比例 + 重置时间为主，原始数字在明细里。支持同一供应商多账号、面板内增删改，并可复用 DSH 模型账号已配置的凭据引用。

A docked right-sidebar panel for DeepSeek Harness that shows the remaining quota of several Coding Plan subscriptions (Zhipu GLM, MiniMax, Kimi Code, Volcengine Ark) with per-account management and reuse of DSH model credentials.

![订阅用量面板：四家供应商的账号卡片](docs/quota-panel.png)

## 支持的供应商

| 供应商 | 鉴权 | 取数接口 | 展示 |
|---|---|---|---|
| 智谱 GLM Coding Plan | API Key（国内 `open.bigmodel.cn` / 国际 `api.z.ai`） | `/api/monitor/usage/quota/limit` | 积分窗口 / 原始窗口 |
| MiniMax M Plan | 订阅 Key（国内 `www.minimax.cn` / 国际 `www.minimax.io`） | `/v1/token_plan/remains` | 明确的剩余百分比；计数字段语义有版本差异时只展示原始值，不推断 |
| Kimi Code | 本机登录态（`~/.kimi-code`、`~/.kimi` 或 `KIMI_CODE_HOME`）或单独配置访问令牌 | `/coding/v1/usages` | 多窗口 |
| OpenCode Go | API Key（`opencode.ai` 控制台获取） | `opencode.ai/inference/go/v1/usage` | rolling / weekly / monthly 三个窗口的剩余比例与重置时间 |
| 火山方舟 Coding Plan / Agent Plan（含团队版） | Access Key（控制面 OpenAPI，HMAC-SHA256 V4 签名）或官方 `arkcli` 登录态 | `open.volcengineapi.com` / `arkcli usage plan` | 后端提供的百分比与刷新时间 |

## 一张卡长什么样

![单张账号卡片：剩余比例、进度条、已用与接口余量、重置时间](docs/card-preview.png)

折叠后每个账号收成一行，仍然给出最紧的那个窗口；工具栏可按「剩余最少 / 剩余最多 / 名称」重排。

## 安装

需要 DSH `0.2.3-alpha.3` 或更新的 0.2.x。

从 GitHub Release 的预构建包安装（当前推荐，无需等 npm 发布）：

```sh
dsh plugin --profile web add -w "https://github.com/micookie2/dsh-coding-plan-quota/releases/download/v0.1.10/dsh-coding-plan-quota-0.1.10.tgz"
```

或从本仓库源码安装：

```sh
dsh plugin --profile web add github:micookie2/dsh-coding-plan-quota
```

装上后重启 DSH 并从左侧菜单打开 **订阅用量** 即可，无需再手动启用——安装命令会把插件登记进 profile 的 `dsh.profile.bundles`（本插件自带 `dsh.bundle` 清单）。

账号配置保存在 profile 的 `cordis.patch.yml`，密钥保存在 DSH 凭据服务里；卸载插件不会删除凭据。

> npm 包 `dsh-coding-plan-quota` 尚未发布；发布后可直接 `dsh plugin --profile web add dsh-coding-plan-quota`。

> 更新插件后，若新增或改动了 Remote 方法，**需要重启 DSH**（宿主按包名缓存方法表，禁用再启用不足以刷新）。仅前端改动时刷新页面即可。

## 使用

1. 左侧菜单点击 **订阅用量**，内容在右侧停靠面板打开，中间区域仍是当前会话。
   工具条下方的「显示剩余量 / 显示用量」可全局切换两种读数，设置保存后对所有订阅生效。
2. 点击 **添加订阅**（`+`），选择供应商并填入凭据；**测试获取** 会用表单里的当前值做一次只读查询，先预览保存后的卡片与 Remote 原文，再决定是否保存。
3. **从 DSH 账号导入** 可复用已配置模型账号的 `apiKeyEnv` 引用，不复制密钥。
4. 卡片右上角的铅笔进入编辑；编辑时留空密钥表示不修改。**高级 → 调试** 显示该账号的配置引用与最近快照（不含密钥原文）。
5. 工具栏支持排序与折叠；默认每 5 分钟刷新，可按账号修改（1–1440 分钟）。

## 隐私与边界

- 密钥只在 Host 向对应供应商查询时使用；页面只收到额度快照与脱敏后的配置状态。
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
