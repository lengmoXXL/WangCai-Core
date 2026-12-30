# 旺财 Core

旺财 Core 是业务内核，负责加载 `init.ts`、工作区协议、机器连接、窗口与界面。壳（[WangCai](https://github.com/lengmoXXL/WangCai)）负责打包、更新 Core，并按 Core 给出的清单安装插件。窗口所需的 Electron 能力由壳通过 `CoreHost.browser` 提供；壳未提供 `browser.screen` 时，Core 直接读取 Electron 的 `screen` 获取显示器工作区。壳也可以从仓库重新构建 Core，安装到数据目录后重启。

## 快捷键

键位写在 `~/.config/wangcai/init.ts` 的 `keys` 里，使用 Neovim 记法。`<leader>` 是前缀键，默认 Ctrl+Space，可通过同一文件
顶层的 `leader` 修改。其余写法：空白只作分隔，空格键写作 `<Space>`，字符的大写表示 Shift，修饰符包括 `<C-…>`、
`<A-…>`（同 `<M-…>`）、`<D-…>`（Command）与 `<S-…>`，例如 `<leader>ff`、`<C-S-p>`、`g g`。

一个绑定可以执行三类动作：发送事件（`{ event, data }`，当前窗口中订阅该事件的插件与视图都会收到）、
调用 `commands` 中的函数（`{ command, args }`；`commands` 是 `init.ts` 顶层的映射表，名称对应函数），
或运行脚本（`{ run }`）。

窗口由三部分组成，从左到右依次为工作区侧栏、工作区页面与右侧边栏当前标签页。`core:focus-left`
将焦点移到左邻格，`core:focus-right` 移到右邻格；无法容纳焦点的格跳过，到达边界后不再移动。分离窗口
移动到最左端时会回到主窗口的工作区侧栏。

右侧边栏为每个注册的标签页插件保留一个标签页，所有工作区共享同一组标签页。切换工作区不会重排或重建标签页；
每个工作区分别记录选中的标签页（重启后仍保留），切换标签页不影响其他工作区，只刷新当前标签页在该工作区中的内容。标签页不能新建或关闭，没有工作区时不显示标签页。
`core:show-view` 携带 `data: { plugin }` 时，会将该插件的视图切到前台（工作区插件则切换到其工作区），并转移焦点。
`init.ts` 的绑定与插件的 `keys` 中，`event` 可接受任意事件名；Core 内置事件名包括 `core:show-view`、`core:focus-left`、
`core:focus-right`、`core:focus-sidebar`、`core:toggle-main`（收起主区域）和 `core:toggle-sidebar`（收起右侧边栏）。

`{ command }` 与 `{ run }` 的处理函数接收以下参数：
`{ args, profile, publish, request, send, open, notify, machine, exec, input, pick, workspaces, tabs, createWindow, moveWindow, toggleMain, toggleSidebar, closeWindow }`。
其中：

- `args`：绑定中写的参数。
- `profile`：主题配置。
- `publish(event, data?, windowId?)`：在 `window` 通道发送事件；不传 `windowId` 时发往当前窗口，给出子窗口 id 时发往对应子窗口，子窗口尚未就绪时会在就绪后送达。
- `request(id, method, params?)`：调用插件的界面方法（插件通过 `ui.handle` 注册的方法）。
- `send(topic, data?)`：只向当前窗口发送一条原始主题消息，供 Core 自身的窗口订阅者使用（如 `plugin-page`）。
- `open(url)`：打开链接。
- `notify(message)`：向所有窗口推送一条消息；多行按原样显示，5 秒后自动消失，点击立即关闭，不抢占焦点；同一内容 5 秒内只显示一次。

以下四个函数用于获取机器信息、执行命令或与窗口交互，参数在调用时获取：

- `machine()` 返回当前窗口工作区对应的机器（`{ id, name, host?, env? }`）；当前窗口没有对应记录时，回退为最近一次 `workspace:active` 报告的机器。
- `exec(machine, program, args, options?)` 在指定机器上执行程序，等待结束后返回 `{ code, stdout, stderr }`（输出按 UTF-8 解码）。
  第一个参数可传 `machine()`、`{ host: 'dev' }`，或传 `undefined` 表示本机；`options` 为 `{ cwd, env }`，`cwd` 缺省为 `/`。
- `input({ title, value?, placeholder? })` 在窗口中间显示输入框，`pick({ title, items })` 显示选择框（输入文字过滤、上下键移动、Enter 或点击确认）。
  两者都返回 `Promise`（异步结果对象），等待用户回答后继续；Esc 或点击框外取消时结果为 `undefined`。弹框期间焦点位于框内，完成后返回原页面。

窗口与工作区接口：

- `workspaces()` 返回所有工作区插件当前提供的工作区列表。
- `tabs()` 返回当前窗口前工作区选中的右侧栏标签页信息 `{ workspaceId?, plugin? }`，没有时省略对应字段。
- `createWindow({ workspaceId?, title?, position? })` 创建子窗口并返回窗口 id。`position` 可以是 `left`、`right`、`fill`、`center`（居中默认大小），缺省 `center`；提供 `workspaceId` 时窗口固定显示该工作区，否则打开完整窗口。子窗口编号从 1 开始按最小空闲编号分配，关闭后释放；1–9 号窗口支持快捷键切换，10 号及以上仍保留编号但不注册快捷切换。独立工作区窗口的标题栏最前方会显示该编号，工作区信息排列在其后。
- `moveWindow(position, { workspaceId?, windowId? })` 将子窗口移到 `left`、`right`、`fill` 或 `center`；未指定目标时，移动执行该次绑定的子窗口。
- `toggleMain()` 和 `toggleSidebar()` 分别触发窗口右上角的主区域收起按钮与右侧边栏按钮。
- `closeWindow()` 关闭执行该次绑定的当前窗口。

`desc` 是按下前缀后显示在右下角的文字。写成数组时，每个元素对应一行按键提示并从当前按键向前回溯：末项描述
当前按键，前面的项命名其前缀（`<leader>gs` 写 `['git', '状态']` 时，`<leader>g` 显示为 git）；同一前缀下每条按键
生成的提示行都会列出，因此 `g` 可以同时对应 git 与 goto。

绑定默认是 **local** 的：焦点位于插件页面时才生效（点击页面或通过快捷键显示视图），在其他位置按键不会触发；设置
`global: true` 后不再受焦点限制。输入框和终端中同样生效，无需额外声明：绑定的按键序列由窗口接收，页面不会收到这些按键。

焦点在插件页的输入框或终端中时，Ctrl+Shift+Q 离开焦点；Esc 仍正常发送给内部程序，终端中运行的 vim 与
编辑器中的 vim 都会收到，多次按下也不会离开焦点。但若有键序列正在等待下一个键，此时 Esc 取消该序列，程序收不到。

焦点在工作区侧栏时，j、k 将光标移到下一行、上一行（不切换工作区）；l 切换到光标所在的工作区并将焦点移到其
页面（光标在分组栏上时，l 仅展开分组）；h 折叠光标所在分组；gg 移到第一行，G 移到最后一行。这些按键由侧栏处理，
不占用 `keys`，在其他位置按键无效。Enter 和空格仍执行点击该行的操作。

Core 自带的键位（都是 `global`）：

| 键 | 作用 |
| --- | --- |
| `<leader>ut` | 选择主题 |
| `<leader>w0` | 切换到主窗口 |
| `<leader>w1` 至 `<leader>w9` | 切换到对应编号的子窗口 |
| `<C-h>` | 焦点左移一格 |
| `<C-l>` | 焦点右移一格 |

1–9 号子窗口打开时自动注册对应的 `<leader>w<number>`，关闭后移除；该编号可被后续子窗口复用。`init.ts` 中的
同名绑定仍按优先级覆盖 Core 自带键位。

焦点在终端中时同样可用：Ctrl+h 移到工作区侧栏，Ctrl+l 回到终端，再按一次移到右侧边栏的标签页，再按 Ctrl+h 回到终端。
`<C-h>` 与 `<C-l>` 会覆盖终端原有的 Ctrl+h（退格）和 Ctrl+l（清屏）；如要改用其他动作，可在 `init.ts` 中用同一序列绑定，
但重新绑定后终端原有的 Ctrl+h 与 Ctrl+l 仍不可用。

插件自带的键位（都是 `global`）：

| 键 | 插件 |
| --- | --- |
| `<leader>a` | terminal-agent |
| `<leader>e` | editor |
| `<leader>f` | files |
| `<leader>gg` | git |
| `<leader>t` | terminal |

写法不同但结果相同的序列（`<Leader>f` 与 `<leader>f`）视为同一序列。

同一序列存在多个绑定时，local 绑定优先于 global 绑定；同为 local 或同为 global 时，`init.ts` 优先于插件，
插件优先于 Core 自带绑定。

以下示例绑定一个按键，连续选择两个工作区并分别置于左右两侧：

```ts
'<leader>ww': { desc: '左右分屏', global: true, run: async ({ workspaces, pick, createWindow }) => {
  const rows = await workspaces();
  const byItem = new Map(rows.map((row) => [`${row.label} (${row.id})`, row.id]));
  const items = [...byItem.keys()];
  const left = await pick({ title: '左侧工作区', items });
  if (left === undefined) return;
  const right = await pick({ title: '右侧工作区', items: items.filter((item) => item !== left) });
  if (right === undefined) return;
  await createWindow({ workspaceId: byItem.get(left), position: 'left' });
  await createWindow({ workspaceId: byItem.get(right), position: 'right' });
} },
```

`init.ts` 配置示例：

```ts
import type { Config } from 'wangcai.api';

export default {
  timeout: 800,           // 前缀等待下一个键的时间，毫秒
  keys: {
    '<leader>p': { desc: '打开插件页', run: ({ send }) => send('plugin-page'), global: true },
    '<leader>log': { desc: '记一行', run: ({ publish }) => publish('my:log', Date.now()) }, // 默认 local
    '<leader>wn': { command: 'workspace.new', args: 'local', desc: '本机新开一个工作区', global: true },
    '<leader>df': { command: 'disk', desc: '查看当前机器的磁盘', global: true },
  },
  commands: {
    'workspace.new': ({ args, request }) => request('terminal-agent', 'workspace-create', { key: args }),
    disk: async ({ machine, exec, pick, notify }) => {
      const path = await pick({ title: '查看哪个目录', items: ['/', '/home', '/tmp'] });
      if (path === undefined) return; // 取消则不执行
      const { stdout } = await exec(machine(), 'df', ['-h', path]);
      notify(stdout);
    },
  },
} satisfies Config;
```

插件在 `main.cjs` 中使用 `exports.keys = { … }` 声明键位，写法与 `init.ts` 的 `keys` 相同，动作只能发送事件或运行
自身的 `run`。插件的其他导出（`activate`、`config` 等）见 [插件手册](https://github.com/lengmoXXL/WangCai/blob/main/docs/plugins.md)。
插件的 local 键仅在存在可见页面时生效：未导出 `open` 时，页面为显示的主视图；导出 `open` 时，页面为其右侧边栏标签页。
没有可见页面时，绑定需要写 `global: true`。

修改 `init.ts` 后需重启应用才生效。
