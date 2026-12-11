# Rainbow-Typewriter（彩虹打字机）

DeepSeek Harness（DSH）的客户端插件 bundle：把 AI 的回复变成**逐字出现的打字机效果**，并在每个新字符出现的位置喷出**五颜六色的粒子**。可选与桌面宠物 [`dsh-pet`](https://www.npmjs.com/package/dsh-pet) 联动，把文字从宠物所在位置「传送」到正在输出的字上。

- 包名：`rainbow-typewriter`（npm 包名不允许大写，显示名是 `Rainbow-Typewriter` / 彩虹打字机）。
- 仓库：<https://github.com/eouna/dsh-rainbow-typewriter>。
- 纯客户端：只有一个 `require('react')`，不依赖任何 `@deepseek-ai/*` 运行时包，也不需要构建步骤。

## 效果

- 流式回复按字符显现，自适应节奏：正常跟手，积压很多时自动加速；流结束后未显示完的部分继续逐字补完，不会整段瞬显；`prefers-reduced-motion`、超长文本（>9000 字符）不播动画。
- 每个新字符从光标处迸发彩色粒子（canvas，DPR 上限 2），带光晕、拖尾与环状冲击波。
- 可选彩虹正文：正文是静态的多色彩虹渐变，代码与代码块保持主题色。
- 可选限速：按固定字/秒播放，方便观察打字动画，模型再快也不跳。
- 可选 DSH-PET 联动：宠物切到「工作状态-忙碌点按」，颜色曲线把文字从宠物位置送到最新输出的字；多只宠物时曲线轮流从每只出发。
- 设置页内置「预览打字机效果」：不发送消息、不牵桌面宠物，直接在设置面板里用一段示例正文播放一次，方便调速度、粒子数量与彩虹正文。
- 对外接口：其它插件或页面脚本可以强制开关传输线、把线条起点钉在任意屏幕坐标（见[对外接口](#对外接口)）。

实际效果（深色主题，彩虹传输线 + 逐字粒子）：

![Rainbow-Typewriter 运行截图](assets/screenshot-1.png)

## 安装

在 DSH 里安装本地目录（开发时推荐）：

- 插件管理里选「添加插件」，选这个文件夹；或由 agent 调用 `plugin_manager install_bundle`，`target` 为 `D:\personal\DSH-Plugin` 的绝对路径。
- 安装指的是**目录链接**：之后改代码不需要重复安装，刷新页面（或重启桌面端）即可加载新版本。

发布到别处后，其他人用同样的「添加插件」入口安装打包好的目录即可。

兼容性：在 DSH `0.2.2-rc.5`（桌面端，profile `desktop`）上开发和验证。插件依赖 `conversation.chat.node` 的 keyed 替换与 `shell.overlay`、`settings.section` 两个公开插槽；若目标版本的插槽形状变化，注册会被 `try/catch` 兜住，插件其余部分（设置页、locale）仍能加载，只是不接管助手渲染。

也可以直接从 GitHub 克隆后安装：

```powershell
git clone https://github.com/eouna/dsh-rainbow-typewriter.git
# 然后在 DSH 里「添加插件」指向该目录，或由 agent 调用 plugin_manager install_bundle
```

## 文件结构

```
.
├─ package.json        # bundle 清单：dsh.bundle.patch + dsh.client
├─ cordis.patch.yml    # 插入一行 rainbow-typewriter
├─ index.js            # Host 半边（当前是空骨架）
├─ client.js           # Client 半边：打字机 + 粒子 + 设置页 + 宠物联动
├─ locale/             # 中文 / 英文元数据（商店列表用）
├─ docs/               # 详情页：DETAIL.md / DETAIL.zh.md + preview.svg
├─ icon.svg            # 36×36 图标（DSH 插件卡片用，矢量）
├─ assets/             # 商店素材：icon-180.png 位图图标、screenshot-1.png 截图
├─ screenshots.json    # 商店截图清单（dsh-market 读取）
├─ publish/            # 投稿材料：entry.yml + PR.md
├─ LICENSE             # MIT
└─ README.md / AGENTS.md
```

> 图标有两份不是重复：`icon.svg` 给 DSH 的插件卡片，`assets/icon-180.png` 是 `awesome-dsh-plugin` 条目唯一接受的位图格式（该列表拒绝 SVG）。

## 设置

设置 → 「彩虹打字机」分区。开关立即作用于正在显示的消息，并保存在本机 `localStorage`（键 `rainbow-typewriter:settings`，不会跨设备同步；从旧键 `magic-typewriter:settings` 会自动迁移一次）。

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| 打字机效果（总开关） | 开 | 关闭后其余设置全部置灰，正文按普通方式渲染 |
| 彩色粒子 | 开 | 关闭后保留逐字显现，但不发射粒子 |
| 粒子数量 | 10 个/字 | 1–20；数量越多画布自动外扩（最多 140px），避免边缘粒子被裁掉 |
| 彩虹文字 | 关 | 正文静态多色渐变，代码与代码块保持原样 |
| 忽略系统减少动画 | 开 | 系统开启「减少动画」时也照常播放；关掉后恢复按系统无障碍设置停用 |
| 限制输出速度 | 关 | 开启后按下方速度逐字播放，流结束也走完 |
| 速度 | 24 字/秒 | 4–200，仅在限速开启时可见 |
| 渲染思考过程 | 开 | 关闭后「思考过程」整块隐藏 |
| 与 DSH-PET 联动 | 自动 | 装了 dsh-pet、且没有手动关过时自动打开；未装则置灰 |
| 线条宽度 / 不透明度 | 6px / 40% | 1–14px、35–100%；线条整组随联动开关置灰 |
| 彩虹线条 | 开 | 关掉后用单色，颜色取下方色相 |
| 线条颜色（色相） | 200° | 系统调色盘 + 滑杆，下方实时预览当前线型 |
| 预览打字机效果 | — | 设置页内用一段预填的约 400 字示例正文实际播放一次（不打消息、不牵宠物）；再点一次即「重新播放」 |
| 恢复默认设置 | — | 一键回到上表默认值，并允许「与 DSH-PET 联动」再次自动打开 |
| 清理本地缓存 | — | 删除本插件存在本机浏览器里的全部偏好（含改名前的旧键 `magic-typewriter:settings`）并恢复默认值 |

预览面板会带上当前开关的实际效果：总开关关闭时按钮置灰；粒子、限速、彩虹文字打开后，预览里立即按新设置播放。

「忽略系统减少动画」用于排查「只有彩虹文字、没有打字机和粒子」：彩虹文字是纯 CSS，任何情况下都会生效；打字机与粒子默认尊重系统的 `prefers-reduced-motion: reduce`，系统开启「减少动画」（Windows：设置 → 辅助功能 → 视觉效果 → 动画效果）时会静默停用。这一项**默认开启**，所以默认不会被系统的无障碍设置挡住；想尊重系统设置的用户可以手动关掉。

点「停止生成」后，正在播放的打字机立即给出全文并停止，限速模式也不会继续把积压的字走完；粒子与传输线条同时收尾。

## 对外接口

其它插件或页面脚本可以控制「文字传输线」的开关与起点，不需要改本插件代码。

- 服务名：`rainbow-typewriter`（与包名一致）。插件里用 `const api = ctx.get('rainbow-typewriter')`；同一页面的普通脚本用 `window.__rainbowTypewriter`，两者是同一个对象。
- 坐标一律是**视口 CSS 像素**，左上角为原点，和 `shell.overlay` 画布一致。

| 方法 | 返回 | 说明 |
| --- | --- | --- |
| `state()` | `{ enabled, origin }` | `enabled` 为 `true`/`false`/`null`（`null` = 跟随设置），`origin` 为 `{ x, y }` 或 `null` |
| `setEnabled(enabled)` | 状态 + `ok` | `true` 强制开、`false` 强制关、`null` 恢复跟随设置 |
| `setStartPoint(point)` | 状态 + `ok` | 起点固定为 `{ x, y }`；传 `null` 恢复从桌宠出发；非有限数返回 `{ ok: false, error }` 且不改变现状 |
| `setFlowEnabled` / `setFlowStartPoint` | 状态 + `ok` | 上面两个方法的语义化别名 |
| `subscribe(fn)` | 取消订阅函数 | 开关或起点变化时回调最新状态 |
| `version` | `1` | 接口版本号 |

外部设置只在本次页面会话内生效，刷新页面后恢复为「跟随设置页」；需要持久化请由调用方自己保存并重新设置。

```js
const api = ctx.get('rainbow-typewriter');
if (api) {
  api.setStartPoint({ x: 24, y: 120 }); // 线条固定从屏幕左侧出发
  api.setEnabled(true);                 // 即使没装 DSH-PET 也画线
}
```

优先级：`setEnabled(false)` 最高，完全停线；`setEnabled(true)` 或设置了固定起点都会画线（固定起点不依赖桌宠）；两者都没设置时，跟随设置页里的「与 DSH-PET 联动」。

## 原理与扩展点

- **插槽**：DSH 的聊天正文没有可包裹的插槽，所以本插件替换 `conversation.chat.node` 的 `assistant-step` 渲染器（`priority: -100`，内置是 0，keyed 槽数值最低者渲染）。这意味着内置的助手气泡渲染会被本插件接管；渲染失败时 `RenderGuard` 兜底为纯文本，不会白屏。
- **不加载 Harness 包**：Markdown（标题/列表/引用/围栏代码/表格/行内强调/链接）由 `client.js` 自带实现，复制自官方原语的标记与行为，只为满足「客户端插件不得 require Harness 包」的约束。
- **宠物联动**：只走公开面——`ctx.get('petApi7340')` 读位置（`pose(id)` 归一化坐标），`POST /dsh-pet-7340/work-status`（`working`）切动作、`DELETE` 复位；宠物没有安装或探测失败时整组设置安静降级。
- **暂不支持桌面模式**：桌面宠物跑在独立的 Electron 透明窗里，页面内 `pose()` 读不到（返回 `null`）。本插件暂不接宿主快照，因此线条只会从网页内嵌的宠物出发；设置页「与 DSH-PET 联动」下方有高亮提示说明这一点。
- **全屏传输层**：挂在 `shell.overlay` 上，避免被消息容器的裁剪或变换限制。落点不是「当前字」，而是按实测吐字速度预判后**夹在 1–3 个字位**：同一时刻只有最新一根线条领先当前输出，更早的线条都落在已输出文字之内；跨行时按容器真实的 `padding` 与 `line-height` 折回目标行。
- **对外接口**：`ctx.provide('rainbow-typewriter', flowApi)`，同时在页面挂 `window.__rainbowTypewriter`。这是运行时覆盖层：不写 `localStorage`、不与设置页抢状态，刷新即失效；坐标用视口 CSS px，和传输层画布同一坐标系。

## 开发

- 改 `client.js` 后在页面里刷新即可加载（本地目录是链接安装）；Host 半边改动需重启 DSH。
- 日志：`C:\Users\<用户>\.dsh\logs\desktop-next.log`，搜 `[rainbow-typewriter]` 可看到启动、宠物探测、接管失败等记录。
- 注册状态可用 `cordis_inspect_query` 的 `Config.listConfigs` 核对（看 `application: applied`）；keyed 槽注册失败会在日志里出现 `already has an entry for key "assistant-step"`。
- 约束与验证清单见 [AGENTS.md](AGENTS.md)。
