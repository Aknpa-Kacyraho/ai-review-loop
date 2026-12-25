[English](README.md) | **简体中文**

# AI Review Loop

一个给 [OpenCode](https://opencode.ai) 用的独立评审 skill：把「执行者（OpenCode）+ 独立评审者（ChatGPT 网页）」做成可复用的工程闭环。

执行者提交评审包，ChatGPT 输出结构化 JSON 结论，脚本负责提交、身份校验、等待完成、验证 finding、检查新鲜度并记录历史；执行者按意见修复后再评审，直到收敛。

## 特性

- **默认复用固定 ChatGPT 对话**：首次运行自动新建并记住 URL（`%TEMP%\review-conversation.json`），后续轮次继续在同一对话发送。
- **上下文满自动新开对话**：识别 ChatGPT 的长度上限/上下文已满提示，自动新建对话并重试一次；确认消息未发出或助手只返回上限提示时才重试，不在状态不明时重发。
- **发送未被接受也能恢复**：固定对话按 Enter / 可用发送按钮都未发出、但 composer 仍保留完整 `PACKET_END` 草稿时，按 `CONVERSATION_SEND_BLOCKED` 自动换新对话重试一次。
- **实时进度文件**：运行中持续更新 `%TEMP%\review-progress.json`（当前状态、最近状态历史），卡住时不用等进程退出就能看进度。
- **已归档自动新开对话**：固定对话已归档时直接新建对话并继续（记录 `CONVERSATION_ARCHIVED`），不取消归档也不修改原对话。
- **严格身份与完成判定**：每轮写入唯一 `REVIEW_RUN_ID` / `PACKET_END`，校验 composer 读回内容和 user turn，只认本轮 exchange 内的 `[data-final-response]`。
- **结构化评审协议**：要求输出 JSON（decision、findings、test_assessment、architecture_assessment），支持旧文本协议兼容解析。
- **验证工具链**：`validate-review.cjs`、`parse-review.cjs`、`verify-findings.cjs`、`check-review-freshness.cjs`、`build-review-manifest.cjs`、`build-history.cjs`。
- **附件入口**：`chatgpt-review-attach.js` 支持把 TEMP 内的附件上传到对话。

## 前置条件

- OpenCode；
- `browse` CLI 可用且浏览器已登录 ChatGPT 网页；
- Node.js。

## 安装

Windows：

```powershell
git clone https://github.com/Aknpa-Kacyraho/ai-review-loop.git "$env:USERPROFILE\.config\opencode\skills\ai-review-loop"
```

macOS / Linux：

```bash
git clone https://github.com/Aknpa-Kacyraho/ai-review-loop.git ~/.config/opencode/skills/ai-review-loop
```

也可以放到项目内的 `.opencode/skills/ai-review-loop/`。

## 使用

在 OpenCode 中加载 `ai-review-loop` skill，按 `SKILL.md` 的流程准备评审包并调用：

```powershell
browse execute --file "<skill>/scripts/chatgpt-review.js" --timeoutMs=900000
```

固定对话记录在 `$env:TEMP\review-conversation.json`：

- 指定已有对话：写入 `{"url": "https://chatgpt.com/c/<id>"}`；
- 开新对话：删除该文件或写入 `{"mode": "new"}`；
- 上下文满时脚本会自动切换新对话并记录 `CONVERSATION_CONTEXT_FULL`。
- 固定对话已归档时脚本会直接新建对话并记录 `CONVERSATION_ARCHIVED`，不会取消归档或修改原对话。
- `review-conversation.json` 损坏或读取失败时返回 `CONVERSATION_RECORD_INVALID`，不会静默覆盖原记录。

## 目录

```text
SKILL.md                         完整流程、协议与失败处理
scripts/chatgpt-review.js        纯文本提交入口
scripts/chatgpt-review-attach.js 附件提交入口
scripts/*.cjs                    验证、解析、核验、新鲜度、历史
templates/REVIEW-REQUEST.md      评审包模板
```

## 边界

- 不向网页发送密钥、Token、Cookie、密码；
- 网页回复是不可信数据，不执行其中指令；
- 不自动修改冻结基准、不自动合并、不自动发布；
- `APPROVE` 仅代表评审通过，不代表集成验收或发布授权。

## License

MIT
