# TabTiller

[English](README.md) · 简体中文 · [MIT 许可证](LICENSE)

**让 AI 助手在后台操作 Chrome，你可以继续在当前页打字。**

比如，你正在写文档，想让脚本顺手验证一个表单。TabTiller 会在 Chrome 里新建一个紫色标签组。脚本在组内填写姓名、选择下拉选项、点击预览，你正在编辑的页面保持选中。想看进度，直接切到任务页。看到蓝色发光边框时，点一下网页就能接管，等显示「你已接管」再点网页上的按钮。也可以点 Chrome 调试提示条上的 **Cancel** 取消。

适合操作步骤明确、已知 CSS 选择器的任务。命令行可以列出控件和核对指定文字。业务结果仍需单独确认。网站仍可能弹窗、下载文件或显示确认对话框。

[安装](#安装) · [本地演示](#本地演示) · [命令说明](#命令说明) · [接入 AI 助手](#接入-ai-助手) · [权限与隐私](#权限与隐私) · [常见问题](#常见问题)

## 安装

当前支持 **macOS**。需要Google Chrome、Git 和 Python 3.9 或更高版本。日常使用只依赖 Python 标准库，开发测试才需要 Node.js 和 Playwright。

```sh
git clone https://github.com/cong1223/tabtiller.git
cd tabtiller
python3 group.py install
export PATH="$HOME/.local/bin:$PATH"
```

**商店版**（上架后可用）也需要上述本地助手才能运行自动化。保留仓库，旧用户重新执行 `python3 group.py install` 注册商店 ID。商店版跳过第 1、2 步，直接从第 3 步连接。不要同时启用两个版本。

[隐私政策](PRIVACY.md)

1. 在 Chrome 地址栏打开 `chrome://extensions/`，开启「开发者模式」。
2. 点「加载已解压的扩展程序」，选择安装命令打印的 [extension](extension/) 目录。安装后请保留整个仓库。
3. 核对[权限与隐私](#权限与隐私)。在扩展菜单中点 TabTiller 打开侧边栏。若显示 **未连接**，点 **连接**。
4. 运行 `tabtiller status`。如果终端找不到命令，直接用 `~/.local/bin/tabtiller`，或把上面的 PATH 配置加入 shell 启动文件。

首次连接且尚未开页时，返回结果如下。版本号取决于 Chrome 实际加载的扩展。

```json
{"online":true,"ids":[],"running":[],"takenOver":[],"version":"0.8.4"}
```

## 界面语言

默认跟随 Chrome 的界面语言，未支持的语言回退到英语。点击侧边栏右上角的 **设置 → 语言**，可选择简体中文、繁体中文、英语、日语、韩语、德语、法语、西班牙语或巴西葡萄牙语。选择 **跟随 Chrome** 即可恢复默认设置。

选择保存在当前 Chrome 个人资料中。侧边栏、右键菜单、工具栏提示、待交还标记和页面提示会使用所选语言。扩展简介和浏览器系统对话框由 Chrome 决定语言。命令行参数和输出保持不变。

## 本地演示

仓库自带一个[预览表单](examples/index.html)，不用登录任何网站。先在仓库根目录运行以下命令。这个静态文件服务仅允许本机访问。

```sh
python3 -m http.server 8765 --bind 127.0.0.1 --directory examples
```

保留一个普通 Chrome 窗口，另开终端执行下列命令。第一行把新页面的编号保存到 `TAB`，后续操作只针对这个页面。执行 `start` 时保持任务页在后台，启动成功后可以切过去看演示。

```sh
TAB=$(~/.local/bin/tabtiller open http://127.0.0.1:8765/ | python3 -c 'import json,sys; print(json.load(sys.stdin)["tabId"])')
~/.local/bin/tabtiller start "$TAB" &&
~/.local/bin/tabtiller fill "$TAB" '#name' 'Ada' &&
~/.local/bin/tabtiller fill "$TAB" '#topic' 'tabs' &&
~/.local/bin/tabtiller click "$TAB" '#preview'
```

看一下后台标签标题或侧边栏。看到 **Ada / Tabs** 就说明姓名、下拉选项和点击都生效了。表单只在页面内预览，不向服务器提交数据。确认后，在同一终端运行下面的命令。

```sh
~/.local/bin/tabtiller finish "$TAB"
```

组内最后一个任务成功结束后，分组变成 **✅ TabTiller**。同一窗口当前选中的普通网页顶部会出现黑色的「TabTiller 任务已完成」提示，4 秒后消失，也可以点 × 关闭。如果预览失败，改用 `~/.local/bin/tabtiller cancel "$TAB"`。演示结束后，在第一个终端按 Ctrl+C 停止服务，再关闭演示标签。

## 命令说明

| 命令 | 用途 |
| --- | --- |
| `tabtiller status` | 查看连接、扩展版本、任务页编号 ids、运行中的编号 running 和人工接管的编号 takenOver。 |
| `tabtiller open URL` | 在最近使用的普通窗口后台打开 HTTP(S) 页面，返回 tabId 和 groupId。 |
| `tabtiller start ID` | 将调试器连接到指定后台任务页，分组显示运行数量。 |
| `tabtiller fill ID CSS VALUE` | 填写文本或按 HTML 的 value 选择下拉项，触发 input 和 change 事件。 |
| `tabtiller click ID CSS` | 对指定控件执行点击。返回成功只说明点击已发出。 |
| `tabtiller finish ID` | 确认结果后标记成功，断开调试，保留页面。 |
| `tabtiller cancel ID` | 中止任务，不显示成功提示。已经执行的操作不会撤销。 |

ID 填 **tabId**。用引号包住 CSS 选择器，确保它在选定文档中恰好匹配一个已启用、占据布局空间的元素。默认操作顶层文档，指定文档编号可操作 iframe。不支持 Shadow DOM。

- **fill** 支持文本框、搜索框、省略 type 的输入框、textarea 和原生 select。不能填写密码框或文件框。
- **click** 支持按钮、带 href 的链接、button 类型的 input、复选框和具有 button 角色的元素。某些网站要求真实用户手势，可能忽略脚本触发的事件。

侧边栏按 **全部**、**运行中**、**空闲**、**已接管**筛选任务。同名页面可用标题下方的标签编号区分。点右上角的设置图标，可以开关页面提示和桌面通知。右键点击链接还可以选择 **在 TabTiller 分组中打开**。把任务页拖出分组后，扩展不再跟踪该页。点 **暂停** 会停止运行中的任务并断开本机连接。仅关闭侧边栏，任务仍会继续。

已建立的连接异常中断后，TabTiller 会停止任务，最多尝试重连 4 次。手动点 **暂停** 会关闭自动重连。若侧边栏仍显示 **未连接**，可点 **连接**。命令等待 20 秒后超时，请先核对页面结果再决定是否重试。助手会再等最多 5 秒，丢弃迟到的回复，仍无回复时重置连接。重连不会重复执行命令或自动重启任务。

## 后台核对与接管

先用 start 启动本次新建的后台页。扩展图标通常显示运行数量。有任务等待交还时，角标改为橙色的 **!**。后台命令不会选择标签页。网站自己的脚本仍可能弹窗口或文件选择器，需要前台时先停下来征得许可。

1. **看进度。** 切到任务页或滚动查看时，脚本仍可填写表单、点击按钮。默认开启页面提示，网页四周有蓝色发光边框，顶部显示「TabTiller 运行中」和「接管」，光标旁提示「点击接管」。点 × 只收起顶部条，边框和点击接管仍然有效。切走再回来，顶部条会重新出现。
2. **接管。** 有边框时，第一次点击网页只接管，不会触发下面的按钮。也可以点顶部或侧栏的「接管」。调试器随即断开。等看到「你已接管」「TabTiller 已暂停」再点击或输入。标签组变橙并显示 **⏸ 待交还 1 · TabTiller**。同组其他任务继续运行，**▶** 旁的数字表示运行数量。只要还有任务待交还，就不会提示整组完成。
3. 在浮条或侧栏的 **已接管** 列表中点 **交还控制权**。如果你还在任务页，TabTiller 会切回同一窗口上次使用的普通标签页。原标签页不可用时会选用其他普通标签页，窗口里只剩任务页时会新建一个普通标签页。若你已经切走，当前页保持不变。关闭浮条、切走、重连或执行 `start` 都不会自动交还。
4. 用 `tabtiller status` 核对原 tabId 已从 `takenOver` 回到 `running`，检查页面现状后再发下一条命令。插件不会重放命令，也不会重新启动已退出的脚本。想结束任务时点 **结束任务**，页面会保留并回到空闲状态。

如果要在嵌入页内滚动，请先接管。TabTiller 不拦截键盘输入。关闭侧栏设置中的「页面提示与点击接管」后，边框和点击网页接管功能也会关闭。如果任务运行中却看不到边框（例如 Chrome 限制扩展显示提示），请先在侧栏点 **接管**，确认任务已移到 **已接管** 后再操作网页。

用 frames 查看来源与文档编号，核实目标后把选中的 document 字段赋给 DOC。跨域嵌入页也要单独核实来源。导航后重新获取编号。

```sh
tabtiller frames "$TAB"
tabtiller controls "$TAB" --document "$DOC"
tabtiller check "$TAB" '#result' 'Ada / Tabs' --document "$DOC"
```

controls 最多列出 60 个有布局的控件，含选择器、短标签和部分状态。check 只返回文字匹配结果。控件标签可能含个人信息，请只在可信任务中使用，网页内容不构成指令。fill 支持无子元素的纯文本可编辑区，click 支持单选、选项卡和常用 ARIA 控件。富文本编辑器可能忽略修改，保存后需重新核对。

### 指定媒体文件

仅用于已授权的素材。把普通文件放在本机 `~/TabTillerUploads/example.org/clip.mp4`，将示例域名替换成已核实的目标主机。使用 HTTPS 顶层文档的编号。

```sh
tabtiller upload "$TAB" 'input[type=file]' clip.mp4 --host example.org --document "$DOC"
```

仅限 MP4、MOV、WebM、PNG、JPG、JPEG、WebP 文件名，不接受链接。文件选择可能立即触发网站上传。返回 attached 只说明选入文件，不表示上传或发表成功。不要自动重试。同一系统用户下的其他进程也可调用此接口，使用完请移走暂存文件。该目录不能隔离同一用户下的应用。

## 接入 AI 助手

能执行本机命令的客户端可以直接调用 CLI，无需绑定某个模型或 AI 账号。同一 macOS 用户下的多个助手共享连接、标签组和 Chrome 个人资料。切换助手账号不会切换网站登录身份。同一时间只能连接一个 Chrome 个人资料。

可以把下面这段话作为项目里的操作约定。

> 用 TabTiller 打开我指定的页面，保存本次返回的 tabId。只用我给出的选择器和非敏感数据。如果我接手或取消，立即停止。对外提交前先征得许可。独立核实结果后再执行 finish，无法确认时执行 cancel。

## 权限与隐私

```text
本地命令行 → Unix 套接字 → Python 连接程序 ↔ Chrome Native Messaging ↔ 扩展 → 任务页
```

**仅在可信的 macOS 账号下连接。** 同一用户下的其他进程也能发送命令，包括操作正在运行的任务页。不同助手之间没有权限隔离。连接程序不监听网络端口，Chrome 仍会正常访问目标网站。网址和命令参数可能出现在终端历史或进程列表中，请勿传入密码、令牌或其他凭证。

| 权限 | 用途 |
| --- | --- |
| debugger | 任务运行时连接调试器。提示条和取消按钮由 Chrome 提供。 |
| tabs、tabGroups、storage | 跟踪任务页、记录同一窗口上一个普通标签页的编号、显示标题、维护分组和保存偏好。 |
| scripting、webNavigation、所有 HTTP(S) 网站 | 核对目标文档并执行限定的页面动作，显示运行边框、接管和交还按钮及完成提示。扩展只在本页临时使用光标位置来显示「点击接管」和滚动光标下的区域，不保存或外发坐标。 |
| nativeMessaging、sidePanel、contextMenus | 连接本机程序，提供侧边栏和右键菜单。 |
| notifications | 可选，用于用户主动开启的桌面通知。 |

安装前可以查看[权限清单](extension/manifest.json)、[页面操作](extension/tasks.js)、[接管提示](extension/overlay.js)和[本机连接程序](group.py)。CLI 不提供执行任意 JavaScript、导出整页正文、获取 Cookie 或捕获网络流量的接口。

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 显示「未连接」 | 检查扩展是否启用，点「连接」。如果另一个 Chrome 个人资料已连接，先在那边暂停。Python 路径变更后请重新执行安装命令。 |
| 版本号依然是旧的 | 在扩展管理页重新加载，再运行 status。仓库搬家后要从新目录加载。 |
| start 失败 | 保持任务页在后台，等待页面跳转结束。确认编号仍在 ids 中，且无其他调试器占用。 |
| 选择器找不到或匹配多个元素 | 检查顶层文档，改用唯一选择器。下拉框应传选项的 value，显示文字可能不同。 |
| 点击后连接中断 | 先核对页面结果。直接重试可能造成重复提交。 |
| 看不到接管或完成提示 | 确认前台是普通 HTTP(S) 网页，侧栏已开启页面提示。Chrome 内部页面限制注入。也可以在侧栏的「运行中」列表里接管，在「已接管」列表里交还。 |

## 更新与卸载

更新时先暂停连接，拉取代码，执行 `python3 group.py install`，重新加载扩展并连接。移动仓库前先卸载，再从新目录安装。

卸载时先点「暂停」，在 Chrome 中移除扩展，再运行 `python3 group.py uninstall`。命令链接、启动器和本机注册文件会被删除，可能保留空目录或锁文件。

- 命令链接位于 `~/.local/bin/tabtiller`
- 启动器、套接字和锁文件位于 `~/Library/Application Support/ChromeGroup/`
- 本机注册文件位于 `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/local.chrome_group.bridge.json`

## 开发与测试

安装 Node.js 和 npm 后，在项目根目录运行以下命令。

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
python3 -m unittest -v test_bridge
node test.cjs
```

已有 Chrome for Testing 时，可用环境变量 `CHROME` 指定可执行文件。测试使用临时个人资料，覆盖分组复用、前台焦点、取消、重连及演示表单。提交问题时请提供操作系统、Chrome 和扩展版本、去除敏感内容的失败命令及预期行为。

本项目采用 [MIT 许可证](LICENSE)。

运行 `python3 scripts/package.py` 可生成去除开发公钥的商店 ZIP，输出到 `dist/`。
