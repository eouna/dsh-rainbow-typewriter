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

## 安装

在 DSH 里安装本地目录（开发时推荐）：

- 插件管理里选「添加插件」，选这个文件夹；或由 agent 调用 `plugin_manager install_bundle`，`target` 为 `D:\personal\DSH-Plugin` 的绝对路径。
- 安装指的是**目录链接**：之后改代码不需要重复安装，刷新页面（或重启桌面端）即可加载新版本。

发布到别处后，其他人用同样的「添加插件」入口安装打包好的目录即可。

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
| 粒子数量 | 3 个/字 | 1–20；数量越多画布自动外扩（最多 140px），避免边缘粒子被裁掉 |
| 彩虹文字 | 关 | 正文静态多色渐变，代码与代码块保持原样 |
| 限制输出速度 | 关 | 开启后按下方速度逐字播放，流结束也走完 |
| 速度 | 24 字/秒 | 4–200，仅在限速开启时可见 |
| 渲染思考过程 | 开 | 关闭后「思考过程」整块隐藏 |
| 与 DSH-PET 联动 | 自动 | 装了 dsh-pet、且没有手动关过时自动打开；未装则置灰 |
| 线条宽度 / 不透明度 | 6px / 85% | 1–14px、35–100%；线条整组随联动开关置灰 |
| 彩虹线条 | 开 | 关掉后用单色，颜色取下方色相 |
| 线条颜色（色相） | 200° | 系统调色盘 + 滑杆，下方实时预览当前线型 |
| 恢复默认设置 | — | 一键回到上表默认值，并允许「与 DSH-PET 联动」再次自动打开 |

点「停止生成」后，正在播放的打字机立即给出全文并停止，限速模式也不会继续把积压的字走完；粒子与传输线条同时收尾。

## 原理与扩展点

- **插槽**：DSH 的聊天正文没有可包裹的插槽，所以本插件替换 `conversation.chat.node` 的 `assistant-step` 渲染器（`priority: -100`，内置是 0，keyed 槽数值最低者渲染）。这意味着内置的助手气泡渲染会被本插件接管；渲染失败时 `RenderGuard` 兜底为纯文本，不会白屏。
- **不加载 Harness 包**：Markdown（标题/列表/引用/围栏代码/表格/行内强调/链接）由 `client.js` 自带实现，复制自官方原语的标记与行为，只为满足「客户端插件不得 require Harness 包」的约束。
- **宠物联动**：只走公开面——`ctx.get('petApi7340')` 读位置（`pose(id)` 归一化坐标），`POST /dsh-pet-7340/work-status`（`working`）切动作、`DELETE` 复位；宠物没有安装或探测失败时整组设置安静降级。
- **全屏传输层**：挂在 `shell.overlay` 上，避免被消息容器的裁剪或变换限制。落点不是「当前字」，而是按实测吐字速度预判后**夹在 1–3 个字位**：同一时刻只有最新一根线条领先当前输出，更早的线条都落在已输出文字之内；跨行时按容器真实的 `padding` 与 `line-height` 折回目标行。

## 发布到其他 DSH 之前

1. **版本契约**：插槽与 `ChatNodeKind` 以 DSH `0.2.2-rc.5` 实测为准；更高版本若改了 `assistant-step` 的数据结构，`RenderGuard` 会降级为纯文本。建议在 `package.json` 补 `engines.dsh` 范围并在说明里写清验证版本。
2. **接管内置渲染**：发布说明里要明确「会替换内置助手气泡渲染」，自绘范围不包含内置的工具调用视图与图片画廊交互；与同样注册 `assistant-step` 的插件会在同优先级上冲突。
3. **可选依赖**：宠物联动的服务名与 HTTP 路由属于 `dsh-pet` 的内部约定，升级可能失效；失效时只是联动不可用。
4. **命名**：包名 `rainbow-typewriter` 未加 scope，发布到公共 npm 前确认未被占用；`cordis.patch.yml` 的 `id` 必须等于包名。
5. 无构建、无 `postinstall`、无外部网络请求；所有偏好只写本机 `localStorage`。

