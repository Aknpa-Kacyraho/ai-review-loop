# Changelog

## 0.1.2 — 2026-12-25

- 固定对话发送未被接受（Enter 与发送按钮均未产生本轮 user turn）但 composer 仍完整保留 `PACKET_END` 草稿时，自动新建对话重试一次并记录 `CONVERSATION_SEND_BLOCKED` / `SEND_BLOCKED_DETECTED`，不再只依赖页面上限提示；草稿缺失或 composer 已清空时仍失败关闭、不重发。
- 发送按钮兜底支持 `data-testid="send-button"` / `composer-send-button` 与中英文 aria-label，并只点击可见且可用的按钮。
- 扩充中英文上下文已满/对话已满文案检测，收紧 `is full` 匹配避免普通文本误判。
- 运行中约每 750ms 写入 `review-progress.json`（当前状态与最近 60 条 `state_history`），便于实时排查发送或等待卡在哪一步。
- `chatgpt-review.js` 与 `chatgpt-review-attach.js` 同步上述改动。

## 0.1.1 — 2026-12-24

- 固定对话已归档时直接新建对话继续，并在 `review-run.json` 记录 `CONVERSATION_ARCHIVED`；不取消归档、不修改原对话，也不再等待 composer 超时或按加载失败回退。

## 0.1.0 — 2026-12-22

- 初始公开发布：ChatGPT 网页独立评审闭环、JSON 评审协议、finding 核验、新鲜度检查与历史记录。
- 默认复用固定 ChatGPT 对话：首次运行自动新建并保存 `%TEMP%\review-conversation.json`，后续轮次继续在同一对话发送。
- 固定对话不可用（重定向、无法加载、composer 缺失）时自动新建对话并记录 fallback 原因。
- 上下文已满时自动新建对话：支持打开时检测、发送前检测、发送后确认未发出时重试、助手只返回上限提示时重试；新对话仍满或发送状态不明时返回 `CONTEXT_LIMIT_REACHED`。
- 附件入口在上下文满切换新对话后重新上传附件。
- 捕获 `browse` 的 `page.close()` 异常，避免评审完成后误报失败。
- 上下文满检测排除侧边栏、顶栏、composer 和历史 exchange 中的评审文本，避免误判；`review-conversation.json` 损坏时返回 `CONVERSATION_RECORD_INVALID`。
- 仅允许 `assistant_notice` 或确认消息未发出时自动重试；等待期间才出现上限提示时不自动重发。
- 示例 `browse execute` 超时提高到 900000ms，覆盖一次上下文满重试。
