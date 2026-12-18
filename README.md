# TranSide — 英中双向对照翻译精修工作台

**在线体验地址：[https://transide.vercel.app](https://transide.vercel.app)**

[![Live Demo](https://img.shields.io/badge/Live_Demo-transide.vercel.app-1E5E61?style=flat-square)](https://transide.vercel.app)
[![License: MIT](https://img.shields.io/badge/License-MIT-0F766E?style=flat-square)](./LICENSE)
[![CI](https://github.com/mln2pm1013-ui/TranSide/actions/workflows/ci.yml/badge.svg)](https://github.com/mln2pm1013-ui/TranSide/actions/workflows/ci.yml)
[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fmln2pm1013-ui%2FTranSide&project-name=transide&repository-name=TranSide)

TranSide 是一个基于 **Next.js 16 (App Router) + TypeScript** 构建的开源出版级逐句对齐英中双向对照翻译编辑器。支持 **多模型客定 API（BYOK：Google Gemini / DeepSeek / OpenAI / 阿里百炼 Qwen / OpenRouter）** 与 **服务端统一密钥** 双模式，具备 **中英双向导入与分句、静默草稿自动保存与断点续译、50 步局部补丁撤销/重做（`Undo / Redo`）、智能拆句与合并、专业术语表批量导入与实时正文巡检、三风格同语种改写、双语错字检查** 以及 **双语 / 纯中文 / 纯英文 Word (`.docx`) 导出**。

---

## 一、快速上手（线上多模型客定使用）

1. 直接打开线上站点：**[https://transide.vercel.app](https://transide.vercel.app)**（无需注册、零外网字体阻塞，国内与海外网络均可秒开体验双语排版、中英粘贴/拖拽分句、拆句/撤销与多格式导出）。
2. 点击页面右上角 **「客定 API」** 按钮：
   - **五大厂商一键切换**：内置 **Google Gemini**（可在 [Google AI Studio](https://aistudio.google.com/apikey) 免费免绑卡获取 Key）、**DeepSeek**（`deepseek-chat` / `deepseek-reasoner`）、**OpenAI**（`gpt-4o-mini` / `gpt-4o`）、**阿里百炼 Qwen**（`qwen-plus` / `qwen-max`）与 **OpenRouter**，点击 **「测试连接」** 即可验证。
   - **零信任隐私与安全架构**（详见 [`SECURITY.md`](./SECURITY.md)）：
     - 密钥默认**仅保存在当前标签页内存**（关闭网页即销毁），且绝不写入自动草稿、URL 参数或服务端日志。
     - 生产响应强制启用 `Content-Security-Policy`（`connect-src 'self'`、`frame-ancestors 'none'`）、同源 `Origin` 校验、请求体积上限、滑动窗口限流及官方 HTTPS 网关 SSRF 白名单隔离。
   - **客定领域文风与附加指令**：支持切换 **通用标准 / 学术论文 / 技术文档 / 商务法务 / 人文出版** 五类语体，并附加自定义翻译规则。

---

## 二、核心功能特性

### 1. 真正的双向起稿与多格式 Word 交付闭环
- **中/英双向导入**：顶部 **「上传文件」**（全页面拖拽 `.docx` / UTF-8 `.txt`，内置 15 MB 体积与解压安全保护；旧版 `.doc` 自动提示另存为 `.docx`）与 **「粘贴中 / 英」** 均自动识别源语种与翻译方向（`英文 → 中文` 或 `中文 → 英文`，也可一键翻转），支持 **「清空新建」** 空白双语文稿直接创作。
- **中英文精准分句**：英文妥善处理 `Dr.`、`Prof.`、`e.g.`、`3.14` 与缩写；中文妥善保护全/半角括号 `（）()`、`《》` 内句号与小数/缩写不被误切。
- **分批暂停/续译与静默草稿保护**：长文分批并发翻译支持随时 **「暂停 / 继续翻译」**；编辑过程自动静默保存本地草稿（不含任何 API 密钥），刷新页面后 **0 点击自动恢复**并安全停留在暂停待译态。
- **标题原地重命名与全向导出**：悬停点击工具栏文稿标题即可原地改名；**「导出 ▾」** 支持下载 **双语对照 `.docx`（50%/50% 双栏表格）**、**纯中文 `.docx`**、**纯英文 `.docx`**（自动清洗 PDF 粘贴残留的 XML 非法控制字符）、双语 `.md` / `.txt`，以及一键复制纯中文、纯英文或英中对照全文。

### 2. 精炼克制的单句精修与 50 步局部补丁撤销/重做
- **零位移 4 胶囊单句操作栏**：焦点句右上角仅保留 **`[改写 ▾]` `[拆分]` `[复制]` `[⋯]`** 4 项轻量操作，无 `Tab` 焦点陷阱。
- **零丢字智能拆句与结构微调**：点击 **`[拆分]`**（或快捷键 `Ctrl/⌘ + Shift + S`）支持按光标位置切分，光标在句首/句尾时自动识别句中标点自然切开且对侧译文绝不丢字；**`[⋯]`** 菜单收纳 **在下方插句（`Alt + Enter`）、合并下一句、删除此句**（配备鼠标悬停暂停倒计时的 **`[撤销]`** 提示条）。
- **局部补丁级 `Undo / Redo`**：采用句对/段落块级逆向补丁栈，回滚单句编辑、拆句、整块删除或重命名时**绝不误杀后台正在完成的其他句译文**，且自动联动回滚关联译文。

### 3. 专业术语表批量导入与正文实时巡检
- **Excel / TSV / CSV / JSON 批量导入与 `.tsv` 导出**：支持直接从 Excel 或在线表格复制两列术语一键粘贴导入，或上传术语文件、导出 `.tsv` 备份。
- **词干感知实时巡检**：自动处理正则特殊符号（如 `C++`、`.NET`）与英文单复数词形（如 `thermocouples ↔ thermocouple`），在正文中温和提示未对齐句对，支持单句 **「按术语重译」**、顶部 **「批量重译未对齐句 (N)」**，手改对齐后提示自动消失。

### 4. 双栏并发防乱序、冲突保护、三风格改写与错字检查
- **双侧直接编辑与中文输入法（IME）保护**：停止输入约 `700ms` 自动重译对侧；中文输入法选字期间不提前触发请求、不碎片化撤销历史。
- **严格防乱序与双侧手改冲突保护**：连续修改仅采纳最新请求；翻译未返回前手改另一侧自动保留双边手写内容并提供 **「以英文为准重译 / 以中文为准重译」**。
- **三风格同语种改写与双语错字检查**：支持 **更自然 / 更简洁 / 更正式** 并排对比（取消不改原文，采用后自动同步对侧译文）；**「检查错字」** 波浪线标出英/中疑似拼写与错别字，支持逐项替换或忽略，手改句子后旧纠错标记自动失效。

---

## 三、键盘快捷键一览

| 快捷键 | 功能 |
| --- | --- |
| `Tab` / `Shift + Tab` | 在相邻英/中译格间无陷阱直接切换 |
| `Alt + ↑` / `Alt + ↓` | 跨句同列上下跳转（自动跳过搜索隐藏行） |
| `Alt + Enter` | 在当前句下方插入新空白句对 |
| `Ctrl / ⌘ + Shift + S` | 按光标或句中标点智能拆分当前句对 |
| `Ctrl / ⌘ + Z` | 局部补丁撤销（Undo，最多 50 步） |
| `Ctrl / ⌘ + Shift + Z` 或 `Ctrl + Y` | 重做（Redo） |
| `Ctrl / ⌘ + Shift + F` | 打开并聚焦双语全文搜索与问题句筛选栏 |
| `Ctrl / ⌘ + Enter` | 在粘贴面板中快捷导入并开始对照翻译 |

---

## 四、部署到 Vercel 或本地运行

### 1. 部署到 Vercel
1. 登录 [Vercel](https://vercel.com/new) 导入 GitHub 仓库 `mln2pm1013-ui/TranSide` 点击 **Deploy** 即可上线（访客可直接通过右上角 **「客定 API」** 填入各自密钥使用）。
2. 如需配置站点默认 Gemini 密钥，可在 Vercel 项目 **Settings → Environment Variables** 中添加 `GEMINI_API_KEY`（可选 `GEMINI_MODEL`、`EXTRA_ALLOWED_LLM_HOSTS`）并 Redeploy。

### 2. 本地开发与测试

```bash
npm install
cp .env.example .env.local   # 可选：留空也可通过网页右上角「客定 API」测试

npm run dev                  # 本地开发 (http://localhost:3000)
npm run lint                 # ESLint 检查
npm test                     # Vitest 单元测试
npm run build                # Next.js 生产构建
npm run test:e2e             # Playwright 跨平台端到端测试
```

---

## 五、开源协议与贡献

本项目基于 **[MIT License](./LICENSE)** 开源。欢迎阅读 [`CONTRIBUTING.md`](./CONTRIBUTING.md) 提交 Issue 或 Pull Request；安全相关反馈请参阅 [`SECURITY.md`](./SECURITY.md)。
