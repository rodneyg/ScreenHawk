# ScreenHawk

ScreenHawk is a Chrome extension for asking questions about an area of the current tab and drafting text for form fields.

## Screenshots

![Live ScreenHawk homepage showing the area selection feature and Chrome installation links](docs/screenshots/01-screenhawk-website.png)

![ScreenHawk toolbar popup with Select area, Draft for field, Choose field, Settings, and History controls](docs/screenshots/02-toolbar-popup.png)

![ScreenHawk area selection overlay active on a public HTTPS page with drag instructions](docs/screenshots/03-select-area-overlay.png)

## Install from the Chrome Web Store

[Add ScreenHawk to Chrome](https://chromewebstore.google.com/detail/screenhawk/leppimoaddibhnikopkcooeaehcifbin). For a local development build, follow the unpacked installation steps below.

## Install unpacked in Chrome

Use desktop Chrome 106 or later and Node.js 24 with npm. Keyboard-only area selection requires Chrome 132 or later. From the repository root, run:

```sh
npm ci
npm run build
```

The build creates `dist/` with `manifest.json` at its root. Keep the entire folder together, including the scripts, popup and Settings pages, history viewer, styles, and icons.

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the built `dist` folder.
3. In Chrome's **Extensions** menu, open **ScreenHawk**. Pin it if you want it on the toolbar.

### Verify the install

- On `chrome://extensions`, confirm **ScreenHawk** is enabled and check its card for errors.
- Open the ScreenHawk popup and click **Settings**. Paste your own OpenAI API key and click **Save settings**. Reopen Settings to confirm the key was saved. The key needs API access, available quota, and permission to call your model. The default is `gpt-6-luna`. For area questions, use a model that accepts image inputs through Chat Completions. Drafting uses the same model with text input.
- Until that key is saved, the popup says to add one in **Settings** before the first answer or draft. Settings says a ChatGPT subscription does not include an API key and links to the OpenAI API keys page. After saving, go back to the page and submit the open question or draft, or start **Select area** or **Draft for field** again.
- On a regular HTTPS page with non-sensitive content, open the popup and click **Select area**. Drag over part of the page and press **Escape** to check that the overlay closes. To verify a live answer using your API quota, select again, enter a question, and click **Ask**. Confirm the answer appears on that page.

### Troubleshooting

- **Chrome can't load the manifest or a file:** Run `npm run build` again and choose the folder with the built `manifest.json` directly inside it.
- **Chrome still shows the old build:** After rebuilding, click **Reload** on the ScreenHawk card at `chrome://extensions`, then refresh your test tab.
- **Select area does nothing:** Switch to a regular web page. Chrome blocks extensions on `chrome://` pages and the Chrome Web Store. If a shortcut cannot start, ScreenHawk marks its toolbar icon with `!`; an unpinned icon may hide the mark. Check `chrome://extensions/shortcuts` if the shortcut still does nothing.
- **Ask shows an API error:** Open **Settings**, check the saved key and model, and review the API account's access and quota. A rate or quota limit includes a Settings link so the key can be replaced. Billing stays in the OpenAI account.
- **Draft for field on the Chrome Web Store or a chrome:// page:** ScreenHawk asks you to open a regular website. Click a text area there, then choose **Draft for field** again. For a single-line text field, choose **Choose field**.

## Build a ZIP for manual installation

Run `npm run package:zip` after `npm ci` with the `zip` command on your PATH. Extract `build/screenhawk-unpacked.zip` and select the extracted folder containing `manifest.json` when you choose **Load unpacked**.

## Use it

Choose **Select area** in the toolbar popup, or press **Cmd+Shift+S** on Mac or **Ctrl+Shift+S** elsewhere. Drag over the part of the visible page you want to share. You can also use the arrow keys to move the cursor. Press **Enter** or **Space** at each corner and hold **Shift** for finer movement. Enter your question and choose **Ask**. The answer appears on the same page.

To draft text for a form, click an editable text area and choose **Draft for field** in the toolbar popup. Click **Help me write** at the top right of the text area. Review or clear the field label, enter what you want to say, and choose **Generate draft**. Review the draft, then choose **Use draft** for an empty field or **Replace field text** for a field with text.

Press **Escape** to close the overlay or cancel selection. Chrome restricts extensions on certain pages, including `chrome://` pages and the Chrome Web Store. If the shortcut is unavailable, check its assignment at `chrome://extensions/shortcuts`.

To select a field directly, choose **Choose field** or press **Ctrl+Shift+Z** (**Command+Shift+Z** on Mac). Choose a highlighted editable text area or plain text input, then use **Help me write** to create and review a draft. Press **Escape** to cancel field selection.

## Permissions

The extension manifest requests `activeTab`, `scripting`, and `storage`, and host access to `https://api.openai.com/*`.

| Permission | What the code uses it for |
| --- | --- |
| `activeTab` | Temporarily access the active tab when you start a capture or draft. The service worker reads that tab's URL and calls `chrome.tabs.captureVisibleTab` for area questions. |
| `scripting` | Inject the packaged capture or draft overlay in the current tab on demand. |
| `storage` | Save the OpenAI API key, model setting, and interaction history with `chrome.storage.local`. The key is limited to trusted extension contexts. |
| `https://api.openai.com/*` | Send the cropped screenshot and question, or the reviewed field label and draft instructions, to OpenAI Chat Completions when you submit. The key is sent only in the authorization header for that request. |

ScreenHawk does not request standing access to other sites. It uses packaged JavaScript and has no remote code.

## Usage measurement

Read the aggregate ScreenHawk user count in the Chrome Web Store Developer Dashboard. The Store does not provide an exact weekly active count publicly. See [usage measurement](docs/usage-measurement.md) for the metric definition and read steps. ScreenHawk does not send extension usage or browsing data to a developer server.

## Privacy

Your key and model setting are saved in `chrome.storage.local` on this device. ScreenHawk captures the visible tab locally when you start a selection. When you choose **Ask**, it sends just the selected image and question directly to the OpenAI API using your key. When you choose **Generate draft**, the only page or user text ScreenHawk sends is the reviewed field label and the instructions you type. It checks the selected field's value on your device before inserting the draft so it can preserve any changes made while you were drafting. You submit the form yourself. OpenAI handles each request under your API account. The Chrome extension has no developer server or telemetry. The ScreenHawk website does not use analytics or tracking scripts. Chrome Web Store links may include source and campaign tags so the Store can attribute installs. The [website privacy policy](site/privacy.html) explains those tags.

The toolbar popup's **History** lists up to 50 captures from `chrome.storage.local` on this device. Each entry stores the question, answer, timestamp, a compressed JPEG thumbnail, and a larger compressed selection image when it fits, along with the source page title and URL when available. Open a question to review or delete the entry. Choose **Open details** to view the saved selection. **Revisit original page** opens the source when it is an `http` or `https` address. **Clear history** deletes every entry. A new capture that would exceed Chrome's local storage quota drops the oldest entries until it fits. If that capture still does not fit, earlier entries stay as they are, the answer still appears, and ScreenHawk shows: "ScreenHawk could not save this answer to history. Earlier entries are unchanged." History excludes form drafts and captures made in incognito windows.

## Test

```sh
npm ci
npx playwright install chromium
npm test
```

The browser test loads the built extension in headless Chromium. The full suite also checks the changelog, extension error recovery, and that the marketing pages make no analytics requests. The default run sends requests to a local mock and needs no secrets. For the live test, set `OPENAI_API_KEY` in your environment and run `npm run e2e:real`. Set `SCREENHAWK_EVIDENCE` to write evidence to a different folder. Evidence includes screenshots and a video. The live test makes one API request using your API quota.

## Changelog updates

`changelog/*.md` is the source of truth for the public `/changelog` page. Entries use date, title, status, and prs frontmatter, plus New, Improved, and Fixed bullet groups. Run `npm run changelog:build` after you set an entry to `status: published`. Run `npm run changelog:add` with the GitHub CLI to draft notes for unlisted pull requests merged to main on or after the latest published entry’s UTC date. The Draft changelog workflow pushes a `changelog/pr-<number>` branch and opens a draft pull request when permitted. If GitHub Actions refuses creation, the job succeeds with a compare link in its summary; open the draft from that link and review the entry before publishing. Reruns reuse an existing branch and push updates without force.


## Status

<!-- STATUS:START -->
Pull requests follow the PR standard (rules/PR_STANDARD_RULE.md in agent-queue).
<!-- STATUS:END -->

## What's new

<!-- WHATS-NEW:START -->
- 2026-12-25 fix(site): link the demo from every page and add demo share metadata
- 2026-12-25 feat(onboarding): open a sample invoice demo on install and add question chips and Copy answer
- 2026-12-25 chore(release): bump extension version to 1.0.3
- 2026-12-17 test(site): assert enabled Chrome Web Store install link
- 2026-12-08 fix(popup): keep the Settings touch target centered and test its width
- 2026-12-08 docs(usage): document aggregate Store user counts
- 2026-12-08 docs(usage): document aggregate Chrome Web Store usage measurement
- 2026-12-06 test(e2e): verify original tab after closing second tab
- 2026-12-06 ci(pr-standard): sync pr_standard.py to canonical v1.1.0 and close the todo feeder item
- 2026-12-05 fix(content): render model responses as text
- 2026-12-04 feat(first-run): open Settings on install, guard capture on missing key, add Get a key link
- 2026-12-04 ci(pr-standard): adopt the shared PR standard and README blocks
<!-- WHATS-NEW:END -->
