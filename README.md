# dsh-tray-restart

为 **Windows 版 DSH Desktop** 的系统托盘右键菜单增加 **「重启 DeepSeek Harness」**，并在 DSH 更新后自动重新打补丁。关闭或卸载插件时自动把桌面外壳还原为出厂状态。

> 这是一个 **DSH 插件（bundle）**，通过改写 DSH Desktop 的 Electron 主进程外壳来扩展原生托盘菜单；不是 DeepSeek 官方插件。

```
打开 DeepSeek Harness
──────────────
重启 DeepSeek Harness
──────────────
退出 DeepSeek Harness
```

点击「重启」会立即重启整个应用（Electron 主进程 + 内置 dsh Host）：**不弹确认框，正在运行的任务会中断**。普通「退出」仍保留原有的任务确认。

> 托盘菜单由 Electron 主进程在**启动时**构建，所以无论打上还是撤掉这个菜单项，都要重启一次 DSH 才能看到变化。

## 功能

- 在 Windows 托盘菜单中插入「重启 DeepSeek Harness」及其后的分隔线。
- 点击后走 `app.relaunch()` + 跳过退出确认的退出流程；不需要手动退出两次。
- 插件在 Host 每次启动时调用 `applyPatch()`：DSH 升级替换外壳后，补丁会在下次启动自动重新应用。
- 插件被关闭或卸载时还原外壳（通过 `ctx.effect` 的清理回调，先判断 profile 是否仍然选中该插件）。
- 菜单文案随 DSH 界面语言切换，内置 8 种语言，未知语言回退到英文。

## 环境要求

- **Windows**（`win32`），且是打包版 **DSH Desktop**（存在 `resources\app.asar` 或解包形态的 `resources\app\lib\main.js`）；`web` 配置、开发模式启动会自动跳过（状态为 `unavailable`）。
- 当前安装目录写权限：补丁需要写入 `app.asar` 或 `lib/main.js`，并在 `%DSH_HOME%\tray-restart`（默认 `%USERPROFILE%\.dsh\tray-restart`）保存备份与状态。没有写权限时状态文件记录 `error`，不影响 DSH 运行。
- 已在 DSH **0.4.0-rc.1** 上验证。清单不声明 DSH 版本限制，可安装到其他版本；但补丁绑定桌面外壳的代码结构，DSH 大版本改动外壳时锚点可能失配（状态 `unsupported`，不会写入）。

## 安装

在 DSH 的 **Plugins / 插件** 页面选择 **Add plugin**，输入 Git 仓库地址：

```
github:daohang-sun/dsh-tray-restart
```

也可以在对话里让助手调用 `plugin_manager` 的 `install_bundle`，`target` 填 `github:daohang-sun/dsh-tray-restart`；或克隆仓库后选择本地目录。

安装并启用后，插件会在 Host 启动时写好补丁；**重启一次 DSH**（托盘 →「退出 DeepSeek Harness」→ 重新打开）即可看到「重启 DeepSeek Harness」。

### 从源码本地安装

```powershell
git clone https://github.com/daohang-sun/dsh-tray-restart.git
# 然后在 DSH 的 Plugins → Add plugin 中选择该目录
```

## 文案与语言

菜单文案按 DSH 桌面外壳内置的 8 种语言给出，和官方「打开 / 退出」一样带产品名，并遵循各语言的语序（日语、德语把产品名放在前面）：

| 语言 | 菜单项 |
| --- | --- |
| `en` | Restart DeepSeek Harness |
| `zh` | 重启 DeepSeek Harness |
| `ja` | DeepSeek Harness を再起動 |
| `es` | Reiniciar DeepSeek Harness |
| `fr` | Redémarrer DeepSeek Harness |
| `de` | DeepSeek Harness neu starten |
| `ru` | Перезапустить DeepSeek Harness |
| `pt` | Reiniciar DeepSeek Harness |

