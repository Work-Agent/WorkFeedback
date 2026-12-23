# 反馈与建议（feedback-board）

WorkStudio 插件：在应用里提交需求建议、使用 BUG、使用咨询和其他反馈，带上截图、提交人和系统环境。记录先保存在插件私有目录；配置收集服务后可汇总到团队的钉钉在线表格。

## 功能

- **一个表单收完**：四类反馈，描述最多 4000 字，支持粘贴、拖入或选择截图（PNG/JPG，最多 6 张，单张 ≤ 12MB）。
- **身份只配一次**：在「身份与收集接口设置」里填写默认姓名和默认部门，保存后自动带入表单；提交时填写或修改的身份也会记住。插件不读取其他应用的登录资料，也不会自动获取姓名。
- **不丢数据**：提交先写插件私有目录的 `feedback.jsonl`，再尝试上报；网络失败不影响本地留档。
- **可选收集接口**：管理员配置 `endpoint` 和可选 `token` 后，提交会 POST 到收集服务；未配置时只保存在本机。
- **可选钉钉直写与群通知**：设置中可手动配置企业应用凭证、目标 AI 表格和群机器人 webhook；目标表、Base、视图都由用户填写，插件不内置表格或环境配置。
- **可选语音转写**：页面录音需要宿主授予麦克风权限；未授权时仍可用系统自带听写。配置识别接口后音频会交给配置的服务，插件不内置第三方语音服务。
- **反馈查看**：插件页面只提供提交和设置；汇总记录统一在钉钉在线表格查看。

## 使用介绍

打开 WorkStudio 插件面板里的「反馈与建议」，选择反馈类型，按提示写清问题或需求，可粘贴、拖入或选择多张截图；首次使用时在页面下方「身份与收集接口设置」填一次默认姓名和部门，表单会自动带入。点击提交后记录先写入本机插件数据目录，再按配置上报到团队收集服务。

## 使用场景

- **需求建议**：收集新功能、体验改进和流程优化想法。
- **使用 BUG**：反馈插件报错、页面异常、操作无响应等问题，可附截图和系统环境。
- **使用咨询**：记录配置、安装、使用方式等需要协助的问题。
- **其他**：兜底收集无法归入以上类型的反馈。

## SDK 边界

- 使用 WorkStudio 插件 SDK 0.3.8 的公开能力：`definePlugin` 注册引擎，`scope.settings` / `scope.secrets` / `scope.files` / `scope.log` 读写插件私有数据，命令契约由 SDK 生成。
- 不读取宿主或其它应用的配置文件、数据库、凭证、会话，不读取 `app.asar`，不调用钉钉 `dws` 或外部命令读取用户身份。
- 包内不包含访问令牌、AppSecret、内部接口地址、目标表格 ID 或任何环境配置；这些都在安装后由用户在设置里填写。访问令牌写入宿主密钥存储，不进入清单、页面或日志。
- 只读写自己的数据目录，不修改宿主代码。

## 安装与构建

```bash
npm install              # 安装 SDK 与构建依赖
npm run build            # 打包引擎、复制页面、生成命令/页面契约
npm run package          # 生成 release/feedback-board-0.1.0.zip 与 .sha256
npm run package:installer # 生成给同事的安装包
```

源码在 `src/`，构建产物在 `dist/`；提交或发布前先跑 `npm run build`。

安装：WorkStudio → 插件 → 手动安装 → 选择 `release/feedback-board-<version>.zip`。装好后打开「反馈与建议」。

首次使用在页面「身份与收集接口设置」中填写默认姓名、默认部门；需要使用团队收集服务时再填写接口地址和访问令牌。设置保存在这台机器的插件数据里。

## 命令

