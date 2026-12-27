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

Relay is an open-source Chrome extension that lets you search Google or send the same prompt and attachments to multiple AI chatbots from a new tab. It supports ChatGPT, Claude, Gemini, Grok, DeepSeek, Doubao, Muse, and Claude Duet.

![Relay Chrome new tab with Google Search selected, AI service shortcuts, and an Attach button](./docs/relay-new-tab.png)

## Install

1. [Download the latest master version](https://github.com/algorirhy/relay/archive/refs/heads/master.zip) and unzip it.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
4. Open a new Chrome tab. You can also pin Relay to the toolbar.

After updating to a new version, open a new tab and Relay reloads itself. If you changed the files without a version change, click **Reload** on the extension. Then refresh any open provider pages. If another extension replaces the new tab, disable it to use Relay.

## Search Google or start one AI chat

Open a new tab or click Relay in the toolbar. Choose Google for a web search or an AI service for a fresh chat, then press **Enter** to open it in the current tab. An empty draft opens the selected service directly. Muse and Claude Duet keep a continuous main chat, so prompts to them continue that chat. Relay remembers your last single-service choice.

## Send the same prompt to multiple AI chatbots

Turn on **Multiple services**, choose your destinations (all nine start selected), and press **Enter**. **Select all** or **Clear all** changes every destination at once. Relay remembers the mode and the services you chose for the next new tab. Each service opens in a new tab, in launcher order, inside a **Relay Group** tab group named with the send time (for example, `Relay Group 14:32`), and Relay switches you to the first one. When every service confirms delivery, the launcher tab closes. If any result needs attention, the launcher stays open in the background with the results; click the notification to return to it. A retry from there joins the same group while it is open. Closing the launcher early does not stop the send; to stop one service, close its tab.

## Ask about selected text

Select text on any page, right-click, and choose **Ask with Relay**. Relay opens a new launcher next to the page with the text in the composer. Nothing is sent until you press **Enter**, so you can add a question and check the destinations first.

## Choose and order services

Click the gear button in the top-right corner of Relay, open options from `chrome://extensions` (**Details** → **Extension options**), or right-click the toolbar icon. Drag services or use the arrow buttons to reorder them, and clear **Show** to hide a service you don't use. `Alt / Option + number` follows the visible order, and **Restore defaults** brings back all nine in their original order. Changes apply to open launchers immediately.

## Check that services still work

Chat sites change their pages, which can stop Relay from filling or sending a prompt. In Relay's options, click **Check services** to test every chat service shown in the launcher. Relay opens a new chat on each one, types a short test text, makes sure Send is available, and clears the text without sending it. The check does not upload files.

If a delivery result looks wrong, **Delivery log** on the same page shows recent results and copies the details for a bug report. It does not contain your prompts.

**Ready** means a text prompt should go through, and the tab closes. Otherwise the tab stays open so you can see why, for example a sign-in page or a security check. File uploads are not tested.

## Attachments

Click **Attach**, drop files onto the composer, or paste an image. Relay allows up to **5 files**, **10 MB per file** and **20 MB total**. Supported formats depend on the provider, and the chat services accept file-only drafts when their site supports it.

With files attached, Google uses Google AI Mode and requires a question. Without files, it uses ordinary web search. Sign in to the selected services before sending.

## Shortcuts

**Open a new tab, then press `Esc` to type in Relay.** Press `Esc` again if Chrome keeps focus in the address bar.

| Action | Mac | Windows / Linux |
| --- | --- | --- |
| Open a new Relay tab with the input focused | `⌘⇧Y` | `Ctrl+Shift+Y` |
| Focus the input in a fresh Relay tab | `⌘⇧L` | `Ctrl+Shift+L` |
| Select or toggle a service (by visible position) and focus the input | `Option+1–9` | `Alt+1–9` |
| Submit, add a new line, or focus the input | `Enter`, `Shift+Enter`, `/` | `Enter`, `Shift+Enter`, `/` |
| Start a new chat on the current supported AI site | `⌘⇧O` | `Ctrl+Shift+O` |
| Delete the current conversation | `⌘⇧Backspace` | `Ctrl+Shift+Backspace` |
| Open conversation search | `⌘K` | `Ctrl+K` |

- **Delete.** ChatGPT and Grok handle it natively. On Claude, Gemini, DeepSeek, Doubao, Muse side chats, and saved Google AI Mode threads, Relay selects **Delete** from the current conversation's menu. Confirm on the site if it asks. The delete shortcut is disabled on Claude Duet.
- **Search.** Relay opens chat search in Gemini and Google AI Mode; the other services handle the shortcut themselves. On Windows and Linux, Chrome also uses `Ctrl+K` for address-bar search, so the page must have focus.

Relay's options list the shortcuts Chrome assigned and mark any that are **Not set**, which happens when Chrome or another extension already uses the keys. Click **Change shortcuts** there, or open `chrome://extensions/shortcuts`, to set them, for example if `Ctrl+Shift+O` opens Chrome's Bookmark Manager.

## Delivery and recovery

Relay clicks Send at most once per service, keeps existing site drafts and attachments, and waits for the requested files before sending.

| Result | Meaning |
| --- | --- |
| **Sent to …** | Relay saw a matching new user message on the site. |
| **Stopped before submitting** | Relay stopped before clicking Send. The result shows the reason. |
| **Check delivery for …** | The message may have been sent. Check the conversation before retrying. |

- **Single service.** If the destination page stays open, use the browser's **Back** button to recover your draft. After checking an unconfirmed send, choose **Retry anyway** to send again.
- **Multiple services.** Pressing Enter again retries only services that stopped before submitting. Use **Open** to inspect a service's tab, even if it moved to a sign-in page or is still loading, and select it again to retry an unconfirmed send.

If the background worker restarts, reselect or remove files marked **(add again)** before retrying.

## Do I need AI API keys?

No. Relay sends prompts and files through the selected services' websites using your existing browser sign-ins. It needs no API keys, build step, or Relay account. See [Privacy and permissions](./PRIVACY.md) for what Relay stores to recover drafts.

## Development

See the [development guide](./docs/DEVELOPMENT.md) for architecture, site adapters, tests, and release checks.

[MIT](./LICENSE) · [GitHub](https://github.com/algorirhy/relay)
