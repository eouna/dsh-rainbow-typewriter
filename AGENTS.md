# AGENTS.md

本仓库是一个 DeepSeek Harness（DSH）插件 bundle 的源码工程，根目录即包根。

## 工作方式

- 动手前先读 `dsh-doc` 技能：`E:\program\DSHNEXT\DSH NEXT\resources\app.asar.unpacked\node_modules\@deepseek-ai\dsh-agent-preset\skills\dsh-doc\SKILL.md`，按需加载 `references/` 下对应文档。
- 交付形态是 bundle：改文件 → 用 `plugin_manager install_bundle`（`target` 为绝对路径）安装到 profile → 验证。
- **不要**手写 profile 里的 `package.json` / `cordis.patch.yml`，也**不要**在 profile 里跑包管理器；profile 由 DSH 的插件管理维护。
- 安装的是本地目录链接，改动随后者生效，不需要重复安装；Client 模块改动需刷新页面或重启桌面端。

## 硬约束

- 包名、cordis 补丁行的 `id`/`name`、`client.js` 的模块 `id` 必须保持一致，改一处就要全改（当前三处都是 `rainbow-typewriter`）。
- `client.js` 只能 `require('react')`；`dsh.client.inject` 只表达激活顺序，不能当成模块导入。**禁止** `require` 任何 Harness 客户端包（含 `@deepseek-ai/dsh-client-ui-primitives`），需要 Markdown/图库等能力时把标记与行为抄进本文件。
- 当前功能替换 `conversation.chat.node` 的 `assistant-step`：keyed 槽必须用不同 `priority` 遮蔽内置渲染器（内置 0，本插件 `-100`，**数值最低者渲染**）。同优先级重复注册会抛 `keyed slot "conversation.chat.node" already has an entry for key "assistant-step"`；注册已包 try/catch，失败只降级为「不接管渲染」并记日志，不能让整个插件加载失败。
- 本插件不声明 `children` 子槽；图片块用 owner 传入的 `loadImage` 自绘缩略图，不要 `renderSlot('conversation.chat.message.images')`（未声明会被拒绝，声明了可能撞 `already declared`）。
- 动画要能关：`prefers-reduced-motion`、非流式消息、超长文本（>9000 字符）直接渲染全文；但**超长保护只在挂载时就已超限时生效**——流式过程越过 9000 字不能让动画中途截断（`started` ref 标记「已经开播」，越过上限也要跑完），否则表现成「打字打到一半粒子全没、全文瞬现」。粒子 rAF 只在有存活粒子时运行，DPR 上限 2，粒子上限 `sparkCap` 随密度放大。
- 粒子层要抗断裂：`step()` 里任何绘制异常都必须 `try/catch` 后清空、`frame=0`、记 `spark frame error`，让下一次 `emit` 能重新起帧；`emit` 发现 `layer.canvas !== canvas.current`（画布被 React 重建）要销毁旧层重建；`lastGlyphRect` 取不到矩形时从 `glyphPoint` 上次落点继续冒粒子，不能 `return` 掉整拍；每 40 次爆发记一行 `spark burst=<n> alive=<n> shown=<n>/<len> css=<w>x<h> back=<w>x<h> pt=<x>,<y>` 便于定位「粒子在哪一刻停的」。
- 粒子画布必须显式写 CSS 尺寸（`left/top: -pad` + `width/height: calc(100% + 2*pad)`），**不能只写 `inset`**：`<canvas>` 是替换元素，只给 `inset` 时其布局尺寸会退回 `width`/`height` 属性，而 `resize()` 又拿 `clientWidth` 乘 DPR 回写属性，两者互相放大，画布几秒内就翻倍到浏览器上限（单边 `CANVAS_MAX_SIDE = 8192`）后整体失效——症状正是「粒子先有几秒、随后彻底消失」。`resize()` 还必须按 `fit = min(1, 8192/(w*ratio), 8192/(h*ratio))` 回退像素比，长回复变高时宁可略糊也不能超限。
- 打字光标用 `caretEl` ref 直写 `style`，**不要**放进 `useState`：每拍 `setState` 会让整段 Markdown 再解析一遍，长文本时足以把主线程拖到掉帧（表现为粒子断续/消失）。
- 设置注册为独立的 `settings.section`（`id` 与包名一致，`order: 60`，`label` 用函数以便跟随界面语言）；普通插件拿不到 Host 设置文档，偏好存 `localStorage`（键 `rainbow-typewriter:settings`，并做一次从旧键 `magic-typewriter:settings` 的迁移），设置页与渲染器共用 `subscribeSettings` 订阅，切换不刷新页面。
- 设置页的「清理本地缓存」走 `clearSettingsCache()`：必须把 `rainbow-typewriter:settings` 与旧键 `magic-typewriter:settings` 一起 `removeItem`，然后只复位内存里的 `settingsState`、**不要**再 `setItem` 写回（否则刚清完又落盘，等于没清）。
- **总开关**是 `typewriter`：关闭时本插件其余开关（粒子、彩虹文字、限速、思考过程、DSH-PET、线条四项）全部 `disabled` 并显示 `masterOff` 提示，运行时同时把 `particles`/`link`/`speedOn`/`rainbow` 一律按关闭处理，并调用 `flowHost.layer.clear()` 清空在途曲线；`typewriter` 自己保持可用。
- 粒子密度是 `particleCount`（1–20，默认 10，每个字符的粒子数）：数量超过基准 3 时 `particlePad()` 按 `(count-3)*10`（上限 140px）外扩画布，坐标要加上 `pad`，否则边缘粒子会被裁掉；`sparkCap` 同步放大到 `max(320, count*60)`，不能只保留 320 的硬上限。
- 限速偏好是 `speedControl`（默认 `false`）+ `speedCps`（4–200，默认 24）；开启后逐字节奏固定为 `max(24ms, 1000/cps)`。**流结束不等于瞬显**：只要还没显完，就要继续逐字补完（补播步长 `backlog > 240 ? ceil(backlog/6) : 3`，仍按 24ms 一拍），并且 `typing` 必须覆盖补播阶段，否则后半段会没有粒子和传输线条。唯一的瞬显例外是用户点停止（`interrupted`）。
- **用户停止生成必须立刻停**：`node.data.status === 'interrupted'` 时 `TypewriterMarkdown` 收到 `interrupted`，要立即 `setShown(body.length)` 给出终稿并让 `typing` 为 false（连带停粒子与传输线条），不能把积压的字继续“补播”完；限速模式同理。
- 彩虹正文偏好是 `rainbowText`（默认 `false`）：开启时把 `RAINBOW_STYLE` 行内样式合并进本插件内容根节点（`color: transparent` + `background-image` 渐变 + `background-repeat/size` + `background-clip: text`，静态、**不做颜色动画**），只作用于本插件渲染的正文。**必须用行内样式**：根节点原本携带行内 `color`，class 规则会被内联样式覆盖，表现为「设置了却没变色、文字仍是白色」。行内代码自己带 `color`/`WebkitTextFillColor`，代码块与标题不要写死颜色，才能各自正确继承或保色。
- 无障碍开关是 `forceMotion`（默认 `true`）：即使系统 `prefers-reduced-motion: reduce`，也照常播放打字机与粒子；关掉后才恢复按系统设置停用。判定为 `motion = animate !== false && (forceMotion === true || !reduced.current)`。彩虹文字是纯 CSS，任何情况下都生效——「只有彩虹文字、没有粒子和打字效果」先看这一项与 `block mount … motion=`，不要先怀疑画布。
- DSH-PET 联动只能走公开面：探测用 `ctx.get('petApi7340')`（只读服务），位置用 `petApi7340.pose(id)` 的归一化坐标，动作走 `POST /dsh-pet-7340/work-status`（`working` = 工作状态-忙碌点按）与 `DELETE` 复位；不要读宠物 DOM、不要假设它的内部 React 状态，宠物缺席时开关置灰并静默降级。
- 联动的「用户是否表过态」只认 `petLinkTouched`（默认 `false`，用户在设置里拨动联动开关时置 `true`）：改名迁移过来的旧设置可能带着 `petLink:false`，若拿它当用户表态，自动开启就再也不会发生（改名后联动消失的根因）。`apply` 里 2.5s 的探测只要 `petAvailable() && !petLinkExplicit()` 就自动 `petLink: true`；设置页「恢复默认设置」会把 `petLinkTouched` 一并清掉。
- **多宠物**：用 `getState().pets` 的键枚举宠物，逐个 `pose(id)` 取位置（`null` 表示那只不在本页），`nextPetPoint()` 按 `petCursor` 轮转，保证每条线轮流从不同宠物出发；不要写死 `'main'`。
- **暂不支持桌面模式（已回退，不要重新引入）**：桌面宠物在独立 Electron 窗口里，页面内 `pose()` 返回 `null`；曾经试过 `GET /dsh-pet-7340/config` + `GET /pose?pet=<id>` 快照换算（`getScreenDetails` 工作区并集、`outer−inner` 原点），但用户要求回退，相关代码已删除。线条只从网页内嵌宠物出发；设置页「与 DSH-PET 联动」行下方必须用高亮块展示 `petDesktopUnsupported`（左侧 3px 警告色边 + `bg-layer-2` 底 + `state-warn-primary` 文字），文案明确「暂不支持桌面模式」。
- 曲线样式可调：`flowRainbow`（默认开）、`flowHue`（0–360）、`flowWidth`（1–14 px，默认 6）、`flowOpacity`（35–100%，默认 40）；绘制层读模块级 `flowStyle` 对象，`FlowOverlay` 每次渲染把设置写进去，改完即时生效。这四项属于联动功能，必须与「与 DSH-PET 联动」开关联动禁用：`settings.petLink` 为 false 时整组置灰（`SettingsSliderRow` / `SettingsRow` 的 `disabled`），并在宽度行给出 `flowLocked` 提示。
- 色相行用 `FlowHueRow`：左侧说明、右侧系统调色盘（`<input type="color">`，`hexToHue()` 换算成 0–360 色相）加滑杆，下方 `FlowPreview` 用与真实曲线相同的画法实时预览当前宽度/透明度/色相（彩虹模式画渐变）；`hueToHex()` / `hexToHue()` 必须保持可逆，取样颜色偏差不得超过 1°。
- 落点要**预判但有上限**：按实测速度 `rateRef.cps`（每 120ms 用 `shown` 增量估算，6–600 字/秒）乘 `FLOW_LEAD_MS`（650ms）算出距离后，**必须夹到 1–3 个字宽**（`ahead = clamp(1, 3, round(cps*650/1000))`）。用户明确要求「同一时刻只有最新一根线条领先当前输出 1–3 个字位，其余线条不得比最右边那根更靠右」——超调会被投诉成「线条太靠前」。跨行仍按容器真实布局折回：`getComputedStyle` 取左右 `padding` 与 `line-height`，当前行放不下时先扣本行剩余字数，再按每行字数换算目标行与行内偏移，`y` 用真实行高下移并夹在容器底部。`FLOW_FLIGHT` / `FLOW_DROP` 供 `emit` 的飞行与下落时序使用，必须保持有限数字：曾经 `flight: 300,` 被注释吞掉，`token.flight` 变 `undefined`，`t = elapsed / undefined` 得 `NaN`，整条曲线静默不画。
- UI 颜色只用主题变量 `--dsw-alias-*`；可见文案走 Client locale 服务 `ctx.locale.register(ns, {...})` + `ctx.locale.bind(ns)`，不要硬编码在组件里。
- 设置页的「预览打字机效果」按钮复用 `TypewriterMarkdown` 并传 `fromStart: true`（`useState(fromStart ? 0 : text.length)`，聊天里挂载即全文，预览要的是从头播）；预览的 `link` 固定为 `false`，不能把桌面宠物牵进设置页；示例正文是 `PREVIEW_TEXT` 常量（约 400 字，含标题/段落/加粗/列表/引用/代码块），并且必须传 `streaming: false` + `speedOn: true`（正文一开始就完整，走流式分支会被积压步长瞬间补完），速度用 `settings.speedControl ? settings.speedCps : 40`；按钮每点一次把 `key` 换成新计数以强制重播。
- **对外接口**：`ctx.provide('rainbow-typewriter', flowApi)`，同一页面再挂 `window.__rainbowTypewriter`；方法为 `state()` / `setEnabled()` / `setStartPoint()` / `subscribe()` 与只读 `version: 1`。坐标是视口 CSS px（左上角原点），与 `shell.overlay` 画布一致。`setEnabled(false)` 优先级最高；`setEnabled(true)` 或设置了固定起点都会画线，固定起点不依赖桌宠。改接口只能向后兼容地加方法，不要改已有签名或返回值形状。
- 资源注册必须在 `apply` 内通过 `ctx.effect` / `ctx.on` 完成并返回清理函数；factories 保持无副作用。
- 不在组件外操作 DOM，不替换应用根节点，不向 `document.body` 追加内容；`TreeWalker`/`Range` 只用于测量自己组件内的字形位置。
- 组件抛错会让整条 slot 变空，交付前确认渲染路径安全（`RenderGuard` 兜底为纯文本）。

