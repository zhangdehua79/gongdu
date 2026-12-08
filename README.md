# 共读 · 与 AI 一起读（Gongdu）

> **如果 AI 真正融入阅读，它不应该是一个冷冰冰的侧边问答框，而应该像一个安静坐在对面的真人书友——跟着你一起读、看得懂你的情绪与留白、适时在书边写几句眉批，并且越读越懂你。**

**共读（Gongdu）** 是一个面向深度阅读体验的开源 AI 伴读 Web 原型（MIT 开源）。

- **在线体验**：https://read.zhangdehua.cn
- **开源仓库**：https://github.com/zhangdehua79/gongdu

---

## 为什么做这个原型？

目前大多数「AI + 阅读器」的做法仍然停留在两个套路：
1. **一键总结全文**：替你读完书，却也替你跳过了思考与咀嚼的过程；
2. **侧边开个聊天框**：把读者从书页里拽出来，像对着工具提工单，读完后所有零散想法依然沉淀不下来。

**共读想验证另一种交互范式**：读者照常读书、随手划线、顺手记两句想法——其余的事全部在阅读心流内静默发生：
- **AI 会读**：结合当前句子的前后原文、本书体裁与你之前的阅读脉络理解你的想法；
- **AI 会写，也懂留白**：不弹窗打断阅读，纯打卡自动留白不打扰，随口吐槽轻接一梗，只有认真提问或出现逻辑偏差时才展开批注，结果**原地回流到划线下方**；
- **AI 会形成记忆**：在后台把你读一本书过程中的理解深化、待解悬念与观点反转默默沉淀成可溯源的长期记忆，下次聊起时自然接梗，平时完全隐身。

---

## 核心交互设计原则

为了让产品保持“独立书房 + 纸质书感”的克制气质，整个原型严格遵守 6 条交互约束：

| 原则 | 具体落地 |
| --- | --- |
| **渐进披露** | 主界面只保留阅读与书边笔记，不塞复杂控制台；阅读记忆档案藏在「书籍设置 → 阅读记忆」深层，余额仅在归零时才温和提示 |
| **懂分寸与留白** | 默认拒绝“逢言必回、强行拔高写小作文”，AI 必须先判断语境再决定是否开口以及说多长 |
| **内容就地呈现** | AI 对单条划线的眉批直接回流到正文划线气泡与笔记卡片下方，点击即可就地续聊，不做远程编号对照 |
| **尊重表达权** | 点击「接着聊聊这条」只带入上下文并聚焦输入框，绝不替用户自动发送预设话术 |
| **隐式草稿 + 显式留档** | 随手开的讨论不污染历史记录；仅在用户点「保存」或告知 AI 保存时，才自动命名入库并沉淀记忆 |
| **实时流式 + 无感降级** | 所有对话均通过 SSE 逐字流式输出；后台心智推理受严格超时保护，超时静默降级，绝不阻塞首字响应 |

---

## 三大核心机制拆解

### 1. 静默书边眉批与「先想再说」留白决策

实现位于 [`server/index.ts`](server/index.ts) 的 `maybeGenerateSilentMarginNote`：

当读者划词并写下想法后，请求立即保存返回、绝不阻塞阅读；后台异步拉取**该句附近原文窗口 + 近期阅读注意力 + 本书活跃记忆索引**，要求模型**先输出 `mind` 内心戏，再输出是否回复（`shouldReply`）与眉批正文**：

| 读者此刻意图（`mind.userVibe`） | 默认「留白克制（`selective`）」策略 |
| --- | --- |
| **打卡留痕 / 无信息量随手记**（如“先睡了”“打卡”） | `shouldReply: false`，直接**留白不打扰** |
| **随口吐槽 / 情绪共鸣**（如“哈哈哈神人”） | 只悄悄贴回一个表情（如 `😂`）或 5–15 字俏皮接话，**严禁过度解读或硬拔高度** |
| **自然呼应前文记忆 `[M#]`** | 顺势点破前文呼应（如“你前面也吐槽过他这点”），绝不生硬报记忆编号 |
| **认真发问 / 观点交锋 / 逻辑盲区** | 展开清晰拆解与追问；仅在社科/理论书确实存在概念偏差时给出客观判断 |

用户也可以在单书设置中按偏好切换「懂分寸留白（默认）」或「条条都回应（`every`）」。

---

### 2. MindMem 双引擎隐身阅读记忆

实现位于 [`server/memory.ts`](server/memory.ts)。为了避免传统长上下文总结“越堆越乱、抓不住重点、回捞不到原话”，共读设计了**后台睡眠巩固 + 对话前极速直觉**双引擎：