| 命令 | 说明 |
| --- | --- |
| `feedback-board.submit` | 提交反馈。`type` / `text`（必填）/ `name` / `dept` / `shots`（页面签发令牌数组，最多 6 张）/ `shot`（兼容字段） |
| `feedback-board.list` | 按时间倒序读取本机收件箱 |
| `feedback-board.configure` | 设置默认身份、收集接口、语音接口和可选的钉钉表格/群通知配置；`clearToken` 等字段可清除凭证 |
| `feedback-board.state` | 读取收件箱统计、接口与钉钉配置状态、默认身份、系统环境和插件版本 |
| `feedback-board.saveShot` | 保存页面提交的截图文件 |
| `feedback-board.transcribe` | 使用用户配置的识别接口转写音频 |
| `feedback-board.feed` | 兼容命令：读取收集服务或钉钉表格；插件页面不再展示列表 |
| `feedback-board.setState` | 兼容命令：回写处理状态；插件页面不再展示列表 |
| `feedback-board.probe` | 检测已配置的钉钉表格连接 |
| `feedback-board.notifyTest` | 测试已配置的群机器人通知 |

命令默认对 Agent 不可见。

## 数据落盘

插件私有目录下：

```text
<dataDir>/
├── feedback.jsonl      # 每行一条反馈
└── shots/              # 截图
```

`feedback.jsonl` 单条记录示例：

```json
{
  "id": "FB-20261209-101500-abcd",
  "type": "BUG",
  "text": "……",
  "name": "张三",
  "dept": "网联业务中心-开发",
  "shot": "20261209-101500-lvyicd.png",
  "shots": ["20261209-101500-lvyicd.png", "20261209-101503-ab12cd.png"],
  "at": "2026-12-09 10:15:00",
  "system": "macOS 15.5",
  "env": { "platform": "macOS", "version": "15.5", "arch": "arm64" },
  "uploaded": false
}
```

`submit` 收到非空 `name` / `dept` 时写入设置，下次打开由 `state` 带出；传空值不会清空已保存的默认值。

## 收集接口

配置 `endpoint` 后，提交会 `POST` JSON（配置了令牌则带 `Authorization: Bearer <token>`）：

```json
{
  "id": "FB-…", "type": "BUG", "text": "…", "name": "…", "dept": "…",
  "at": "2026-12-09 10:15:00", "system": "macOS 15.5",
  "env": { "platform": "macOS", "version": "15.5", "arch": "arm64" },
  "shot": { "name": "….png", "mime": "image/png", "data": "<base64>" }
}
```

接口返回 2xx 记为已上报；超时 8 秒。失败只影响 `uploaded` 标记，本地记录照常写入。

## 可选：钉钉 AI 表格与群通知

在设置中手动填写企业应用的 AppKey/AppSecret、操作人 ID，以及 Base、数据表、视图；页面留空时不启用直写。提交时通过钉钉开放平台 Notable API 写入，截图走三步上传：申请地址 → PUT → 写入附件。写入失败只记录原因，不阻断本地保存。表格字段与映射可在设置页查看；默认版本为插件版本 `0.1.0`，可用 `dtVersion` 覆盖。

群通知使用自定义机器人 webhook，通知只广播、不 @ 人，避免重复收录；群通知失败不影响写表。

## 测试

```bash
npm test               # 单元 + 假钉钉端到端 + 页面渲染
npm run test:unit      # 引擎行为
npm run test:e2e       # 完整 HTTP 链路（假钉钉）
npm run test:render    # 无头浏览器跑页面
npm run verify -- release/feedback-board-0.1.0.zip  # 校验安装包
```

测试使用隔离假 scope，不访问真实收集服务。渲染测试依赖本机 Chrome 可用于 headless 启动。

## 发布约束

- 发布包只包含运行产物、清单、接口契约和本说明；不包含源码、测试、开发依赖、密钥、账号、表格 ID 或内部服务地址。
- 环境配置由用户在设置中填写，不通过打包时替换源码注入。
- 如提交到插件 Registry，需要把源码放到可公开审计的仓库，在 Release 中发布 ZIP 与校验值，并在 Registry 提交入口；插件清单与实现不依赖宿主私有模块。
