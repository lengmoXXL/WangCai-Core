# 旺财 Core

旺财的业务内核负责加载 `init.ts`、工作区协议、机器连接、窗口和界面。**壳**负责打包、更新 Core，
并按 Core 给出的清单安装插件；窗口所需的 Electron 能力由壳通过 `CoreHost.browser` 提供。壳可以从仓库重新构建 Core，装到数据目录后重启。 [WangCai](https://github.com/lengmoXXL/WangCai)

## 快捷键

键位写在 `~/.config/wangcai/init.ts` 的 `keys` 里，用 Neovim 记法。`<leader>` 是前缀键，默认 Ctrl+Space，用同一个文件
顶层的 `leader` 改它。其余写法：空白只作分隔，空格键写 `<Space>`，字符的大写即 Shift，修饰符是 `<C-…>`、
`<A-…>`（同 `<M-…>`）、`<D-…>`（Command）与 `<S-…>`，例如 `<leader>ff`、`<C-S-p>`、`g g`。

一个绑定能做三件事：发事件（`{ event, data }`：当前窗口里订阅它的插件与视图都会收到）、调 `commands` 里的函数
（`{ command, args }`，`commands` 是 `init.ts` 顶层的一张表，名字对应函数），或跑脚本（`{ run }`）。

右侧边栏为每个注册的标签页插件常驻一个标签页，所有工作区共享同一组标签页：切换工作区不重排、不重建标签页；每个工作区各自记住选中的标签页，切换标签页不影响其他工作区，只刷新当前标签页在该工作区里的内容。标签页不能新建或关闭，没有工作区时不显示标签页。
发 `core:show-view` 带 `data: { plugin }` 把那个插件的视图切到前台（工作区插件是切到它的工作区），并把焦点交给它。
窗口是「工作区侧栏、工作区页面、右侧边栏当前标签页」三格一排：发 `core:focus-left` 把焦点交给左边一格，
发 `core:focus-right` 交给右边一格，没有地方放焦点的那一格跳过，走到头就不再动；分离窗口走到最左时回到主窗口的
工作区侧栏。
`init.ts` 的绑定和插件的 `keys` 都把 `event` 写成这几个名字之一即可。

`{ command }` 与 `{ run }` 这两种拿到 `{ args, profile, publish, request, send, open, notify, machine, exec, input, pick, workspaces, createWindow, moveWindow, toggleMain }`：`args` 是绑定里写的参数，
`profile` 是主题配置，`publish` 在当前窗口发事件，`request` 调插件的界面方法（插件用 `ui.handle` 注册的那些），`send` 只往窗口发一条带名字的消息
（窗口里订阅这个名字的视图会收到），`open` 打开链接，`notify(message)` 在窗口右下角显示一条消息（多行照排，5 秒后自己消失，点一下立刻关，不抢焦点）。

下面四个用来在机器上跑命令，参数现问现取：

- `machine()` 是当前工作区的机器（`{ id, name, host?, env? }`），没有工作区在前面时是 `undefined`。
- `exec(machine, program, args, options?)` 在那台机器上跑一个程序，等它结束，返回 `{ code, stdout, stderr }`（输出按 UTF-8 解码）。
  第一个参数给 `machine()`、自己写 `{ host: 'dev' }`，或给 `undefined` 表示本机；`options` 是 `{ cwd, env }`，`cwd` 缺省 `/`。
- `input({ title, value?, placeholder? })` 在窗口中间弹输入框，`pick({ title, items })` 弹选择框（打字过滤、上下键移动、Enter 或点一下确认）。
  两个都返回 `Promise`，等到答案才往下走；Esc 或点框外面取消，拿到 `undefined`。弹框期间焦点在框里，答完还给原来那一页。

窗口与工作区接口：

- `workspaces()` 返回所有工作区插件当前提供的工作区列表。
- `createWindow({ workspaceId?, title?, position? })` 创建子窗口并返回窗口 id。`position` 可以是 `left`、`right`、`fill`、`center`（居中默认大小），缺省 `center`；给了 `workspaceId` 时窗口固定显示该工作区，否则打开一个完整窗口。
- `moveWindow(position, { workspaceId?, windowId? })` 把子窗口移到 `left`、`right`、`fill` 或 `center`；不指定目标时移动执行这次绑定的窗口。
- `toggleMain()` 触发窗口右上角的主区域收起按钮。

`desc` 是按下前缀后右下角列出的文字。写成数组则一次按键一行、从这条按键往回数：末项是它自己，前面各项命名上面的前缀
（`<leader>gs` 写 `['git', '状态']` 就把 `<leader>g` 叫 git）；同一前缀下每条按键贡献的那一行都会列出，所以 `g` 能既是 git 又是 goto。

绑定默认是 **local** 的：焦点在插件页面里才生效（点进去，或用快捷键把视图叫出来），在别处按了没有反应；写
`global: true` 就不再受焦点限制。输入框和终端里照常生效，不需要额外声明——绑定的序列被窗口接走，页面收不到那几下的按键。

焦点在插件页里的输入框或终端时，Ctrl+Shift+Q 离开焦点；Esc 本身照常送给里面的程序，终端里运行的 vim、编辑器里的
vim 都照收，按几次都不会离开——除非正有一个键序列在等下一个键，那一下取消的是这个序列，程序收不到。

焦点在工作区侧栏时，j 和 k 把光标移到下一行、上一行（工作区本身不切），l 才切到光标所在的工作区、把焦点交给它
的页面（光标在分组栏上时，l 只是展开分组），h 收起光标所在的分组，gg 到第一行、G 到最后一行。这几下是侧栏自己的，
不占 `keys`，在别处按了也没有反应。Enter 和空格照旧是点一下那一行。

Core 自带的键位（都是 `global`）：

| 键 | 作用 |
| --- | --- |
| `<leader>ut` | 选择主题 |
| `<C-h>` | 焦点左移一格 |
| `<C-l>` | 焦点右移一格 |

焦点在终端里也能按：Ctrl+h 到工作区侧栏，Ctrl+l 回到终端，再按一次到右侧边栏的标签页，从那里 Ctrl+h 又回到终端。
`<C-h>` 与 `<C-l>` 会占掉终端原本的 Ctrl+H（退格）和 Ctrl+L（清屏），不想要就在 `init.ts` 里用同一个序列绑成别的动作。

插件自带的键位（都是 `global`）：

| 键 | 插件 |
| --- | --- |
| `<leader>a` | terminal-agent |
| `<leader>e` | editor |
| `<leader>f` | files |
| `<leader>gg` | git |
| `<leader>t` | terminal |

写法不同但按出来一样的（`<Leader>f` 与 `<leader>f`）算同一个序列。

同一个序列，local 的绑定压过 global 的；同为 local 或同为 global 时，`init.ts` 的绑定压过插件的，插件的压过 Core
自带的。

例如绑定一个键，连续选择两个工作区，分别放到左右两半：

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

你自己那份 `init.ts` 大致如下：

```ts
import type { Config } from 'wangcai.api';

export default {
  timeout: 800,           // 前缀等下一个键的时间，毫秒
  keys: {
    '<leader>p': { desc: '打开插件页', run: ({ send }) => send('plugin-page'), global: true },
    '<leader>log': { desc: '记一行', run: ({ send }) => send('my:log', Date.now()) }, // 默认 local
    '<leader>wn': { command: 'workspace.new', args: 'local', desc: '本机新开一个工作区', global: true },
    '<leader>df': { command: 'disk', desc: '看当前机器的磁盘', global: true },
  },
  commands: {
    'workspace.new': ({ args, request }) => request('terminal-agent', 'workspace-create', { key: args }),
    disk: async ({ machine, exec, pick, notify }) => {
      const path = await pick({ title: '看哪个目录', items: ['/', '/home', '/tmp'] });
      if (path === undefined) return; // 取消了就不跑
      const { stdout } = await exec(machine(), 'df', ['-h', path]);
      notify(stdout);
    },
  },
} satisfies Config;
```

插件在 `main.cjs` 里用 `exports.keys = { … }` 声明键位，写法与 `init.ts` 的 `keys` 相同，动作只能发事件或跑自己
的 `run`。插件的其他导出（`activate`、`config` 等）见[插件手册](https://github.com/lengmoXXL/WangCai/blob/main/docs/plugins.md)。
插件要有看得见的页面，它的 local 键才生效——没有 `open` 导出时显示的主视图，或它的侧栏标签页；否则绑定得写
`global: true`。

改完 `init.ts` 要重启 App 才生效。