## 发布到 dsh-market

`dshmarket` 只是市场客户端，插件目录来自 **awesome-dsh-plugin** 仓库。所以「发布到 dsh-market」的实际动作是：给 awesome-dsh-plugin 提一个**只新增一个 YAML 文件**的 PR，合并后站点与市场自动读取（通常一天内）。**不要**向 `dsh-market` 仓库提插件条目。

本仓库已备好全部投稿材料：

| 文件 | 用途 |
| --- | --- |
| `package.json` | 已去掉 `private`，补 `repository` / `homepage` / `bugs` / `license` / `keywords`（`repository` 必须指回被收录的仓库，否则 npm 包不会和条目关联） |
| `LICENSE` | MIT |
| `assets/icon-180.png` | 180×180 位图，商店卡片图标（条目只收 png/jpg/jpeg/webp，SVG 会被拒） |
| `assets/screenshot-1.png` | 商店截图；`screenshots.json` 声明路径，市场优先用它，缺失才回退到从 README 抽取 |
| `publish/entry.yml` | 要提交的条目内容，复制成 `data/plugins/eouna__dsh-rainbow-typewriter.yml` |
| `publish/PR.md` | PR 正文与自查清单 |

步骤：

1. 新建公开仓库 `eouna/dsh-rainbow-typewriter`，把本目录推到根目录；
2. 给仓库加 `dsh-plugin` topic；
3. 仓库创建**满 1 天**后再投稿（未满时 CI 会自动重跑，不用重新提 PR）；
4. 可选：`npm publish`（包名 `rainbow-typewriter` 目前未被占用）。发布后确认 `registry.npmjs.org/rainbow-typewriter` 的 `dist-tags.latest` 等于该版本、且 `dist.tarball` 可下载；国内镜像可能仍以 `0.0.0-stage` 占位，可 `curl -X PUT https://registry.npmmirror.com/rainbow-typewriter/sync` 后等几分钟；
5. fork `awesome-dsh-plugin`，把 `publish/entry.yml` 存为 `data/plugins/eouna__dsh-rainbow-typewriter.yml`，提 PR（只这一个文件，正文用 `publish/PR.md`）；
6. 合并后自动重建，通常一天内出现在市场；被要求修改时维护者会打 `held: author`，把修复推到同一分支并留一条说明即可。

投稿时注意：

- `description.en` 必填、单行、以句号结尾；含 `: ` 时必须加引号（本条目用的中文全角标点，无需引号）。
- **不要**手改 awesome-dsh-plugin 里的两个 README，它们由 `data/plugins/*.yml` 生成；更新条目只改自己的 YAML。
- 条目里**不要**写 `npm:` 字段（会被校验拒绝，npm 映射从 registry 自动采集）。
- 描述必须与代码一致，不要写最高级或营销词；当前分类是 `ui`（不是 `theme`，那里会进「主题」Tab）。
- 截图目前是按实际渲染效果绘制的示意图（本会话没有浏览器控制，无法截真图）；能截到真实界面后替换 `assets/screenshot-1.png` 即可，下次构建自动生效。

## 开发

- 改 `client.js` 后在页面里刷新即可加载（本地目录是链接安装）；Host 半边改动需重启 DSH。
- 日志：`C:\Users\<用户>\.dsh\logs\desktop-next.log`，搜 `[rainbow-typewriter]` 可看到启动、宠物探测、接管失败等记录。
- 注册状态可用 `cordis_inspect_query` 的 `Config.listConfigs` 核对（看 `application: applied`）；keyed 槽注册失败会在日志里出现 `already has an entry for key "assistant-step"`。
- 约束与验证清单见 [AGENTS.md](AGENTS.md)。
