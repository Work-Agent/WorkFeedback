# WorkStudio 反馈插件 · 交付说明

2026-12-24 · 插件 `feedback-board` **0.3.0**

本目录是插件源码与构建脚本。给同事分发时用 `release/feedback-board-0.3.0-安装包.zip`，里面已经带好《安装与使用.md》，不需要他们看源码。

## 产物

| 路径 | 内容 |
| --- | --- |
| `release/feedback-board-0.3.0.zip` | 插件本体，手动安装选这个 |
| `release/feedback-board-0.3.0.zip.sha256` | 插件包校验值 |
| `release/feedback-board-0.3.0-安装包.zip` | 对外分发包：插件 + 校验值 + README + 详细说明 |
| `tools/suite/README-install.md` | 安装包里的 README 源文件 |
| `tools/suite/docs/安装与使用.md` | 安装包里的详细说明源文件 |

## 重新构建

```bash
npm run package:installer
node tools/verify.mjs release/feedback-board-0.3.0.zip
```

`package:installer` 会先跑 contracts、打出插件 ZIP，再组装安装包；插件 SHA-256 每次构建都会重新计算，安装包 SHA-256 也随之更新。构建机器无法访问 GitHub 时，先准备一份含 `runtimes.json` / `runtimes.zst` 的 DWS 运行时目录，再设 `DWS_RUNTIME_DIR=<该目录>` 执行上面的命令。

## 运行方式

插件只负责提交；查看和处理统一在钉钉在线表格「反馈群问题记录清单」。

插件用员工自己的钉钉授权（内置 DWS）直接写入在线表格并上传截图；插件包里不含 AppSecret。

默认直接写团队在线表格；旧的 `FEEDBACK_ENDPOINT`/`FEEDBACK_TOKEN` 仅作为兼容配置在打包时注入或运行时设置。

## 三个限制

1. **语音按钮不可用**：WorkStudio 宿主拒绝 `media` 权限，页面拿不到麦克风；用 macOS 连按两下 `Fn` 听写替代。
2. **插件内不展示反馈列表**：查看和处理统一到钉钉在线表格。
3. **提交依赖本机钉钉授权**：未授权或授权失效时只落本机，不会自动补写。

## 分发边界

0.3.0 是手动安装包，不包含欢迎页入口，也不修改 `app.asar`。要让插件进入 0.6.9 的默认 COS 渠道，需要另建 PluginRegistry 条目并同步 COS，不能只发这个 ZIP。
