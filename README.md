# 反馈与建议（feedback-board）

WorkStudio 插件：在应用里提交需求建议、使用 BUG、使用咨询和其他反馈，带上截图、提交人和系统环境。完成一次本插件的钉钉授权后，提交由员工自己的账号直接追加到团队钉钉在线表格「反馈群问题记录清单」；不需要收集服务或共享 token。记录先保存在插件私有目录，再写表格。

## 功能

- **一个表单收完**：四类反馈，描述最多 4000 字，支持粘贴、拖入或选择截图（PNG/JPG，最多 6 张，单张 ≤ 12MB）。
- **员工自己的钉钉授权**：点击「钉钉授权」用本插件自带的 DWS 完成设备码登录，授权后自动回填姓名和部门；也可以继续手填默认姓名、部门，提交时修改的身份同样会记住。授权流程只使用本插件的私有数据目录，不读取其他插件的登录资料。
- **直写团队表格**：授权后，提交直接追加到「反馈群问题记录清单」（默认表已随插件公开），截图上传后写入附件列，消息 ID 用于避免重复；不需要收集服务或共享 token。
- **不丢数据**：提交先写插件私有目录的 `feedback.jsonl`，再尝试写表；表格写入失败时本地记录照常保留并提示原因。
- **兼容回退**：未授权时仍可配置旧的收集接口或 AI 表格/群机器人；未授权且没有旧配置时只保存在本机。
- **可选语音转写**：页面录音需要宿主授予麦克风权限；未授权时仍可用系统自带听写。配置识别接口后音频会交给配置的服务，插件不内置第三方语音服务。
- **反馈查看**：插件页面只提供提交和设置；汇总记录统一在钉钉在线表格查看。

## 使用介绍

打开 WorkStudio 插件面板里的「反馈与建议」，选择反馈类型，按提示写清问题或需求，可粘贴、拖入或选择多张截图；首次使用时点击页面顶部的「钉钉授权」，按提示在浏览器/钉钉中确认后，姓名和部门会自动填入；也可以直接在页面下方「身份与收集接口设置」手动填写并保存。点击提交后记录先写入本机插件数据目录，再由本插件用员工自己的授权写入团队表格；未授权时才回退到旧的收集接口/AI 表格配置。

## 使用场景

- **需求建议**：收集新功能、体验改进和流程优化想法。
- **使用 BUG**：反馈插件报错、页面异常、操作无响应等问题，可附截图和系统环境。
- **使用咨询**：记录配置、安装、使用方式等需要协助的问题。
- **其他**：兜底收集无法归入以上类型的反馈。

## SDK 边界

- 使用 WorkStudio 插件 SDK 0.3.8 的公开能力：`definePlugin` 注册引擎，`scope.settings` / `scope.secrets` / `scope.files` / `scope.log` 读写插件私有数据，命令契约由 SDK 生成。
- 不读取宿主或其它插件的配置文件、数据库、凭证、会话，不读取 `app.asar`。身份授权使用插件自带的 DWS 运行时，配置、缓存与密钥只写入本插件私有数据目录；不会复用其它钉钉插件的登录态。
- 包内不包含访问令牌、AppSecret、内部接口地址或任何环境配置；默认反馈表的 node/sheet ID 随插件公开，用于员工授权后直接写入，表权限由钉钉表格的共享设置控制（当前为「企业内公开 / 可编辑」）。访问令牌只保存在本插件自己的钉钉授权目录或宿主密钥存储，不进入清单、页面或日志。
- 只读写自己的数据目录，不修改宿主代码。

## 安装与构建

```bash
npm install              # 安装 SDK 与构建依赖
npm run build            # 打包引擎、复制页面、生成命令/页面契约
npm run package          # 生成 release/feedback-board-0.3.0.zip 与 .sha256（含四平台 DWS 运行时）
npm run package:installer # 生成给同事的安装包
```

源码在 `src/`，构建产物在 `dist/`；提交或发布前先跑 `npm run build`。

安装：WorkStudio → 插件 → 手动安装 → 选择 `release/feedback-board-<version>.zip`。装好后打开「反馈与建议」。

首次使用点击「钉钉授权」即可自动回填姓名和部门；授权后提交直接写「反馈群问题记录清单」。也可在「身份与收集接口设置」中手填身份，并配置旧的收集接口/AI 表格作为兼容回退。设置保存在这台机器的插件数据里。

## 命令

| 命令 | 说明 |
| --- | --- |
| `feedback-board.submit` | 提交反馈。已授权时直接写默认表；未授权时回退旧接口。`type` / `text`（必填）/ `name` / `dept` / `shots`（页面签发令牌数组，最多 6 张）/ `shot`（兼容字段） |
| `feedback-board.list` | 按时间倒序读取本机收件箱 |
| `feedback-board.configure` | 设置默认身份、可选的收集接口、语音接口和旧的钉钉表格/群通知配置；`clearToken` 等字段可清除凭证 |
| `feedback-board.state` | 读取收件箱统计、接口与钉钉配置状态、默认身份、系统环境和插件版本 |
| `feedback-board.saveShot` | 保存页面提交的截图文件 |
| `feedback-board.transcribe` | 使用用户配置的识别接口转写音频 |
| `feedback-board.feed` | 兼容命令：读取收集服务或钉钉表格；插件页面不再展示列表 |
| `feedback-board.setState` | 兼容命令：回写处理状态；插件页面不再展示列表 |
| `feedback-board.probe` | 检测已配置的钉钉表格连接 |
| `feedback-board.notifyTest` | 测试已配置的群机器人通知 |
| `feedback-board.authStatus` | 读取本插件自己的钉钉授权状态、姓名和部门 |
| `feedback-board.authStart` | 启动本插件自己的钉钉设备码授权，返回授权链接 |
| `feedback-board.authLogout` | 退出本插件的钉钉授权，并清空自动回填的姓名和部门 |

