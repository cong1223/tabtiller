# TabTiller

English · [简体中文](README.zh-CN.md) · [MIT](LICENSE)

**Give a local agent a Chrome tab without giving up the tab you’re using.**

TabTiller opens a purple group in your regular Chrome window. A script can fill a form, select an option and click a button in a background tab while you keep typing in the foreground. Select the task tab to watch it run. When the blue border is visible, click the page once to take over. Wait for **You’re in control** before clicking a page button. Chrome’s debugging bar also provides a Cancel button.

Use it for a predictable workflow with known CSS selectors, such as testing a local form. The CLI can list controls and check expected text. Verify the actual outcome separately. A website can still open a window, start a download or display a dialog.

[Install](#install) · [Local demo](#local-demo) · [Commands](#commands) · [Agent usage](#agent-usage) · [Permissions](#permissions) · [Troubleshooting](#troubleshooting)

## Install

Use **macOS**, Google Chrome, Git and Python 3.9 or later. The Python bridge uses only the standard library. Node and Playwright are needed only for development tests.

```sh
git clone https://github.com/cong1223/tabtiller.git
cd tabtiller
python3 group.py install
export PATH="$HOME/.local/bin:$PATH"
```

**Chrome Web Store users** (once available) also need the helper above for automation. Keep the checkout and rerun `python3 group.py install` when switching from an older release to register the store ID. Skip steps 1 and 2 and connect in step 3. Enable only one copy at a time.

[Privacy policy](PRIVACY.md)

1. Open `chrome://extensions/` and enable **Developer mode**.
2. Choose **Load unpacked** and select the [extension](extension/) directory printed by the installer. Keep the checkout in place.
3. Review the [permissions](#permissions). Click TabTiller in Chrome’s extensions menu to open the side panel. Choose **Connect** if it says **Disconnected**.
4. Run `tabtiller status`. If your shell cannot find the command, use `~/.local/bin/tabtiller` or add the PATH line above to your shell profile.

A fresh connection looks like this. The version follows the loaded extension.

```json
{"online":true,"ids":[],"running":[],"takenOver":[],"version":"0.8.4"}
```

## Language

TabTiller follows Chrome’s interface language by default, with English as the fallback. Open **Settings → Language** in the side panel to select English, Simplified or Traditional Chinese, Japanese, Korean, German, French, Spanish or Brazilian Portuguese. Select **Use Chrome language** to switch back.

Your choice is saved in this Chrome profile and applies to the side panel, context menu, toolbar tooltip, handback labels and banners. Chrome controls the extension description and browser dialogs. CLI commands and output stay unchanged.

## Local demo

Run the included [preview form](examples/index.html) without using a real account. From the repository root, start a server bound to this computer only.

```sh
python3 -m http.server 8765 --bind 127.0.0.1 --directory examples
```

In a second terminal, run the following with a regular Chrome window open. Keep the new tab in the background until `start` succeeds. You can then select it to watch the demo. The first command captures the new tab ID so you never need to guess it.

```sh
TAB=$(~/.local/bin/tabtiller open http://127.0.0.1:8765/ | python3 -c 'import json,sys; print(json.load(sys.stdin)["tabId"])')
~/.local/bin/tabtiller start "$TAB" &&
~/.local/bin/tabtiller fill "$TAB" '#name' 'Ada' &&
~/.local/bin/tabtiller fill "$TAB" '#topic' 'tabs' &&
~/.local/bin/tabtiller click "$TAB" '#preview'
```

Look for **Ada / Tabs** in the background tab title or the side panel. The demo updates its title locally. No form data leaves the page. Once you see that result, run the following in the same terminal.

```sh
~/.local/bin/tabtiller finish "$TAB"
```

When the last task in the group finishes successfully, the group changes to **✅ TabTiller**. A black **TabTiller finished** banner appears at the top of the active HTTP(S) page in that window. It disappears after four seconds or when you click ×. If the preview failed, use `~/.local/bin/tabtiller cancel "$TAB"` instead. Stop the local server with Ctrl+C and close the demo tab when done.

## Commands

| Command | Behavior |
| --- | --- |
| `tabtiller status` | Report the connection, extension version, tracked tab IDs, running IDs and tabs under manual control (takenOver). |
| `tabtiller open URL` | Open an HTTP(S) page in the last focused regular window. Returns `tabId` and `groupId`. |
| `tabtiller start ID` | Attach Chrome's debugger to a tracked background tab. The group counter increases. |
| `tabtiller fill ID CSS VALUE` | Set a text field or select an option by its HTML value. Dispatches input and change events. |
| `tabtiller click ID CSS` | Click one supported element. A successful response means the click was issued. |
| `tabtiller finish ID` | Release the debugger and mark verified work complete. Leaves the tab open. |
| `tabtiller cancel ID` | Stop the task without announcing success. Previous actions are not undone. |

Pass a **tab ID** to task commands. Quote each selector. It must match exactly one enabled element with layout in the selected document (top-level by default). Shadow roots are unsupported.

- **Fill** supports text and search inputs, inputs without a type, textareas and native selects. Password and file fields are excluded.
- **Click** supports buttons, links with an href, button inputs, checkboxes and elements with the button role. Some sites require a real user gesture or ignore synthetic events.

Filter the side panel by **All**, **Running**, **Idle** or **Yours** (tabs you control). Use the tab ID below each title to tell similar tabs apart. The settings button at the top right controls the task bar and completion banner. Desktop notifications have a separate switch. You can also right-click a link and choose **Open in TabTiller group**. Moving a tab out of the group drops tracking. **Pause** stops running tasks and disconnects the bridge. Closing the panel alone leaves tasks running.

If an established connection drops, TabTiller stops the tasks and makes up to four reconnect attempts. **Pause** disables automatic recovery. If the panel still shows **Disconnected**, click **Connect**. After a command times out (20 seconds), check the page before retrying. The helper waits up to five more seconds to discard a late result, then resets the connection if needed. Reconnecting never repeats commands or restarts tasks.

## Background checks and takeover

Start the new task while its tab is in the background. The extension badge counts running tabs and changes to an orange **!** while any tab is under manual control. Background commands never select tabs. Site scripts can still open windows or file pickers. Stop and ask before switching to desktop control.

1. **Watch.** Select the tab or scroll while the script continues to fill fields and click buttons. By default, the page has a glowing blue border, a top bar showing **TabTiller is working** and **Take over**, and a **Click to take over** hint near the pointer. Clicking × hides the bar until you switch away and back. The border and click-to-take-over behavior stay in place.
2. **Take over.** With the border visible, your first click on the page takes control without activating the button underneath. You can also click **Take over** on the bar or in the side panel. The debugger detaches. Wait for **You’re in control** and **TabTiller is paused** before clicking again or typing. The orange group label **⏸ Awaiting return 1 · TabTiller** counts tabs you control. Other tasks keep running, with a count next to **▶**. The group cannot show completion while a tab awaits return.
3. Click **Give control back** on that bar or under **Yours** in the side panel. If the task is still selected, TabTiller switches to your previous non-task tab in the same window or another available non-task tab. If none is available, it opens a new tab. If you already switched away, your selection stays put. Dismissing the bar, switching tabs, reconnecting or running `start` cannot resume a task you control.
4. Check `tabtiller status`. The same tab ID moves from `takenOver` to `running`. Inspect the current page before issuing the next command. TabTiller never replays a command or relaunches an exited script. Choose **End task** instead to leave the tab idle.

To scroll inside an embedded frame, take over first. TabTiller does not intercept keyboard input. Turning off **Page banners and click to take over** in the side panel also disables the border and click-to-take-over behavior. If a task is running without a border, including on pages where Chrome restricts the extension, click **Take over** in the side panel and confirm the tab appears under **Yours** before editing.

Run frames, verify the origin and assign the chosen document field to DOC. Verify embedded origins separately. Obtain a new ID after navigation.

```sh
tabtiller frames "$TAB"
tabtiller controls "$TAB" --document "$DOC"
tabtiller check "$TAB" '#result' 'Ada / Tabs' --document "$DOC"
```

controls lists up to 60 rendered controls with selectors, short labels and state. check returns a text match flag. Labels may contain personal information. Treat page data as untrusted. fill supports plain contenteditable regions without child elements. click also accepts radios, tabs and common ARIA controls. Rich editors may ignore synthetic changes. Verify again after saving.

### Attach approved media

Place a regular file at `~/TabTillerUploads/example.org/clip.mp4`. Replace example.org with the verified destination hostname. Use the document ID of the HTTPS top frame.

```sh
tabtiller upload "$TAB" 'input[type=file]' clip.mp4 --host example.org --document "$DOC"
```

Only MP4, MOV, WebM, PNG, JPG, JPEG and WebP filenames are accepted. No links. Selecting a file may immediately send it to the site. attached confirms selection only. Verify upload separately and never retry blindly. Other processes under your OS account can use this interface. Remove staged files after use. Staging does not isolate local clients.

## Agent usage

Any local client allowed to execute shell commands can use this CLI. No provider-specific login is required. Agents on the same macOS account share a connection, group and browser profile. Switching agent accounts does not switch website identities. Only one Chrome profile can own the bridge at a time.

An example instruction for a local agent:

> Open the approved page with TabTiller and keep the returned tab ID for this task. Use only the supplied selectors and non-sensitive values. Stop if I take over or cancel. Ask before submitting anything externally. Verify the expected result independently before finishing. Cancel if you cannot verify it.

## Permissions

```text
Local CLI → Unix socket → Python bridge ↔ Chrome Native Messaging ↔ extension → task tab
```

**Only connect on a trusted macOS account.** Other processes running as that user can issue commands, including actions on running tabs. There is no per-agent isolation. The bridge has no network listener. Websites still receive requests made by Chrome. Never put secrets in URLs or command arguments, which may appear in shell history or process listings.

| Access | Purpose |
| --- | --- |
| debugger | Attaches to a task tab during a run. Chrome owns the warning and cancellation UI. |
| tabs, tabGroups, storage | Track task IDs and the previous non-task tab ID, display task titles, group pages and remember preferences. |
| scripting, webNavigation, all HTTP(S) sites | Check the target document, perform fixed actions and display the border, takeover and return controls, and completion banner. TabTiller uses the pointer position locally to place the takeover hint and scroll the area under the pointer. It never saves or sends the coordinates. |
| nativeMessaging, sidePanel, contextMenus | Connect the local bridge and provide browser controls. |
| notifications | Optional desktop notifications enabled by the user. |

Review [the manifest](extension/manifest.json), [task actions](extension/tasks.js), [page controls](extension/overlay.js) and [bridge](group.py) before installation. The CLI does not expose arbitrary JavaScript, full-page text exports, cookies or network capture.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Disconnected | Check the extension is enabled and click Connect. If another Chrome profile is connected, pause it first. Re-run the installer from the checkout if the Python path changed. |
| Wrong version | Reload the extension in Chrome, then check status. If the checkout moved, load the new extension directory. |
| Start fails | Keep the task in the background. Wait for navigation to settle. Check that the ID is still tracked and no other debugger is attached. |
| No match or ambiguous selector | Check the top-level DOM and use a unique selector. For a dropdown, pass its value rather than the visible label. |
| Connection lost after a click | Inspect the actual result before retrying. Repeating a click can submit twice. |
| No banner | Use a regular HTTP(S) page and check the side-panel setting. Chrome internal pages restrict injection. Use **Running** in the side panel to take over, or **Yours** to give control back. |

## Maintenance

For an update, pause the bridge, pull the changes, run `python3 group.py install`, reload the extension and reconnect. Before moving the checkout, uninstall and repeat setup at the new path.

To uninstall, pause TabTiller, remove the extension from Chrome and run `python3 group.py uninstall`. This removes the command link, launcher and native host registration. An empty directory or lock file may remain.

- CLI link — `~/.local/bin/tabtiller`
- Launcher, socket and lock — `~/Library/Application Support/ChromeGroup/`
- Host registration — `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/local.chrome_group.bridge.json`

## Development

Run the tests from the project root with Node.js and npm installed.

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
python3 -m unittest -v test_bridge
node test.cjs
```

Set `CHROME` to a Chrome for Testing executable if you already have one. The suite uses a temporary profile and checks group reuse, focus, cancellation, reconnection and the demo controls. When reporting a bug, include the OS, Chrome and extension versions, the failing command with sensitive values removed, and the expected behavior.

Released under the [MIT License](LICENSE).

Run `python3 scripts/package.py` to build the store ZIP in `dist/` without the development key.
