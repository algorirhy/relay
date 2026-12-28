# Changelog

## Unreleased

- Give Claude Duet its own icon in the launcher and options instead of sharing Claude's.
- Reload Relay automatically after its files are updated to a new version. A new tab showed the updated services while the old background worker kept running, so sending to a new one stopped with "Select valid destinations before sending". Relay now reloads and reopens before you type, and waits if another Relay tab holds a draft or a delivery is running.

## 2.2.0 — 2026-12-27

### Services

- Add [Claude Duet](https://claude.ai/duet) as a separate destination after Muse (`Option+9` / `Alt+9`), so it can be sent alongside regular Claude. Relay sends to `claude.ai/duet`, confirms delivery only from a new user message, keeps the delete shortcut disabled there, and lets `⌘⇧O` / `Ctrl+Shift+O` open a regular Claude chat. Claude Duet starts visible at the end of the launcher, and an existing multiple-service selection does not include it until you choose it.

## 2.1.0 — 2026-12-27

### Services

- Add [Muse](https://muse.ai). Relay sends to your main Muse chat, and the new-chat shortcut starts a side chat. Muse is last in the launcher and starts visible, and an existing multiple-service selection does not include it until you choose it.

### Delivery and recovery

- Keep single-service sends in the current tab and open fresh tabs for multi-service sends.
- Protect existing site drafts, including attachments. Verify the destination document and requested files before clicking Send at most once per service. A matching new user message confirms delivery.
- Track each service independently and preserve the draft when a result needs attention. Unconfirmed sends stay available for review. Multi-service retries default to destinations that stopped before submission.
- Restore attachments from the running worker when returning to Relay after a failed single-service send.
- Fix a submission-check crash while waiting for Google AI Mode or text-only chat Send controls to become enabled.
- Wait for upload progress and stable Send controls, and allow up to two minutes for attachment submission confirmation.
- Verify filled prompts by their words and line boundaries instead of their exact spacing. Editors add different spacing between paragraphs, so Gemini, Grok, Doubao and other rich editors could reject any multiline prompt ("did not accept the prompt") although the text was already in place.
- Fix sends with files stopping before submission on Grok, ChatGPT, DeepSeek and Doubao ("did not show all requested files ready") although the files were attached. Relay now recognizes previews that change during the upload, files shown only by name, and previews outside the Send row.
- Stop leaving the sent prompt in ChatGPT's new-chat composer. ChatGPT handled Relay's click twice and kept the second copy as a draft, which reappeared after deleting the conversation and could block the next send.
- Fix Claude sometimes stopping before Send ("The message input changed before sending") when Relay filled the temporary input that Claude shows while its page loads. Relay now waits for the real editor.
- Accept a Claude send in a background tab once the new chat turns into a conversation and its composer stays empty. Claude shows no messages in a tab that has never been visible, which made Relay ask to check a delivery that succeeded.
- Show why a delivery could not be confirmed next to the service name.
- Add a **Delivery log** to the options page. It keeps the last 50 deliveries on this device with timings, page state and errors, without prompts, file names or conversation links, and can be copied or cleared.
- Keep sending when a site dialog covers the page after an upload, such as ChatGPT's notice that its file storage is full.
- Confirm sent messages in the current Google AI Mode, Doubao and DeepSeek page layouts, instead of waiting and then asking to check a delivery that succeeded.
- Stop waiting for every last resource on a destination page. After 8 seconds, Relay continues once its script on the page answers, so one stalled request no longer ends in "Timed out while waiting for the page to load".
- Confirm a multiline message when the site adds its own label around it, such as "You said".
- Fix Gemini stopping after attaching files ("did not retain the selected files") when its uploader clears the file input after reading it. Relay now checks the file assignment before the site handles it and relies on the composer preview to confirm the upload.
- Handle Doubao uploads and submission in one request. Give Doubao attachments the same upload and confirmation time as the other services.
- Recover a missing launcher acknowledgement using the existing job. Clear the draft when all destinations succeed.
- Ignore Enter in the launcher while a navigation away is loading. A second Enter after typing a URL in the address bar no longer opens the selected service.
- Keep a pending delivery locked while Relay cannot read its status, instead of offering a retry that the worker would reject.
- Keep the launcher editable after a search or homepage launch, so cancelling that navigation no longer leaves the composer locked.
- Document the launcher, recovery, and provider state transitions in the [development guide](docs/DEVELOPMENT.md).

### Launcher

- Remember Multiple services and the selected services for the next new tab. Switching modes after a partial result no longer saves the narrowed retry selection.
- Add **Select all** / **Clear all** in multiple mode.
- Open multi-service destinations in launcher order inside a `Relay Group` tab group named with the send time. Retries after a result that needs attention join the same group.
- Switch to the first tab of a multi-service send, and close the launcher once every service confirms delivery. A launcher with results that need attention stays open in the background, and its notification brings it back. Starting a new send clears any earlier failure notification from that launcher, so a repeated failure alerts again. Closing the launcher during a multi-service send no longer cancels the remaining services, including Gemini. **Open** shows a service's tab even after it moves to a sign-in page or while it is still loading.
- Add an options page (also reachable from the launcher's top-right gear button) to reorder and hide services. `Alt / Option + number` follows the visible order, and a shorter row stays centered above the composer. It opens in its own tab, so the launcher keeps an unsent draft, and **Back to Relay** returns to that launcher.
- Add **Check services** to the options page. It fills a test text on each visible chat service's real page and clears it without sending, so a site change shows up before it stops a delivery.
- Add **Ask with Relay** to the selected-text menu. It opens a launcher with the text filled in and does not send until you press Enter.

### Shortcuts

- Use `⌘K` or `Ctrl+K` to open conversation search in Google AI Mode. Relay supports Gemini and AI Mode, and the other chat services handle their own shortcuts.
- Delete the current conversation with `⌘⇧Backspace` on Mac or `Ctrl+Shift+Backspace` on Windows and Linux. ChatGPT and Grok use their native shortcut. Relay opens the current conversation's delete action on Claude, Gemini, DeepSeek, Doubao, Muse side chats, and saved Google AI Mode threads. Confirm in the site dialog when one appears.
- Focus the input when Chrome returns focus to the page after Esc, or when Alt / Option + 1–8 selects a service.
- Add configurable shortcuts to open Relay or focus a fresh Relay tab. Show the assigned focus shortcut in the launcher.
- Handle the new-chat shortcut only through Chrome's extension command, so rebinding or clearing it in `chrome://extensions/shortcuts` takes effect. The options page lists the assigned shortcuts, marks unassigned ones as **Not set**, and opens Chrome's shortcut editor, or explains how to open it if Chrome refuses.

## 2.0.0 — 2026-11-14

- Relay replaces the legacy popup with a Chrome new-tab launcher for Google and six AI chat services. Choose one service or send to several at once.
- Attach files with the picker, drag and drop, or paste an image. Google opens ordinary search when there are no files and uses AI Mode for questions with files.
- Review delivery results per service. Confirm sends using page signals and avoid repeating requests with files. Failed or interrupted jobs preserve the prompt and file names so you can reopen the draft and reselect the files.
- Add a system theme and keyboard shortcuts for destination selection. Update the setup, privacy, and development guides and add a screenshot of the default launcher.

## 1.x

- Added shared chat shortcuts, multi-service sending, and support for images and files in the toolbar popup.
- Improved delivery confirmation, failure notifications, and compatibility with Gemini, DeepSeek, and Doubao.
