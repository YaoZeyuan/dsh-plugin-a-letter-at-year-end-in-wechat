# 岁末来信

一个独立的 DSH 插件。从本机微信群聊取材，导出 TXT，再写一封可以在浏览器里打开的信。

NestJS 提供任务接口和构建后的 Vue 页面。插件把它们挂载到 DSH 本机路由，在当前会话的右侧预览中展示。

插件页面、资源和任务接口统一使用 `/dsh/wechat-year-end-letter/` 前缀。Vue Router 管理开机页、会话选择和任务详情，VitePress 文档站使用独立路径。

启动服务需要 Windows x64 版 DSH。其他平台的启动页会显示「施工中」，已有的本机来信仍可打开和下载。

调试时，在已登录的本机 DSH 地址后加上 `/dsh/wechat-year-end-letter/?preview=construction` 即可预览「施工中」。去掉参数即可恢复实际页面。预览不会启动或停止服务，也不会改变系统支持范围。

## 使用

1. 在 DSH 的「插件 → 添加插件」选择本机安装包。点击左下角的「岁末来信」按钮，在右侧预览中点击电源按钮。
2. 选择微信账号，点击「准备读取数据」并确认授权。插件先尝试该账号已登记的读取配置，再验证并复用本机保存的逐库密钥缓存。仍缺密钥时，若当前账号已登录并运行 Windows 微信，插件会以只读方式查询 `Weixin.exe` 内存，识别候选密钥并用每个数据库首页的 HMAC 逐库校验。验证通过的密钥保存在本机插件数据目录，下次准备自动复用。自动取得失败时，弹窗会说明原因，可确认微信已登录并保持运行后重试，或选择已有的授权读取清单。找不到账号目录时，可点击「选择微信位置」并选择微信安装或数据目录。
3. 选择日期并统计群聊。按北京时间，4 月 1 日前默认选去年全年，从 4 月 1 日起默认选当年到今天。可选「最近 365 天」或手动填写日期。群聊按本人发言数排行，默认勾选到累计超过 80%。可输入数量、用预设或逐个调整。
4. 导出完成后，按默认「快速模式」点击「生成来信」。模型理解聊天、输出 Markdown，插件用固定 HTML 模板排版。可在任务页查看进度、预览来信和下载 HTML。选择「自由模式」会在普通 DSH 对话里写信，可以继续聊或改稿。

两种模式复用任务目录里的「聊天记录」和导出索引。自由版保存在任务目录的 `来信.html`，快速版保存在 `快速版/来信.html`。快速模式使用 DSH 默认模型，分批整理材料并复用有效笔记。排版、嵌入字体和保存都由插件完成。使用远程模型时，处理中的聊天片段会交给该服务。可导入本机已有、包含「仓耳今楷 02 W04」字体的 HTML 或 CSS，两种模式都可以使用。

自动取钥只读取 Windows x64 上 `Weixin.exe` 的进程内存：先查 Windows 官方接口 `OpenProcess`、`VirtualQueryEx` 和 `ReadProcessMemory`，只识别数据库密钥候选，不保存或展示其他内存内容。候选必须通过逐库数据库页校验才会写入插件数据目录的 `keys` 子目录（默认位于 `%LOCALAPPDATA%\a-letter-at-year-end-in-wechat\keys`，插件数据目录可由 `dataDir` 配置）。密钥不会出现在页面状态、诊断输出或网络请求中；停服时清除会话内存中的副本。微信未登录时，仍可使用已缓存密钥或手工导入的读取清单。

每次启动服务后，仍需对要读取的微信资料重新授权。手工登记或选择的读取清单只在本次服务会话使用；自动取得的密钥缓存会在停服后保留，供下次准备时重新校验和复用。用「添加本机资料」登记的文件路径可供下次匹配，弹窗选择的文件用于本次会话。已经生成的 HTML 可从「历史来信」打开或下载。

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

Windows 自动取钥基于 MIT 许可的 wcdb-key-tool，许可与来源见 [`third-party/wcdb-key-tool-LICENSE.txt`](third-party/wcdb-key-tool-LICENSE.txt)。

运行 `corepack pnpm pack` 生成 npm 安装包，然后用 DSH 安装该包验收。


## 部署文档站

在 Vercel 导入仓库时，将 Root Directory 设为仓库根目录。根目录的 `vercel.json` 会使用 VitePress 构建 `doc/`，发布 `doc/.vitepress/dist`。构建使用 Node.js 24 和 `package.json` 中指定的 pnpm 版本。

在 Vercel 项目中启用 Web Analytics 后部署，文档站会使用 Vue SDK 上报访问。本机 DSH 安装包默认使用 https://a-letter-at-year-end.yaozeyuan.online 接收页面访问。DSH 使用已有的 Vue Router，把访问映射到隔离页面 `/dsh/boot`、`/dsh/workspace` 和 `/dsh/task`。这些路径只包含页面类别。
