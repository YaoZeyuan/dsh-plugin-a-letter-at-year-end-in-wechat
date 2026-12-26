# 岁末来信

一个独立的 DSH 插件。从本机微信群聊取材，导出 TXT，再交给 DSH 写一封可以在浏览器里打开的信。

NestJS 提供任务接口和构建后的 Vue 页面。插件把它们挂载到 DSH 本机路由，DSH 侧栏打开同源页面。

## 使用

1. 在 DSH 的「插件 → 添加插件」选择本机安装包。打开左侧的「岁末来信」，点击电源按钮。
2. 选择微信账号，点击「验证读取」。插件可查找 Windows 文档目录中的微信数据。也可以通过「添加本机资料」指定账号和数据目录，填写已有的读取清单路径。准备好的资料可以在微信退出时验证。
3. 选择日期并统计群聊。按北京时间，4 月 1 日前默认选去年全年，从 4 月 1 日起默认选当年到今天。可选「最近 365 天」或手动填写日期。群聊按本人发言数排行，默认勾选到累计超过 80%。可输入数量、用预设或逐个调整。
4. 导出完成后，点击「生成来信」。DSH 使用当前默认模型。来信生成后可在默认浏览器中打开。

每封信有一个任务目录，含「聊天记录」文件夹、导出索引和生成后的 `来信.html`。写信重试会继续用同一份 TXT。发送给 DSH 默认模型的片段来自当前任务；使用远程模型时，这些片段会交给该服务处理。

## 开发

使用 Windows x64、Node.js 24、pnpm 和 DSH。本机验收使用 DSH 0.3.0-rc.5。

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm test
corepack pnpm docs:dev
```

- `src/` 放 TypeScript 实现的 DSH 宿主、NestJS 控制器、任务管理、桌面入口和写信 Prompt。
- `reader/` 放只读数据适配和并行导出工作进程源码。
- `web/` 放 Vue 3 和 TypeScript 实现的任务页面，由 Vite 构建。
- `test/` 放回归测试和合成数据的 DSH 联调脚本。
- `doc/` 放 VitePress 首页。用 `corepack pnpm docs:build` 生成静态站。

运行 `corepack pnpm pack` 生成 npm 安装包，然后用 DSH 安装该包验收。
