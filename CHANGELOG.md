# Changelog

## 0.1.0 — 2026-12-22

- 初始公开发布：ChatGPT 网页独立评审闭环、JSON 评审协议、finding 核验、新鲜度检查与历史记录。
- 默认复用固定 ChatGPT 对话：首次运行自动新建并保存 `%TEMP%\review-conversation.json`，后续轮次继续在同一对话发送。
- 固定对话不可用（重定向、无法加载、composer 缺失）时自动新建对话并记录 fallback 原因。
- 上下文已满时自动新建对话：支持打开时检测、发送前检测、发送后确认未发出时重试、助手只返回上限提示时重试；新对话仍满或发送状态不明时返回 `CONTEXT_LIMIT_REACHED`。
- 附件入口在上下文满切换新对话后重新上传附件。
- 捕获 `browse` 的 `page.close()` 异常，避免评审完成后误报失败。