命令默认对 Agent 不可见。

## 默认反馈表

插件内置默认目标表格，授权后直接写入：

- 表格：[反馈群问题记录清单](https://alidocs.dingtalk.com/i/nodes/gwva2dxOW4KgzkMEhnM0OAnP8bkz3BRL)
- node：`gwva2dxOW4KgzkMEhnM0OAnP8bkz3BRL`
- sheetId：`kgqie6hm`
- 共享权限：**企业内公开 / 可编辑**。员工需使用有权限的企业账号完成插件授权；不需要为插件单独开 AppKey/AppSecret，也不需要员工再配置服务地址。

写入列映射：

| 列 | 内容 |
| --- | --- |
| A | 类型（需求建议 / 使用BUG / 使用咨询 / 其他） |
| B | 需求描述 |
| C | 附件/图片（上传成功后的图片附件；失败原因会写在单元格里） |
| D | 备注 |
| E | 处理人 |
| F | 状态（新记录为「未处理」） |
| G | agent/插件 版本 |
| H | 提交时间 |
| I | 发布人姓名 |
| J | 部门 |
| K | 消息ID（去重） |
| L | 处理建议 |
| M | 处理人 |

同一消息 ID 已存在时不重复追加；文字行写入成功后，截图更新失败不会回滚该行，提交回执会说明失败数量。表格列顺序与写入映射耦合，调整列顺序需要同步修改 `src/feedback-table.js`。

## 数据落盘

插件私有目录下：

```text
<dataDir>/
├── feedback.jsonl      # 每行一条反馈
├── shots/              # 截图
├── dws/                # 独立的钉钉授权配置与缓存
└── runtime/            # 已解压的 DWS 运行时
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

## 兼容：旧收集接口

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

## 兼容：旧的钉钉 AI 表格与群通知

默认直写已经由本插件的钉钉授权完成；这里保留旧的 AI 表格直写，仅在未授权或需要旧收集服务兼容时使用。设置中可手动填写企业应用的 AppKey/AppSecret、操作人 ID，以及 Base、数据表、视图；页面留空时不启用旧直写。截图走三步上传：申请地址 → PUT → 写入附件。写入失败只记录原因，不阻断本地保存。默认版本为插件版本 `0.3.0`，可用 `dtVersion` 覆盖。

群通知使用自定义机器人 webhook，通知只广播、不 @ 人，避免重复收录；群通知失败不影响写表。

## 测试

```bash
npm test               # 单元 + 假钉钉端到端 + 页面渲染
npm run test:unit      # 引擎行为
npm run test:e2e       # 完整 HTTP 链路（假钉钉）
npm run test:render    # 无头浏览器跑页面
npm run verify -- release/feedback-board-0.3.0.zip  # 校验安装包
```

测试使用隔离假 scope，不访问真实收集服务；授权单测通过本地桩 DWS 可执行文件验证设备码链接、状态校验与身份回填。渲染测试依赖本机 Chrome 可用于 headless 启动。

## 发布约束

- 发布包只包含运行产物、清单、接口契约、本说明和 DWS 运行时（Zstandard 压缩）；不包含源码、测试、开发依赖、密钥、账号、内部接口地址或用户私人数据。默认反馈表的 node/sheet ID 属于公开配置，随插件打包。
- 访问令牌、AppSecret 和环境覆盖项由用户在设置中填写，不通过打包时替换源码注入。
- 如提交到插件 Registry，需要把源码放到可公开审计的仓库，在 Release 中发布 ZIP 与校验值，并在 Registry 提交入口；插件清单与实现不依赖宿主私有模块。


## 可选：本插件自己的钉钉授权

本插件自带 DWS 运行时，不依赖系统里已安装的 `dws`，也不会读取其它钉钉插件的配置。运行时默认随 `npm run package` 打包四个平台（macOS arm64/x64、Linux x64、Windows x64）。构建机器无法访问 GitHub 时可复用已有运行时：

```bash
DWS_RUNTIME_DIR=/path/to/dist/dws npm run package   # 复用含 runtimes.json/runtimes.zst 的预构建目录
WORKSTUDIO_DWS_RUNTIME_DIR=/path/to/runtime npm test # 测试时覆盖运行时根目录（可含 dws 或 runtimes.json）
```

授权使用钉钉设备码流程：插件启动 `auth login --device --no-browser --format json`，将返回的 `https://login.dingtalk.com/oauth2/device/verify.htm?...user_code=...` 交给宿主打开；完成后用 `auth status --readonly` 校验登录态，再用 `contact user get-self` 读取姓名和部门。退出授权会删除本插件自己的 DWS 登录态并清空自动回填的姓名和部门。

后续如果 WorkStudio 提供跨插件的统一授权能力，只需替换本模块的授权适配层，页面表单和提交逻辑不需要改动。
