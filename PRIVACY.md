# Privacy / 隐私说明

## English

Relay has no developer-operated backend, analytics, advertising, or tracking. It does not intercept AI replies or keep permanent prompt history. Selected providers receive search terms, messages, and attachments according to the actions you choose and process them under their own terms and privacy policies.

### Local data

| Data | Handling |
| --- | --- |
| New-tab recovery task | Exact text, selected destinations, source tab and window, destination tabs, timestamps, per-service progress and results, and file metadata (name, MIME type, size, modified time) stored in `chrome.storage.session`. No cloud sync or local/sync storage of prompts. |
| Attachment contents | Kept only in memory while composing, sending, and recovering an unsuccessful task. The running background worker can restore files after launcher navigation. If it restarts, reselect missing files. |
| Last service choices | Single-service ID, Multiple services on or off, and the selected multi-service IDs, saved in extension-origin `localStorage`. |
| Service order and visibility | Service IDs in your chosen order and the IDs of hidden services, saved in extension-origin `localStorage`. |
| Ask with Relay text | The selected text, kept in `chrome.storage.session` under a one-time key until the new launcher reads it, then removed. The text is not placed in the launcher URL. |
| Service check | **Check services** types a fixed test text into a new chat on each visible chat service, then clears it. Relay does not send it or include any of your content. |
| Delivery log | The last 50 deliveries: time, service, result, error, Relay version, prompt length, number of files, timings, and page state such as tab visibility, page type and the number and length of messages. No prompt text, file names, conversation links or replies. Kept on this device in `chrome.storage.local` until you clear it in the options, newer deliveries replace it, or you remove Relay. Relay does not send it anywhere. |
| Google search | Terms appear in the destination URL and may enter browser history. |
| Clipboard | Changed only by an explicit **Copy prompt** or **Copy log**; system clipboard history/sync settings then apply. |

Once all selected operations succeed, recovery text, file metadata, and retained attachment contents are removed. Failed or unconfirmed tasks retain the draft. Closing the source tab clears its recovery record and retained attachments; an in-progress multi-service send finishes without storing a recovery record. On access, a record and its retained attachments expire one hour after completion, or one hour after creation if the worker was interrupted. Active jobs retain their draft until completion. An accepted replacement request replaces the previous recovery record and retained files. Disabling, reloading, or updating the extension, or restarting Chrome, clears session memory. Recovery data is not exposed to content scripts under the default session access policy.

### Permissions

| Permission | Purpose |
| --- | --- |
| `tabs` | Identify the launcher, open, navigate, or focus destination tabs, close the launcher after a confirmed multi-service send, and close service-check tabs that pass. |
| `tabGroups` | Name and keep open the tab group for multi-service destination tabs. |
| `contextMenus` | Add **Ask with Relay** to the menu for selected text. Relay reads only the selection you choose it for. |
| `notifications` | Report failed or unconfirmed delivery, and return to the launcher on click. |
| `storage` | Keep temporary new-tab recovery tasks and Ask with Relay text in session memory, and the delivery log on this device. |

Content scripts run on the eight supported chat services and supported Google AI Mode pages. The delete shortcut uses the provider's own controls on the current conversation. Ordinary Google searches open a search URL.

## 简体中文

Relay 没有开发者后端、使用分析、广告或跟踪，不截取 AI 回复，不保存永久提问历史。所选服务根据你的操作接收搜索词、消息和附件，并按各自条款与隐私政策处理。

### 本地数据

| 数据 | 处理方式 |
| --- | --- |
| 新标签页恢复任务 | 完整文字、所选服务、来源标签页和窗口、目标标签页、时间、各服务的发送进度和结果，以及文件元数据（文件名、MIME 类型、大小及修改时间）暂存在 `chrome.storage.session`，问题不写入 local/sync 存储或云端同步。 |
| 文件内容 | 编辑、发送和恢复未成功的任务时只保留在内存中。运行中的后台可在启动器页面跳转后恢复附件。后台重启后需要重新选择缺失的文件。 |
| 上次选择的服务 | 单选服务 ID、Multiple services 开关状态和多选服务 ID，保存在扩展来源的 `localStorage`。 |
| 服务顺序和显示 | 你设定顺序下的服务 ID 及被隐藏的服务 ID，保存在扩展来源的 `localStorage`。 |
| Ask with Relay 文字 | 选中的文字以一次性键暂存在 `chrome.storage.session`，新启动器读取后立即删除。文字不会写入启动器 URL。 |
| 服务检查 | 点击 **Check services** 后，Relay 会在每个显示的聊天服务的新对话中填入固定的测试文字，然后清空。不会发送，也不包含你的任何内容。 |
| 发送日志 | 最近 50 次发送的时间、服务、结果、错误、Relay 版本、问题长度、附件数量、各步骤耗时，以及标签页是否可见、页面类型、消息数量和长度等页面状态。不含问题原文、文件名、对话链接或回复。保存在本机的 `chrome.storage.local`，直到你在选项页清除、被新记录替换或移除 Relay。Relay 不会把日志发送到任何地方。 |
| Google 搜索 | 搜索词包含在目标 URL 中，可能进入浏览器历史。 |
| 剪贴板 | 仅主动点击 **Copy prompt** 或 **Copy log** 时覆盖；之后受系统剪贴板历史 / 同步设置影响。 |

所有所选操作均成功后，会移除恢复任务中的文字、文件元数据及保留的附件内容。失败或未确认发送时会保留草稿。关闭来源标签页会清理恢复记录及保留的附件；进行中的多服务发送会继续完成，不再写入恢复记录。再次访问时，已完成的记录及附件从完成起保留一小时，后台中断的记录从创建起保留一小时。仍在运行的任务会保留草稿直到完成。接受新请求后，会替换原来的恢复记录及保留的附件。停用、重载、更新扩展或重启 Chrome 会清空会话内存。会话恢复数据默认不向内容脚本开放。

### 权限

| 权限 | 用途 |
| --- | --- |
| `tabs` | 识别启动器，打开、导航或聚焦目标标签页，并在多服务发送全部确认后关闭启动器标签页，以及关闭检查通过的服务标签页。 |
| `tabGroups` | 为多选发送打开的标签页命名标签组并保持展开。 |
| `contextMenus` | 在选中文字的右键菜单中加入 **Ask with Relay**，只读取你选择交给 Relay 的文字。 |
| `notifications` | 提示发送失败或未确认发送，并支持点击返回启动器。 |
| `storage` | 在会话内存中暂存新标签页恢复任务和 Ask with Relay 文字，并在本机保存发送日志。 |

内容脚本在八个受支持的聊天服务和符合条件的 Google AI Mode 页面运行。删除快捷键通过服务网站自带的控件操作当前对话。普通 Google 搜索通过搜索 URL 打开。
