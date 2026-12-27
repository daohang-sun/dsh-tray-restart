# dsh-tray-restart

**重启这件事，交给托盘就好。**

给 Windows 版 DSH Desktop 的托盘菜单加一项 **「重启 DeepSeek Harness」**：点一下，整个应用（含 Host）利落重启；DSH 升级后补丁自动重打；关闭或卸载插件，桌面外壳干干净净还原。

> 非官方外壳补丁，仅支持 Windows。点「重启」不弹确认，正在运行的任务会中断。

```
打开 DeepSeek Harness
──────────────
重启 DeepSeek Harness
──────────────
退出 DeepSeek Harness
```

## 亮点

- **一键重启**：走 `app.relaunch()` 加跳过退出确认的退出流程，不用手动退出两次。
- **升级自愈**：Host 每次启动都会检查并重新打补丁，DSH 升级换了外壳也不怕。
- **来去干净**：关闭或卸载时还原原始外壳；普通「退出」仍保留任务确认。
- **会说 8 种语言**：菜单文案跟随 DSH 界面语言切换，未知语言回退英文。
- **有备无患**：补丁前先备份、写入前先校验，失败不会留下半成品。

## 安装

在 DSH 的 **Plugins / 插件** 页面选择 **Add plugin**，输入：

```
github:daohang-sun/dsh-tray-restart
```

安装并启用后，**重启一次 DSH**（托盘 →「退出 DeepSeek Harness」→ 重新打开），菜单里就会出现「重启 DeepSeek Harness」。也可以 `git clone` 后在插件页选择本地目录。

## 用之前知道这些

- 仅 **Windows** 的打包版 **DSH Desktop**；`web` 配置和开发模式启动会自动跳过。
- 补丁需要写入安装目录（`resources\app.asar` 或解包后的 `resources\app\lib\main.js`），因此需要该目录的写权限。
- 托盘菜单在启动时构建：**启用或关闭插件后，都要重启一次 DSH 才能看到菜单变化**。
- 按 **0.4.0-rc.1** 的外壳结构编写。DSH 大版本改动外壳时，锚点可能失配（状态 `unsupported`，不会写入），此时需要更新补丁。
- 只管托盘那一小块，不收集数据、不发网络请求。

## 常用命令

在插件目录运行：

```powershell
node tools/tray-restart.mjs status    # 看看现在什么状态
node tools/tray-restart.mjs apply     # 立即打补丁 / 按新文案重建
node tools/tray-restart.mjs restore   # 还原出厂外壳
```

想改菜单文案？只动 [lib/labels.js](lib/labels.js) 里对应语言那一行，再 `apply` 并重启 DSH；插件下次启动也会自己发现并重建。命令行默认自动识别当前安装，也可用 `--asar` / `--main` 指定路径。

## 备份与回滚

原始外壳、备份元数据和最近一次结果，都放在 `%DSH_HOME%\tray-restart`（默认 `%USERPROFILE%\.dsh\tray-restart`）：

```
lib-main.original.bin   原始 lib/main.js
backup.json             形态 / 路径 / 大小 / SHA-256 / DSH 版本
status.json             最近一次检查、打补丁或还原的结果
```

`restore` 只在「当前外壳正是这份备份对应的补丁版本」时回滚；DSH 升级后不会拿旧壳盖新版本。如果没先关插件就直接删了依赖，跑一次 `restore` 即可。

## 启用、关闭与升级

| 操作 | 外壳 | 托盘菜单 |
| --- | --- | --- |
| 启用（或新装） | 下次 Host 启动时写入补丁 | 重启 DSH 后出现「重启」 |
| 关闭插件 | 立即还原原始外壳 | 重启 DSH 后恢复出厂两项 |
| 卸载插件 | 先关闭（会还原），再移除依赖 | 同上 |
| DSH 升级 | 新外壳替换旧外壳，补丁丢失 | 首次启动自动重打，再次重启后可见 |

是否还原由插件自己判断：关闭或卸载会先改写 profile，插件看到自己已不在 profile 里才还原；正常退出 DSH 时 profile 没变，补丁不会撤掉。

## 实现一瞥

托盘只能由 Electron 主进程创建，所以插件给桌面外壳的主进程打了一个小补丁：插入「重启」菜单项，并把点击接到 `app.relaunch()` 的重启流程。兼容 `app.asar` 内的 `lib/main.js` 与解包后的 `resources\app\lib\main.js` 两种形态；改归档时保持条目偏移、大小与 SHA-256 一致，其余条目逐字节不变。

## 目录结构

| 文件 | 作用 |
| --- | --- |
| `index.js` | Host 入口：启动时打补丁，关闭 / 卸载时还原 |
| `lib/patcher.js` | 外壳定位、asar 与解包形态读写、校验、备份 / 还原 |
| `lib/labels.js` | 8 种语言的托盘文案（改文案只动这里） |
| `tools/tray-restart.mjs` | 命令行：status / apply / restore |
| `cordis.patch.yml` | bundle 补丁层 |
| `locale/en.json`、`locale/zh.json` | 插件页标题与简介 |
| `icon.svg` | 插件图标 |
| `LICENSE` | MIT 许可证 |

## 许可证

[MIT](LICENSE)
