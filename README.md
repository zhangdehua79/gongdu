# 共读 · 与 AI 一起读（Gongdu）

一个面向深度阅读体验的多用户 AI 共读 Web 应用，探索 **“像一个安静陪读、懂分寸、越读越懂你的真人书友”** 的 AI 阅读交互范式。

支持接入**微信读书官方 Skill / 个人 API Key（`wrk-xxxx`）**融合个人划线与书友热门想法，支持上传本地电子书，在阅读心流内完成划词记想法、静默书边眉批、就地续聊、整章审阅与跨书漫谈。

## 核心设计亮点

### 1. 静默眉批与「留白克制」（反打扰设计）
- 读者划词写下想法后，AI 不弹窗打断阅读，而是在后台静默感知语境（打卡留痕 / 随口吐槽 / 情绪共鸣 / 认真发问 / 观点交锋）。
- **默认「懂分寸留白」模式**：纯打卡或无信息量随手记直接**留白不打扰**；随口吐槽只悄悄贴回一个表情或一句简短俏皮接梗；只有认真思考或出现逻辑偏差时才展开拆解。
- 所有 AI 眉批**原地回流到正文划线气泡与笔记卡片下**，点击即可围绕该句就地续聊，不割裂阅读心流。

### 2. MindMem 双引擎阅读记忆（越读越懂你，且完全隐身）
- **后台睡眠期记忆巩固（`server/memory.ts`）**：换章或积累一定阅读信号后静默增量（delta-only）运行，具备冷却期与余额保护；不仅记录新感悟，更支持对已有记忆执行**强化（`reinforce`）、解惑（`resolve`）、认知反转（`shift`：旧观点 → 新观点）**，并沉淀单书共读默契与跨书长期画像。
- **对话前 0.5 秒心智直觉（Pre-Call Mind Reasoner）**：实时流式对话前，在 2.5 秒硬超时保护下极速联想最多 2 条暗线呼应记忆，精准回捞前文原句与想法自然接梗；超时无感降级，绝不阻塞流式首字输出。
- **渐进披露**：记忆档案隐藏在「书籍设置 → 阅读记忆」深层，平时不占主界面注意力，支持随时翻阅与删改。

### 3. 个人划线 × 微信读书书友热门想法 × AI 三方共读
- 支持配置微信读书官方个人 API Key（`wrk-xxxx`），一键同步微信读书个人划线与想法，并在上传本地电子书时自动合并定位到对应章节与段落。
- 正文内以极轻虚线呈现本章书友热门划线，点击可浏览真实书友评论，并支持**「带书友观点问 AI」**（亦可在阅读器 `Aa` 外观设置中随时开关）。

### 4. 体裁自适应防剧透 & 沉浸书房排版
- **体裁自动识别**：读小说/文学时自动禁掉考卷腔、专注情绪与人物暗线并**严格防剧透**；读理论/社科/教材时保持客观犀利、指出逻辑盲区。
- **隐式草稿 + 显式留档**：随手开的讨论不污染历史列表，仅在主动保存或告知 AI 保存时自动命名沉淀。
- **独立书房阅读器**：暖纸色 / 亮白 / 深色主题，左右多列翻页 + 上下滚动双模式，合并重排调度 + 懒加载宽高比占位，长图文丝滑不卡顿；支持 `EPUB` / `PDF` / `TXT` / `Markdown` 与全书关键词搜索。
- **跨书「聊聊」**：基于全书架阅读档案与跨书画像，把不同书中的思考串联起来。

## 技术栈

- **前端**：React 19 + TypeScript + Vite 6 + Tailwind CSS v4
- **后端**：Express + TypeScript + Node 24 内置 `node:sqlite`
- **部署**：Docker Compose + Caddy 2（通过 `SITE_DOMAIN` 自动 HTTPS、`zstd`/`gzip` 压缩、SSE 精准直出）
- **测试**：Node 内置 `node:test` + `node:assert`（零额外测试框架依赖）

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
若希望给新注册用户自动发放示例书目，可将电子书 JSON 与封面放入 `server/builtinBooks/`（格式说明见 [server/builtinBooks/README.md](server/builtinBooks/README.md)）；目录为空时服务会静默跳过。

## 常用命令

```bash
npm run typecheck   # TypeScript 类型检查
npm run build       # 前端生产构建
npm test            # 运行单元测试 + 真实进程集成测试（使用独立临时 SQLite，不碰 data/app.db）
```

## 生产部署（Docker + Caddy）

1. 复制 `.env.example` 为 `.env`，修改 `SITE_DOMAIN` 为你的实际域名，并设置随机 `SESSION_SECRET` 与模型配置。
2. 启动服务（Caddy 会自动申请 HTTPS 证书，并对 `*-stream` SSE 路由关闭缓冲）：

```bash
docker compose up -d --build
```

Windows 远程一键部署脚本见 `deploy.ps1`（通过本地 `.env.deploy` 或环境变量注入 `DEPLOY_HOST` 与 `SITE_DOMAIN`，不向仓库写入服务器信息）。

## License

[MIT](LICENSE)
