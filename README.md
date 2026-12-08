<p align="center">
  <img src="./icons/relay-256.png" width="72" height="72" alt="Relay logo" />
</p>

<h1 align="center">Relay · Chrome New Tab for AI Search and Chat</h1>
<p align="center">Start with a thought.</p>
<p align="center">
  <a href="./README.zh-CN.md">简体中文</a> ·
  <a href="#install">Install</a> ·
  <a href="./PRIVACY.md">Privacy</a> ·
  <a href="./CHANGELOG.md">Changelog</a>
</p>

Relay is an open-source Chrome extension that lets you search Google or send the same prompt and attachments to multiple AI chatbots from a new tab. It supports ChatGPT, Claude, Gemini, Grok, DeepSeek, and Doubao.

![Relay Chrome new tab with Google Search selected, AI service shortcuts, and an Attach button](./docs/relay-new-tab.png)

## Install

1. [Download the latest master version](https://github.com/algorirhy/relay/archive/refs/heads/master.zip) and unzip it.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
4. Open a new Chrome tab. You can also pin Relay to the toolbar.

After updating the files, click **Reload** on the extension, refresh any open provider pages, and open a new tab. If another extension replaces the new tab, disable it to use Relay.

## Search Google or start one AI chat

Open a new tab or click Relay in the toolbar. Choose Google for a web search or an AI service for a fresh chat, then press **Enter** to open it in the current tab. An empty draft opens the selected service directly. Relay remembers your last single-service choice.

## Send the same prompt to multiple AI chatbots

Turn on **Multiple services**, choose your destinations (all seven start selected), and press **Enter**. **Select all** or **Clear all** changes every destination at once. Relay remembers the mode and the services you chose for the next new tab. Each service opens in a new background tab while the launcher stays open.

### Attachments

Click **Attach**, drop files onto the composer, or paste an image. Relay allows up to **5 files**, **10 MB per file** and **20 MB total**. Supported formats depend on the provider, and the chat services accept file-only drafts when their site supports it.

With files attached, Google uses Google AI Mode and requires a question. Without files, it uses ordinary web search. Sign in to the selected services before sending.

## Shortcuts

**Open a new tab, then press `Esc` to type in Relay.** Press `Esc` again if Chrome keeps focus in the address bar.

| Action | Mac | Windows / Linux |
| --- | --- | --- |
| Open a new Relay tab with the input focused | `⌘⇧Y` | `Ctrl+Shift+Y` |
| Focus the input in a fresh Relay tab | `⌘⇧L` | `Ctrl+Shift+L` |
| Select or toggle a service and focus the input | `Option+1–7` | `Alt+1–7` |
| Submit, add a new line, or focus the input | `Enter`, `Shift+Enter`, `/` | `Enter`, `Shift+Enter`, `/` |
| Start a new chat on the current supported AI site | `⌘⇧O` | `Ctrl+Shift+O` |
| Delete the current conversation | `⌘⇧Backspace` | `Ctrl+Shift+Backspace` |
| Open conversation search | `⌘K` | `Ctrl+K` |

- **Delete.** ChatGPT and Grok handle it natively. On the other services and saved Google AI Mode threads, Relay selects **Delete** from the current conversation's menu. Confirm on the site if it asks.
- **Search.** Relay opens chat search in Gemini and Google AI Mode; the other services handle the shortcut themselves. On Windows and Linux, Chrome also uses `Ctrl+K` for address-bar search, so the page must have focus.

Change shortcuts at `chrome://extensions/shortcuts`, for example if `Ctrl+Shift+O` opens Chrome's Bookmark Manager.

## Delivery and recovery

Relay clicks Send at most once per service, keeps existing site drafts and attachments, and waits for the requested files before sending.

| Result | Meaning |
| --- | --- |
| **Sent to …** | Relay saw a matching new user message on the site. |
| **Stopped before submitting** | Relay stopped before clicking Send. The result shows the reason. |
| **Check delivery for …** | The message may have been sent. Check the conversation before retrying. |

- **Single service.** If the destination page stays open, use the browser's **Back** button to recover your draft. After checking an unconfirmed send, choose **Retry anyway** to send again.
- **Multiple services.** Pressing Enter again retries only services that stopped before submitting. Use **Open** to inspect a service's tab, and select it again to retry an unconfirmed send.

If the background worker restarts, reselect or remove files marked **(add again)** before retrying.

## Do I need AI API keys?

No. Relay sends prompts and files through the selected services' websites using your existing browser sign-ins. It needs no API keys, build step, or Relay account. See [Privacy and permissions](./PRIVACY.md) for what Relay stores to recover drafts.

## Development

See the [development guide](./docs/DEVELOPMENT.md) for architecture, site adapters, tests, and release checks.

[MIT](./LICENSE) · [GitHub](https://github.com/algorirhy/relay)
