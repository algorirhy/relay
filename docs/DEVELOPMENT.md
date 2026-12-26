# Development guide

Relay is a Chrome Manifest V3 extension written in plain JavaScript, HTML, and CSS. Load the repository unpacked; no build or runtime dependencies are required.

| File | Responsibility |
| --- | --- |
| `manifest.json` | New-tab override, toolbar action, permissions, keyboard commands, and script registration. |
| `newtab.html`, `newtab.js`, `styles.css`, `theme.css` | Composer, file picker, service selection, shortcuts, results, and draft recovery. |
| `layout.js` | Service order and visibility shared by the launcher and options page. |
| `options.html`, `options.js`, `options.css` | Reorder and hide launcher services, check them against the real sites, and show the command shortcuts Chrome assigned. |
| `sites.js` | Service order, supported hosts, new-chat URLs, and selectors for chat controls and delete menus. Google uses a separate AI Mode route for requests with files. |
| `attachments.js` | Shared limits, metadata, payload validation, decoding, and file input matching. |
| `drafts.js` | Reads and compares editor text in both extension worlds, protects existing website drafts, tracks text inserted by the current job, and matches submitted messages. |
| `background.js` | Validates launcher requests, coordinates tabs, tab groups and delivery, keeps session drafts, handles **Ask with Relay** and service checks, and reports failures. |
| `content.js` | Site shortcuts, editor and file input handling, and submission checks. |
| `page-main.js` | Page-context bridge for Gemini and Doubao uploads and Doubao submission. |
| `tests/` | Node regressions for manifest/catalog, composer, worker, and page adapters. |

## State inventory

The launcher, worker, and provider adapters own their respective transitions. Draft mode, file availability and composition are independent of the launcher phase. Keep state local to the code that can validate its next transition.