## 验证要求

- 明说验证到哪一步：安装成功、Host 加载成功、Client 注册成功、slot 渲染成功是四件事，不要用前者推断后者。
- Client 注册成功以 `desktop-next.log` 无 `already has an entry` / `duplicate factory registration` 且页面出现打字机效果为准。
- 只读核对用 `cordis_inspect_list` / `cordis_inspect_query`（`Config.listConfigs` 看 `application: applied`）。
- 元数据（标题、描述、图标、详情页）在中英文下各看一遍再声称完成。
- 没有浏览器控制时不要假装看过画面：只报「语法通过 / 安装通过 / 注册通过」，并说明视觉验证不可用。

## 发布

- 投稿目标仓库是 `awesome-dsh-plugin`，不是 `dsh-market`：在 `data/plugins/<owner>__<repo>.yml` 新增一个条目文件即可，两个 README 由脚本生成，**不要**手改。
- 条目唯一接受**位图**图标（`assets/icon-180.png`）；`icon.svg` 只给 DSH 插件卡片用。
- `package.json` 的 `repository` 必须指回被收录的仓库，否则 npm 包与条目不会关联；条目里**不要**写 `npm:` 字段。
- `description.en` 单行、以句号结尾、不含营销词，且每句话都要能在代码里找到对应实现。
- 投稿前确认：`dsh.bundle.patch` 存在、仓库满 1 天、已加 `dsh-plugin` topic、一个 PR 只加一条。

## 不要做

- 不提交密钥、token、个人路径到 `package.json` 或代码里。
- 不为「看起来更完整」添加未验证的配置项或依赖。
- **不要**用 Windows PowerShell 5.1 的 `Get-Content`/`Set-Content` 批量改这些 UTF-8 文件（默认 GB2312 编码，会把中文写成乱码并吞掉换行）；批量替换用 Node `fs` 读写 `'utf8'`，或直接用编辑工具。
