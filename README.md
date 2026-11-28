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

Open a new tab or click Relay in the toolbar. Choose Google for a web search or an AI service for a fresh chat. Enter your text and press **Enter** to open the destination in the current tab. An empty draft opens the selected service directly. The launcher starts in single mode and remembers your last single-service choice.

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
| Open conversation search | `⌘K` | `Ctrl+K` |

The number shortcuts follow the service buttons and work once the page has focus.

Use the delete shortcut on the conversation page. ChatGPT and Grok handle it directly. For Claude, Gemini, DeepSeek, Doubao, and saved Google AI Mode threads, Relay selects **Delete** from the current conversation's menu. If the site asks for confirmation, confirm there.

Use conversation search on the service page. ChatGPT, Claude, Grok, DeepSeek, and Doubao handle their own shortcuts. Relay opens **Search chats** in Gemini and **Search threads** in Google AI Mode. On Windows and Linux, Chrome also uses `Ctrl+K` for address-bar search, so the webpage needs to receive the keystroke.

Press `Enter` to submit, `Shift+Enter` for a new line, or `/` to focus the input from outside a text field. During IME composition, `Enter` confirms the candidate.

Customize the open Relay, focus Relay, and new chat commands at `chrome://extensions/shortcuts`. If `Ctrl+Shift+O` opens Chrome’s Bookmark Manager, give Relay’s new-chat command a different shortcut.

## Delivery and recovery

Relay clicks Send at most once per service for each request. It preserves existing site drafts, including attachments, and waits for the requested files to appear in the composer before sending.

| Result | Meaning |
| --- | --- |
| **Sent to …** | Relay saw a matching new user message on the site. |
| **Stopped before submitting** | Relay stopped before clicking Send. The result shows the reason. |
| **Check delivery for …** | The message may have been sent. Check the conversation before retrying. |
| **Opened Google search** | Relay opened the search tab. |

- **Single service.** If Relay leaves the destination page open, use the browser’s **Back** button to recover your draft. After checking an unconfirmed send, choose **Retry anyway** if you want to send again.
- **Multiple services.** Pressing Enter again defaults to services that stopped before submitting. Use **Open** next to a service to inspect its tab. Select the service again if you decide to retry an unconfirmed send.

Relay keeps the draft when a request needs attention. If the background worker restarts, reselect or remove files marked **(add again)** before retrying. **Copy prompt** copies only the text.

If a site's controls are unavailable, check your sign-in and account access, then try the site directly. For Google AI Mode, you can attach files using Google's own controls.

## Do I need AI API keys?

Relay uses your existing browser sign-ins and sends prompts and files through the selected services’ websites. It requires no API keys, build step, or separate Relay account. Relay holds file contents in memory. See [Privacy and permissions](./PRIVACY.md) for what Relay stores to recover drafts.

## Development

See the [development guide](./docs/DEVELOPMENT.md) for architecture, site adapters, tests, and release checks.

[MIT](./LICENSE) · [GitHub](https://github.com/algorirhy/relay)
