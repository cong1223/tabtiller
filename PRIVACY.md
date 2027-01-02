# TabTiller privacy policy

Effective December 31, 2026. This covers the Chrome extension and its optional macOS Python helper.

## What the software handles

TabTiller uses task URLs, tab titles, window and group IDs, loading and activation events, frame origins and document IDs to group pages, target the intended document and stop when you take over. It checks the active tab to display takeover and handback controls on the selected task page, or a completion banner on the current page in the same window. You can disable both in the side panel. The tab group and toolbar still indicate tasks awaiting your return.

On a running tab with the blue border visible, TabTiller uses the pointer position locally to place a temporary takeover hint and scroll the area under the pointer. It does not save or transmit the coordinates. The first click on the page requests control without activating the underlying control. TabTiller does not intercept keyboard input.

Local commands can request control labels, selectors and states, compare page text with an expected string, enter form values such as names, click controls and select staged images or videos. This can involve personal information, website content, browsing activity and task actions. The debugger attaches to running task tabs for cancellation and file selection. TabTiller does not record general keystrokes or capture network traffic.

## Where data goes

Chrome Native Messaging connects to a helper that exchanges commands and results over a local Unix socket. Other programs running under your macOS account can use that bridge. Only run tools you trust. A script or AI client can retain results or send them to its provider under its own policies. TabTiller has no developer-operated data server, telemetry or advertising.

Sites receive normal page requests and can read entered values or upload selected files immediately, including while signed in. Use HTTPS for real sites. Keep HTTP testing local. Never pass credentials, sensitive personal data or secrets in commands or URLs.

TabTiller uses and transfers data only for the requested browser features, consistent with the Chrome Web Store Limited Use requirements. We do not sell data, use it for advertising, credit decisions or lending, or share it for unrelated purposes.

## Retention and control

Chrome session storage holds task, window and group identifiers and running or manual control status until cleared or the browser session ends. While a window has active or manually held tasks, the extension remembers the most recently selected non-task tab ID in memory. Only an explicit click on Give control back in the task bar or side panel can trigger a return. The extension checks tab IDs, groups and access times in that window for a suitable destination and opens a new tab if needed. Local extension storage retains language, pause, banner and notification settings until changed or removed. The helper does not maintain a task log. Shell history, browser history, third-party clients and destination sites may retain their own records.

Selecting or scrolling a running tab leaves the debugger attached. Scripts can continue to fill fields and click buttons while you watch. Taking over detaches the debugger and blocks new commands on that tab until you give control back or end the task. If banners are disabled or Chrome restricts the extension, use **Take over** in the side panel before editing.

**Cancel** stops a task. **Pause** disconnects the bridge. Neither reverses completed actions. Remove the extension and run `python3 group.py uninstall` from the checkout to remove the helper registration and launcher. Delete staged files in `~/TabTillerUploads/` manually and clear any history you want to remove.

For questions use [GitHub Issues](https://github.com/cong1223/tabtiller/issues). Issues are public. Omit personal data, screenshots of private pages and credentials.