文案表在 [lib/labels.js](lib/labels.js)，键是外壳自己用的字典键（`zh-CN` 归到 `zh`，`pt-BR` 归到 `pt`）；外壳将来新增的语言没有词条时回退到 `en`。文案在**构建菜单时**解析，所以在 DSH 里切换界面语言后，托盘菜单会跟着变，不需要重启。

### 手动修改文案

1. 编辑 [lib/labels.js](lib/labels.js) 里对应语言的那一行，例如把 `zh` 改成 `重启 DSH`。
2. 在插件目录运行（也可以跳过，让插件在下次 Host 启动时自己发现并重建）：

   ```powershell
   node tools/tray-restart.mjs apply
   ```

3. 重启一次 DSH。
4. 用 `node tools/tray-restart.mjs status` 检查：`labelsCurrent: true` 表示已安装的补丁与当前文案表一致。

说明：

- 改文案不会让补丁失效。补丁代码里只有这段文案表，改完由 patcher 从自己的备份重建整个条目（状态 `updated`），不需要先 `restore`。
- 只改文案不需要动 `PATCH_VERSION`；改注入的代码结构（菜单项、锚点逻辑）才需要把它加 1。

## 启用 / 关闭 / 卸载的行为

| 操作 | 外壳 | 托盘菜单 |
| --- | --- | --- |
| 启用插件（或新装） | 下次 Host 启动时写入补丁 | 重启 DSH 后出现「重启」 |
| **关闭插件**（bundle 或插件行开关） | 立即还原为原始 `lib/main.js` | 重启 DSH 后恢复出厂两项 |
| 卸载插件 | 先关闭（会还原），再移除依赖 | 同上 |
| DSH 升级 | 更新会替换外壳，补丁丢失 | 升级后第一次启动自动重打补丁；再次重启后可见 |

关闭时是否还原由插件自己判断：卸载/关闭会先改写 profile 的 `package.json`（`dsh.profile.bundles`）或 `cordis.patch.yml`（`disabled: true`），插件在卸载回调里看到「已经不在 profile 里」，才执行还原；正常退出 DSH 时 profile 没变，所以**不会**把补丁撤掉。

如果插件在 DSH 没运行时被直接删除（例如手工删掉 profile 里的依赖），插件没有机会执行还原，此时运行一次 `restore` 即可（见下文命令行）。

## 补丁实现

托盘菜单只能由 Electron 主进程创建，Host 插件运行时无法向已存在的托盘追加原生菜单项。因此本插件的做法是直接改写桌面外壳的主进程代码，按安装形态分两种：

- **打包形态**：`<DSH 安装目录>\resources\app.asar` 内的 `lib/main.js`
  - 保持该条目在归档中的原有偏移，把条目改小后写入补丁版，并同步更新归档头中该条目的 `size` 与 SHA-256 完整性哈希（等长替换，头部字节数不变）；
  - 归档长度不变，其余条目逐字节不变；为容纳补丁代码，按需删除 bundler 生成的 `//#region` / `//#endregion` 标记注释（纯注释，无行为影响）。
- **解包形态**：`<DSH 安装目录>\resources\app\lib\main.js`（由 dsh-purge 等解包工具生成，此时 Electron 直接加载这个文件）
  - 按普通文本文件读写：先写入同目录临时文件再改名替换（被占用时退回原地重写），写入后回读校验，校验失败自动写回备份。

两种形态都：打补丁前用语法解析校验补丁代码，写入前先备份原始 `lib/main.js`，任何一步失败都不留下半成品。

补丁内容：托盘菜单插入「重启 DeepSeek Harness」项及其后的分隔线、`DesktopTray` 增加 `restart` 回调并接到 `app.relaunch()` + 跳过退出确认的退出流程。

## 备份与回滚

打补丁前会备份原始的外壳文件：

```
%DSH_HOME%\tray-restart\            （默认 %USERPROFILE%\.dsh\tray-restart）
├── lib-main.original.bin   # 原始 lib/main.js
├── backup.json             # 备份元数据（形态 / 路径 / 大小 / SHA-256 / DSH 版本）
└── status.json             # 最近一次检查、打补丁或还原的结果
```