| Flow | Owner and transitions | Guard or remaining dependency |
| --- | --- | --- |
| Launcher | `newtab.js`: restoring → editing → submitting → waiting → editing. Empty single drafts and single Google searches navigate the tab directly and stay in editing, because the user can cancel that navigation. | Match status by request ID. After a missing launch acknowledgement, wait on the record for that request ID. Bound each status request and retry failed reads until the worker answers, with no replay. Unlock only when the worker reports the job's result or answers without the job. |
| Destinations | `newtab.js`: single selection ↔ multiple selection. Both selections survive mode changes. **Select all** / **Clear all** replaces the multiple selection. | Store the user's single choice, mode and multiple selection when the user changes them. A selection restored or narrowed by a job is not stored. In multiple mode, a nonempty selection and draft are required. |
| Service layout | `options.js` saves `launcher:layout` (order and hidden IDs) on each change; `layout.js` resolves it against the catalog. Open launchers rerender on the `storage` event. | Unknown IDs are dropped, missing ones are appended visible, and one service always stays visible. Destinations, `Alt+number` and the grid follow the visible order. Hidden services keep their multiple-mode choice but are never sent. |
| Tab groups | `background.js`: each multiple job creates a `Relay Group HH:MM` group on its first tab and records `groupId` in the job. The first tab opens active if the launcher is still the active tab. When every destination confirms, the worker closes the launcher. | Tabs open one at a time in destination order so the group is created once and stays ordered. The launcher owns the job, so it closes only after the job finishes with every destination confirmed, and stays if the user is looking at it or has navigated it elsewhere. Otherwise it keeps the results and retry draft, and the notification (`relay-launcher:<tabId>`) brings it back; starting a new job on that launcher (in either mode) or closing the launcher clears it. If the user closes the launcher first, a multiple job keeps running without a recovery record and still notifies failures; closing a single launcher cancels its send, since it is the destination. A retry after a result that was not fully confirmed reuses the group if it still exists. Grouping errors leave the tab ungrouped and do not affect delivery. |
| Ask with Relay | `background.js` stores the selection under a random `prefill:` key and opens `newtab.html?prefill=<key>` beside the page. `newtab.js` reads and removes it after draft restore. | The text never enters the URL. It fills only an empty composer with no recovered job and is never sent automatically. |
| Launcher focus | `newtab.js` focuses the prompt when Chrome returns focus to the page or a service is selected. The focus command can replace the empty new-tab page in the same tab. | Preserve a focused control on page entry and keep existing drafts in place. Once `beforeunload` reports a pending navigation, including one typed in the address bar, ignore Enter and page-entry focus until the user edits or clicks. |
| Keyboard and dragging | `newtab.js`: IME composition starts and ends independently. File drag feedback is active until leaving the composer or dropping files. | Suppress submit and service shortcuts during composition. Accept file changes while editing. |
| Files | `newtab.js`: selected → validated → reading → encoded payload. Restore files from the running worker's memory after launcher navigation. | A restarted worker has only metadata, so missing files block submission until reselected or removed. The composer stays locked during file reads. |
| Results and copy | Each destination is queued, dispatched, confirmed, stopped before submission, or unconfirmed. | All-success consumes the draft. Partial results default to retrying only stopped destinations, and **Open** switches to a job's destination tab even after a sign-in redirect or while it loads. An unconfirmed single send requires an explicit retry. |
| Recovery record | `background.js`: absent → pending → complete. A pending record with no owning worker job reads as interrupted. | Save the request before acknowledgement and each target state as it changes. Recover confirmed results individually. A dispatched target without a result becomes unconfirmed. See [Privacy](../PRIVACY.md). |
| Destination routing | Single delivery uses its launcher tab. Multiple delivery opens fresh tabs in a group (the first active if the launcher is active). Delivery starts when the tab finishes loading, or after 8 seconds if the content script answers while it is still loading. | Verify the fresh URL and content-script document token. Return automatically to the launcher only after a pre-submit failure with no destination draft or navigation to preserve. |
| Google web search | `newtab.js` navigates the current tab in single mode. `background.js` opens a new tab in the group in multiple mode. | Success measures tab creation, so the result is reported as opened search. |
| Generic chat | Reacquire an empty composer after uploads, verify the requested attachments, fill, wait for a scoped Send button, and click it once. With `sendsThroughForm` (ChatGPT), submit the button's form instead, because a scripted click there sends twice and leaves the prompt as a new-chat draft. | Compare editor text with `RelayDrafts.sameText`, which ignores spacing because editors and `innerText` separate paragraphs differently. Lines that run together still stop the send. A new user message containing every prompt line in order provides confirmation. A cleared editor, a URL change, or a timeout alone leaves the outcome unconfirmed. |
| Service check | `options.js` sends `check-service` for each visible chat service. `background.js` opens a fresh background tab and sends `check-prompt`, which follows the text delivery path up to the click, then clears the test text. Doubao uses `page-check` on the page bridge. | Only the options page can start a check. It never clicks Send or uploads a file, so uploads and message confirmation stay unchecked. A tab closes after it passes and stays open otherwise. |
| Attachment checks | `RelayDrafts.attachmentsMatch` requires every requested file to be shown by name, or one preview per file when all are images, and never more previews than files. A document's thumbnail must not stand in for a missing image. `attachmentsReady` also waits for upload markers, including a site's `uploadingSelectors`. | Sites change a preview during the upload: Grok swaps in its own image URL, ChatGPT renames images to `.webp`, and Doubao adds an SVG placeholder. `tests/drafts.test.js` models the markup seen on each signed-in site. |
| Google AI Mode | Upload or paste once, then use the shared composer and confirmation checks. A conversation turn (`aim-mars-turn-root`) that contains the prompt confirms the send. | Availability and preview detection depend on account access and the site UI. |
| Page bridge | Pair isolated-world and main-world request and result by origin, action and request ID. | Check the URL and dispatch deadline before sending. A lost bridge response is unconfirmed. |
| Gemini upload | `page-main.js`: find input → open upload menu if needed → use a compatible input or the shared multi-file input. | Check the file assignment before dispatching `change`: Gemini reads the files and then clears its input. Gemini validates the files in its own uploader, and the generic adapter confirms the preview and handles submission. |
| Doubao delivery | Use the main-world uploader and editor. Wait for attachment previews and a stable Send button, then click once. | Use the same draft ownership and matching-message checks, the same text comparison and the same attachment timeouts as the generic adapter. |
| Provider navigation | `background.js` forwards Chrome's `new-chat` command to `content.js`. Relay adapts conversation search for Gemini and Google AI Mode. | New chat runs only from the extension command so rebinding in `chrome://extensions/shortcuts` takes effect. Chrome leaves a suggested key unassigned when it conflicts, so the options page shows each command's key or **Not set**. Allow native search shortcuts to reach the site. For AI Mode, open the sidebar if needed and verify the URL before clicking **Search threads**. |
| Chat deletion | `content.js` handles the shortcut on a conversation page. Provider settings in `sites.js` identify the current menu and delete item. | ChatGPT and Grok handle their shortcuts natively. Relay matches the current URL or saved thread ID and stops if the page changes or another input interrupts the flow. The site handles any confirmation dialog. |