```mermaid
flowchart LR
    A["读者划词 / 写想法 / 换章 / 讨论"] --> B["阅读信号计数 pending_signals"]
    B -->|"水位线 >= 5 或换章（3分钟冷却 + 余额保护）"| C["Engine 1：后台睡眠巩固（Delta-Only 增量演化）"]
    C --> D[("book_memories：原子记忆 + 原文锚点")]
    C -->|"每 3 次巩固级联"| E[("users.reading_profile：跨书读者画像")]

    F["用户发起实时讨论 / 续聊"] --> G["Engine 2：对话前心智直觉（2.5s 硬超时）"]
    D -.->|"活跃记忆索引（>= 3 条触发）"| G
    G -->|"<1ms 回捞原句 / 想法 / 旧聊"| H["流式主模型 SSE 回复"]
    E -.-> H
```

- **Engine 1：后台睡眠期记忆巩固（Sleep-Time Consolidation）**
  - **增量触发（Delta-Only）**：仅扫描上次巩固水位线之后的新阅读痕迹，带 3 分钟冷却期与余额保护（共享池低于 `¥0.05` 自动暂停后台任务，防止悄悄耗光余额）。
  - **原子记忆演化（`book_memories`）**：区分 6 种记忆类型——`insight`（核心感悟）、`shift`（认知反转）、`open_question`（待解悬念）、`weak_point`（待巩固盲区）、`mastered`（已掌握）、`rapport`（本书共读默契）。
  - **真正“会变化”的记忆**：不是只增不减的笔记堆砌，而是支持对已有记忆执行 **`reinforce`（去重强化）**、**`resolve`（解惑归档）** 与 **`shift`（观点反转，保留 `旧观点 → 新观点` 演化轨迹）**；每条记忆绑定 `source_note_id` 与原文摘抄锚点，超过 32 条自动软淘汰低频旧记忆。
  - **跨书滚动画像（`reading_profile`）**：每 3 次巩固级联检查一次，把能跨书迁移的长期母题、思维习惯与交流偏好融合成不超过 280 字的覆盖式精炼画像。
- **Engine 2：对话前 0.5 秒心智直觉（Pre-Call Mind Reasoner）**
  - 当本书活跃记忆 ≥ 3 条时，在流式对话主回复前运行一次极简判断（`maxTokens: 170`，**`2.5s` 硬超时保护**，超时无感降级）。
  - 输出此刻语气直觉（`userVibe`）、回应分寸建议（`toneHint`）与最多 2 条有暗线呼应的记忆编号，随后 **<1ms 从 SQLite 回捞用户第 X 章的原句、当时想法与旧对话片段**，让主模型像老友一样自然顺口带出。
- **心智可观测性（`ai_mind_logs`）**
  - 每次静默眉批的留白/回复理由、睡眠巩固演化结果、对话前直觉回捞与耗时都会写入可观测日志（循环保留最近 80 条），便于站长/研发直接复盘调优 Prompt。

---

### 3. 体裁自适应防剧透 × 独立书房阅读器 × 生态融合

- **体裁自动识别 & 严格防剧透**：读小说/文学作品时自动禁掉“老师考卷腔”，专注人物心理暗线、双线叙事与细节伏笔并**严禁剧透后文**；读社科/理论/教材时保持客观犀利、直指逻辑盲区。
- **跨书「聊聊」**：基于全书架阅读记忆与跨书画像，把不同书中的思考、人物与观点串联成漫谈。
- **独立书房阅读器**：
  - 暖纸（`#faf8f5`）/ 亮白 / 深色三套克制主题，正文清晰无衬线体 + 标题/引用书卷衬线体；
  - 左右 CSS 多列翻页（100ms + rAF 合并重排调度、图片懒加载 + `#w=&h=` 宽高比占位防抖动）与上下滚动双模式；
  - 跨设备段落锚定阅读进度与单书唯一书签，支持 `EPUB` / `PDF` / `TXT` / `Markdown` 上传与全书关键词搜索；
  - 章节级容错划线定位（[`src/utils/highlightMatch.ts`](src/utils/highlightMatch.ts)），兼容跨段、引用块与标点差异，防止短句落款误伤全章人名。
- **微信读书生态对接（可选）**：
  - 支持绑定微信读书官方个人 API Key（`wrk-xxxx`），自动同步个人划线与本章书友热门划线（服务端按章缓存、正文以极轻虚线呈现，支持「带书友观点问 AI」，也可在 `Aa` 外观设置中一键隐藏）。

---

## 核心代码导览

如果你想快速查看核心实现，可以直接从这几个文件切入：