手工回滚（在插件目录运行）：

```powershell
node tools/tray-restart.mjs restore
```

`restore` 只在「当前安装的外壳正是该备份对应的补丁版本」时回滚；如果 DSH 已升级（补丁对应的是旧外壳），会拒绝执行，避免把旧版 `main.js` 写到新版安装上。

## 命令行

```powershell
node tools/tray-restart.mjs status     # 查看状态（不写文件）
node tools/tray-restart.mjs apply      # 立即打补丁 / 按新文案重建
node tools/tray-restart.mjs restore    # 还原出厂外壳
```

`--asar <path>` 指定打包形态的 `app.asar`，`--main <path>` 指定解包形态的 `lib/main.js`；都不给时自动识别当前安装。

也可以让 DSH 自带的运行时以 Node 模式执行（适用于没有系统 Node 的机器）：

```powershell
$env:ELECTRON_RUN_AS_NODE = "1"
Start-Process -FilePath "<DSH 安装目录>\DeepSeek Harness.exe" `
  -ArgumentList "`"$PWD\tools\tray-restart.mjs`" status" -Wait -NoNewWindow
$env:ELECTRON_RUN_AS_NODE = $null
```

`status.json` 的 `state` 取值：`patched`（新打补丁，等待重启生效）、`updated`（已安装的补丁与当前文案表/补丁版本不一致，已重建）、`already-patched`（补丁已是当前版本）、`restored`（已还原）、`unpatched`（未打）、`unsupported`（外壳锚点失配，未写入）、`patched-stale`（有旧补丁但没有可重建的备份）、`stale-backup`（备份与当前安装不匹配，拒绝还原）、`unavailable`（未找到外壳，跳过）、`error`（出错，未写入）。`status` 命令还会报告 `mode`（`asar` / `file`）与 `labelsCurrent`。

## 适用范围与限制

- 仅 **Windows**；仅 **打包版 DSH Desktop**。`web` 配置、开发模式启动会自动跳过（状态为 `unavailable`）。
- 这是对桌面外壳的**非官方补丁**：DSH 大版本改动桌面外壳代码时，锚点可能失配（状态 `unsupported`，不会写入），此时需要更新本插件的 `lib/patcher.js`。
- 菜单项行为是完整重启（等价开发模式的「重启应用与 Host」），没有任务确认。
- 文案只覆盖外壳内置的 8 种语言；新语言回退到英文，可在 `lib/labels.js` 里补一条。
- 插件状态与备份保存在 DSH 主目录（`DSH_HOME` 或 `~/.dsh`）下的 `tray-restart` 目录；不会上传任何数据或发起网络请求。

## 插件清单

- `package.json` 声明 `dsh.bundle.patch`（`cordis.patch.yml`）、`dsh.bundle.platforms: ["win32"]`、`license: MIT`；不声明 `engines.dsh` 或 DSH peer 依赖，因此没有版本门禁。
- 导出 `./locale/*.json` 与 `./icon`；`locale/en.json`、`locale/zh.json` 提供 `meta.title` 与 `meta.description`。
- `icon.svg` 为 36×36 原创图标。

## 目录结构

| 文件 | 作用 |
| --- | --- |
| `index.js` | Host 插件入口：启动时打补丁，插件被关闭/卸载时还原 |
| `lib/patcher.js` | 外壳定位、asar 与解包两种形态的读改写、语法校验、备份/还原 |
| `lib/labels.js` | 各语言的托盘文案（改文案只动这里） |
| `tools/tray-restart.mjs` | 命令行：status / apply / restore |
| `cordis.patch.yml` | bundle 补丁层，插入 `dsh-tray-restart` 行 |
| `locale/en.json`、`locale/zh.json` | 插件页标题与说明 |
| `icon.svg` | 插件图标 |
| `LICENSE` | MIT 许可证 |

## 许可证

[MIT](LICENSE)
