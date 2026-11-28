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

Relay is an open-source Chrome extension that lets you search Google or send the same prompt and attachments to multiple AI chatbots from a new tab. It supports ChatGPT, Claude, Gemini, Grok, DeepSeek, and Doubao. Each service opens in its own browser tab.

![Relay Chrome new tab with Google Search selected, AI service shortcuts, and an Attach button](./docs/relay-new-tab.png)

## Install

1. [Download the latest master version](https://github.com/algorirhy/relay/archive/refs/heads/master.zip) and unzip it.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
4. Open a new Chrome tab. You can also pin Relay to the toolbar.

After updating the files, click **Reload** on the extension, refresh any open provider pages, and open a new tab. If another extension replaces the new tab, disable it to use Relay.

## Search Google or start one AI chat

Open a new tab or click Relay in the toolbar. Choose Google for a web search or an AI service for a fresh chat. Enter your text and press **Enter**. An empty draft opens the selected service. The launcher starts in single mode and remembers your last single-service choice.

## Send the same prompt to multiple AI chatbots

Turn on **Multiple services** and choose your destinations. All seven are initially selected. For example, select ChatGPT, Claude, and Gemini, deselect the other destinations, and press **Enter** to ask all three the same question. Read and compare their replies in their respective tabs.

The launcher stays open. Each selected service opens in a new background tab.

### Attachments

Click **Attach**, drop files onto the composer, or paste an image from the clipboard. Relay allows up to **5 files**, **10 MB per file** and **20 MB total**. Supported formats and availability depend on the selected provider. The six chat services also accept file-only drafts when their site supports it.

With files attached, Google uses Google AI Mode and requires a question. Without files, Google still uses ordinary web search. Sign in to the selected services before sending.

## Shortcuts

**Open a new tab, then press `Esc` to type in Relay.** Press `Esc` again if Chrome keeps focus in the address bar.

| Action | Mac | Windows / Linux |
| --- | --- | --- |
| Open a new Relay tab with the input focused | `⌘⇧Y` | `Ctrl+Shift+Y` |
| Focus the input in a fresh Relay tab | `⌘⇧L` | `Ctrl+Shift+L` |
| Select or toggle a service and focus the input | `Option+1–7` | `Alt+1–7` |
| Start a new chat on the current supported AI site | `⌘⇧O` | `Ctrl+Shift+O` |
| Delete the current conversation | `⌘⇧Backspace` | `Ctrl+Shift+Backspace` |
| Open chat search in Gemini | `⌘K` | `Ctrl+K` |

The number shortcuts follow the service buttons and work once the page has focus.

The delete shortcut works in ChatGPT, Claude, Gemini, Grok, DeepSeek, Doubao, and saved Google AI Mode threads. If the site asks for confirmation, confirm there.

Press `Enter` to submit, `Shift+Enter` for a new line, or `/` to focus the input from outside a text field. During IME composition, `Enter` confirms the candidate.

Customize Relay’s extension shortcuts at `chrome://extensions/shortcuts`. If `Ctrl+Shift+O` opens Chrome’s Bookmark Manager, give Relay’s new-chat command a different shortcut.

## Delivery and recovery

Relay clicks Send once per service. **Sent to …** means Relay saw a matching new message on the site. If delivery needs checking, review the destination before retrying. **Opened Google search** means the search tab opened.

Relay keeps the original prompt and attachments when a request needs attention. In single mode, if Relay leaves the destination open, use **Back** to recover the request. An unconfirmed send requires an explicit retry. In multiple mode, the default retry includes only services that stopped before submitting. Use **Open** to review an affected tab and select its service again if you want to retry it.

If a website composer already contains text or attachments, Relay leaves that draft in place. Files lost when the background worker restarts are marked **(add again)**. **Copy prompt** copies only the text.

If a site's controls are unavailable, check your sign-in and account access, then try the site directly. For Google AI Mode, you can attach files using Google's own controls.

## Do I need AI API keys?

Relay uses your existing browser sign-ins and sends prompts and files through the selected services’ websites. It requires no API keys, build step, or separate Relay account. Relay holds file contents in memory. See [Privacy and permissions](./PRIVACY.md) for what Relay stores to recover drafts.

## Development

See the [development guide](./docs/DEVELOPMENT.md) for architecture, site adapters, tests, and release checks.

[MIT](./LICENSE) · [GitHub](https://github.com/algorirhy/relay)