| 模块 | 文件路径 | 说明 |
| --- | --- | --- |
| **MindMem 双引擎记忆** | [`server/memory.ts`](server/memory.ts) | 睡眠期增量巩固、原子记忆演化（add/reinforce/resolve/shift）、0.5s 对话前直觉回捞、跨书画像、心智日志 |
| **静默眉批与业务 API** | [`server/index.ts`](server/index.ts) | `maybeGenerateSilentMarginNote`、整章审阅、流式共读、微信读书同步与缓存、鉴权与额度 |
| **AI 提示词与账单计费** | [`server/ai.ts`](server/ai.ts) | OpenAI 兼容流式封装、体裁自适应系统提示词组装、按真实 Token 实时扣减余额 |
| **电子书解析与资源提取** | [`server/bookParser.ts`](server/bookParser.ts) | EPUB/PDF/TXT/MD 解析、封面与插图提取（附尺寸锚点）、书名/正文归一化 |
| **阅读器与正文内联渲染** | [`src/components/PaginatedReader.tsx`](src/components/PaginatedReader.tsx)<br>[`src/components/HighlightText.tsx`](src/components/HighlightText.tsx) | 多列翻页重排调度、自己划线与书友热门划线内联渲染、就地眉批气泡 |
| **划线定位与阅读进度** | [`src/utils/highlightMatch.ts`](src/utils/highlightMatch.ts)<br>[`src/utils/readingPosition.ts`](src/utils/readingPosition.ts) | 章节级容错匹配算法、本地/服务端进度冲突裁决与翻页恢复 |
| **主阅读工作台** | [`src/components/Workbench.tsx`](src/components/Workbench.tsx) | 桌面双栏 + 专注阅读折叠、移动端三 Tab、就地续聊、整章审阅与草稿保存 |
| **内置样书幂等入架** | [`server/builtinBooks.ts`](server/builtinBooks.ts) | 可选默认书目加载与按用户幂等分发（私有未发表书稿通过 `.gitignore` 排除） |
| **自动化测试** | [`tests/unit.test.ts`](tests/unit.test.ts)<br>[`tests/integration.test.ts`](tests/integration.test.ts) | Node 原生单测与真实服务集成测试（覆盖记忆演化、划线定位、进度同步、内置书同步、缓存头与完整 HTTP 流程） |

---

## 技术栈

- **前端**：React 19 + TypeScript + Vite 6 + Tailwind CSS v4
- **后端**：Express + TypeScript + Node 24 内置 `node:sqlite`（零外部数据库依赖）
- **模型兼容**：任意 OpenAI 兼容接口（DeepSeek / OpenAI / Kimi / Gemini OpenAI 兼容等），支持站长共享池按 Token 计费或用户自带 Key
- **部署**：Docker Compose + Caddy 2（基于 `SITE_DOMAIN` 自动 HTTPS、非 SSE 路由 `zstd`/`gzip` 压缩、`*-stream` SSE 精准直出）
- **测试**：Node 内置 `node:test` + `node:assert`（零额外测试框架依赖）

---

## 本地开发

需要 **Node.js 24+**（使用内置 `node:sqlite`）。

```bash
cp .env.example .env
# 按需编辑 .env，配置 SESSION_SECRET、AI_API_KEY、INVITE_CODES、WEREAD_API_KEY 等
npm install
npm run dev:all
```

- 前端：`http://localhost:5173`
- 后端：`http://localhost:3001`

### 可选：预置默认书目

若希望给新注册用户自动发放默认示例书目，可将符合结构的 `.json` 电子书与封面放入 `server/builtinBooks/`（格式说明见 [`server/builtinBooks/README.md`](server/builtinBooks/README.md)）；目录为空时服务会静默跳过。

### 常用命令

```bash
npm run typecheck   # TypeScript 类型检查
npm run build       # 前端生产构建
npm test            # 运行单元测试 + 真实进程集成测试（独立临时 SQLite，不碰 data/app.db）
```

---

## 生产部署（Docker + Caddy）

1. 复制 `.env.example` 为 `.env`，修改 `SITE_DOMAIN` 为你的实际域名，并设置随机 `SESSION_SECRET` 与模型配置。
2. 启动服务（Caddy 会自动申请 HTTPS 证书，并对 `*-stream` SSE 路由关闭缓冲）：

```bash
docker compose up -d --build
```

Windows 远程一键部署脚本见 [`deploy.ps1`](deploy.ps1)（通过本地 `.env.deploy` 或环境变量注入 `DEPLOY_HOST` 与 `SITE_DOMAIN`，不向仓库写入任何服务器信息）。

---

## License

[MIT](LICENSE)
