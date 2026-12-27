<p align="center">
  <img src="./icons/relay-256.png" width="72" height="72" alt="Relay 标志" />
</p>

<h1 align="center">Relay · Chrome 新标签页的 AI 搜索与对话</h1>
<p align="center">从一个想法开始。</p>
<p align="center">
  <a href="./README.md">English</a> ·
  <a href="#安装">安装</a> ·
  <a href="./PRIVACY.md">隐私说明</a> ·
  <a href="./CHANGELOG.md">更新记录</a>
</p>

Relay 是一款开源 Chrome 扩展。你可以在新标签页搜索 Google，也可以把同一个问题和附件同时发送给多个 AI。支持 ChatGPT、Claude、Gemini、Grok、DeepSeek、豆包、Muse 和 Claude Duet。

![Relay 的 Chrome 新标签页，默认选中 Google 搜索，并显示 AI 服务和附件按钮](./docs/relay-new-tab.png)

## 安装

1. [下载最新 master 版本](https://github.com/algorirhy/relay/archive/refs/heads/master.zip) 并解压。
2. 打开 `chrome://extensions`，启用**开发者模式**。
3. 点击**加载已解压的扩展程序**，选择解压后包含 `manifest.json` 的文件夹。
4. 打开 Chrome 新标签页。也可以把 Relay 固定到工具栏。

更新到新版本后，打开一个新标签页，Relay 会自动重新加载。如果改了文件但版本号没变，请点击扩展的**重新加载**按钮。然后刷新已打开的服务页面。如果其他扩展接管了新标签页，请停用该扩展。

## 搜索 Google 或开启单个 AI 对话

打开新标签页，或点击工具栏的 Relay 图标。选择 Google 搜索网页，或选择一个 AI 服务开启新对话，按 **Enter** 在当前标签页打开。草稿为空时会直接打开选中的服务。Muse 和 Claude Duet 都是持续主对话，发给它们的内容会接在对话后面。Relay 会记住上次选中的单个服务。

## 把同一个问题发送给多个 AI

开启 **Multiple services**，选择要发送的服务（初始全选），按 **Enter**。点 **Select all** 或 **Clear all** 可一次全选或全部取消。Relay 会记住这个模式和你选中的服务，下次打开新标签页时沿用。每个服务会按启动器上的顺序打开新标签页，并放进一个以发送时间命名的标签组（例如 `Relay Group 14:32`），Relay 会切换到其中第一个。所有服务都确认送达后，启动器标签页会自动关闭。只要有结果需要处理，启动器就会留在后台显示结果，点击通知即可回到它。从那里重试打开的标签页会加入同一个组（只要这个组还在）。提前关掉启动器不会中止发送；要停止某个服务，关掉它的标签页即可。

## 就选中的文字提问

在任意网页选中文字后右键，选择 **Ask with Relay**。Relay 会在当前页面旁边打开一个新的启动器，并把文字填进输入框。按 **Enter** 之前不会发送任何内容，你可以先补充问题、确认要发送到哪些服务。

## 选择和排列服务

点击 Relay 右上角的齿轮图标，或在 `chrome://extensions` 中打开选项（**详情** → **扩展程序选项**），也可以右键点击工具栏图标进入。拖动服务或点击箭头按钮可以调整顺序；取消勾选 **Show** 可以隐藏不用的服务。`Alt / Option + 数字` 按显示顺序编号，**Restore defaults** 会恢复默认顺序并重新显示全部九个服务。修改会立即应用到已打开的启动器。

## 检查服务是否正常

聊天网站改版后，Relay 可能无法填写或发送问题。在 Relay 的选项页点击 **Check services**，可以检查启动器中显示的所有聊天服务。Relay 会在每个网站打开新对话，填入一小段测试文字，确认发送按钮可用，然后清空文字，不会发送。这项检查不包括上传附件。

如果发送结果看起来不对，可以在同一页的 **Delivery log** 查看最近的结果，并复制详细日志用于排查。日志不包含问题原文。

显示 **Ready** 表示文字问题应该可以正常发送，对应标签页会自动关闭。否则标签页会保持打开，方便你查看原因，例如需要登录或安全验证。检查不包括文件上传。

## 附件

点击 **Attach**、把文件拖到输入区，或从剪贴板粘贴图片。Relay 最多接收 **5 个文件**，单个不超过 **10 MB**，合计不超过 **20 MB**。可用格式由各服务决定，聊天服务在网站允许时也可以只发附件。

有附件时，Google 走 Google AI Mode（AI 模式），需要同时输入问题；没有附件时仍使用普通网页搜索。发送前请先登录所选服务。

## 快捷键

**打开新标签页后，按 `Esc` 就可以在 Relay 输入。** 如果焦点仍在 Chrome 地址栏，再按一次。

| 操作 | Mac | Windows / Linux |
| --- | --- | --- |
| 打开新的 Relay 标签页并聚焦输入框 | `⌘⇧Y` | `Ctrl+Shift+Y` |
| 聚焦刚打开的 Relay 标签页的输入框 | `⌘⇧L` | `Ctrl+Shift+L` |
| 选择或切换服务（按显示位置），并聚焦输入框 | `Option+1–9` | `Alt+1–9` |
| 提交、换行、聚焦输入框 | `Enter`、`Shift+Enter`、`/` | `Enter`、`Shift+Enter`、`/` |
| 在当前支持的 AI 网站新建对话 | `⌘⇧O` | `Ctrl+Shift+O` |
| 删除当前对话 | `⌘⇧Backspace` | `Ctrl+Shift+Backspace` |
| 打开对话搜索 | `⌘K` | `Ctrl+K` |

- **删除。** ChatGPT 和 Grok 使用网站自带的快捷键。Claude、Gemini、DeepSeek、豆包、Muse 侧边对话以及 Google AI Mode 中已保存的对话，由 Relay 从当前对话的菜单中选择「删除」。网站弹出确认框时，请在站内确认。Claude Duet 不启用删除快捷键。
- **搜索。** Relay 会打开 Gemini 和 Google AI Mode 的对话搜索，其他服务使用网站自带的快捷键。Windows 和 Linux 上，Chrome 也用 `Ctrl+K` 搜索地址栏，按键时焦点需要在网页里。

Relay 的选项页会列出 Chrome 实际分配的快捷键；如果按键已被 Chrome 或其他扩展占用，会标为 **Not set**。点那里的 **Change shortcuts**，或打开 `chrome://extensions/shortcuts` 即可设置，例如 `Ctrl+Shift+O` 打开的是 Chrome 书签管理器时。

## 发送结果与恢复

同一条请求在每个服务最多点击一次发送。网站已有的文字和附件会保留，Relay 会等本次所需的附件出现后再发送。

| 提示 | 含义 |
| --- | --- |
| **Sent to …** | Relay 在网站上看到了与本次请求匹配的新消息。 |
| **Stopped before submitting** | Relay 在点击发送前停止。提示中会显示原因。 |
| **Check delivery for …** | 消息可能已经发出。重试前请先检查目标对话。 |

- **单服务。** 如果当前标签页停留在目标网站，点浏览器的「返回」可以恢复草稿。核对未确认的发送后，如需再发，点 **Retry anyway**。
- **多服务。** 再按 Enter 时只重试在提交前停止的服务。可点击 **Open** 查看对应标签页（即使页面已跳转到登录页或仍在加载）；要重试结果未确认的服务，请重新选中它。

后台重启后，重试前请重新添加或移除标记为 **(add again)** 的附件。

## 需要 AI 服务的 API 密钥吗？

不需要。Relay 使用浏览器里已有的登录状态，通过所选服务的网页发送问题和附件，无需 API 密钥、构建步骤或单独的 Relay 账号。草稿恢复会保存哪些数据，见[隐私说明](./PRIVACY.md)。

## 开发

架构、网站适配、测试与发布检查见[开发指南](./docs/DEVELOPMENT.md)。

[MIT](./LICENSE) · [GitHub](https://github.com/algorirhy/relay)