Chrome can expose a genuine overridden new tab as `chrome://newtab/` in `tabs.get`. The worker accepts that alias for the source tab and authenticates the sender against the extension document URL. The service catalog and attachment validators are stateless.

Page adapters check for existing text and attachment previews before writing. Cleanup can clear only text owned by the attempt in the same editor on the same URL. After an unconfirmed click, leave the draft available for review. During a bounded submission request, a periodic [extension API call](https://developer.chrome.com/docs/extensions/develop/migrate/to-service-workers#keep-sw-alive) keeps the worker active while the launcher is away.

## Adapter maintenance

- Update exact hosts, new-chat URLs and ordered selectors in `sites.js` alongside manifest matches. A multi-service Gemini launch uses the existing account path when available.
- Reacquire the composer after uploads and verify the original URL before modifying the draft. A removed editor or disabled Send button can be a rerender. Provider DOM signals are evidence of submission, with no server acknowledgement.
- Keep Gemini upload and Doubao delivery in the page's world for framework handlers. Test Doubao's rich-text and legacy editors and verify attachment previews on both.
- Gemini also serves some sessions a Lexical composer (`[data-test-id="prompt-input"]`, seen in December 2026). Relay does not support it yet and stops with "Could not find the Gemini message input". Inserting multiline text there with `execCommand` drops the line breaks, so it needs its own fill and clear steps.
- Claude serves a static textarea (`#static-composer-input`, seen in December 2026) for typing while the page loads. It has no Send button, and Claude hides it and moves its text to the real editor once that is ready. Keep it out of `inputSelectors`, or the editor check before Send stops the delivery.
- A site dialog can set `pointer-events: none` on the whole page, as ChatGPT does when its file storage is full. `isEnabled` ignores that and still rejects a control that blocks the pointer itself.
- Keep attachment limits consistent with existing drafts. Each displayed MB is 1,048,576 bytes.

## Validation and release

Run the following checks from the repository root, then reload the unpacked extension and refresh affected provider tabs.

```sh
node --test tests/*.test.js
for file in *.js tests/*.js; do node --check "$file" || exit 1; done
git diff --check
```

Then click **Check services** in Relay's options, in a profile signed in to the services. The Node tests use simulated pages, so this is the check that notices a site change.

Use a separate Chrome profile for the other browser checks. Block external traffic or resolve test hosts to a local HTTPS fixture because a new tab's first request can go out before interception.

- **Delivery.** In signed-in sessions, send an image and a PDF to each service, because **Check services** does not upload files. Check two consecutive sends, a slow attachment, an existing website draft with files, and an upload that never appears. Verify that an unconfirmed send clicks once and keeps the original draft recoverable. Check that a partial multi-service result excludes confirmed destinations from the default retry.
- **Delete shortcut.** Use a fixture with more than one conversation. Verify that the shortcut selects the delete action for the current one and stops if the URL changes while the menu is opening. Use fixtures to exercise deletion and confirmation.
- **Launcher.** Check overridden new tabs, ordinary Google search, Google AI Mode, file-only chat, and clipboard and IME shortcuts.
- **Groups, options and Ask with Relay.** Check that a multi-service send opens one expanded group in launcher order, switches to its first tab, closes the launcher after a full success and keeps it after a partial one, that hiding and reordering in the options page updates an open launcher, and that long or multiline selections arrive in the composer as expected.

For a release, move the unreleased notes under a dated version heading and match that version in `manifest.json`. Check the READMEs, privacy disclosure, asset references and final diff before tagging the verified commit.
