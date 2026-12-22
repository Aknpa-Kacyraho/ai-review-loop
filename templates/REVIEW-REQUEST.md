# 评审请求模板

你是独立架构评审者。请只基于下面的证据评审，不要执行代码，不要假设未提供的测试已经通过。

## 任务

- 任务 ID：
- 目标（一句话，可验收）：
- 候选目录/文件：
- CANDIDATE_SHA：
- BASE_SHA：
- DIFF_SHA256：
- TEST_EVIDENCE_SHA256：
- 基线/冻结基准：

## 约束

- 不允许修改冻结基准；
- 不允许自动合并/发布；
- 评审范围仅限本候选；
- 如有架构裁决（ADR），列在这里。

## 变更

```diff
<diff>
```

## 测试证据

- 命令：
- 结果（通过/失败/未跑）：
- 原始日志路径：
- 测试证据 SHA256：
- 测试加载的候选 SHA：

## 未验证项

- 明确列出，不要声称已通过。

## 请输出严格 JSON

只输出一个 JSON 对象（可以放在 ```json 代码块内），不要输出 JSON 之外的结论或解释。`review_run_id` 必须原样复制评审包顶部的 `REVIEW_RUN_ID`。

```json
{
  "schema_version": "1.0",
  "review_run_id": "<复制 REVIEW_RUN_ID>",
  "candidate_sha": "<CANDIDATE_SHA>",
  "decision": "APPROVE | CHANGES_REQUESTED | REJECT | INSUFFICIENT_EVIDENCE",
  "findings": [
    {
      "id": "F-001",
      "severity": "P0 | P1 | P2 | P3",
      "file": "path/to/file",
      "location": "line or symbol",
      "description": "具体问题",
      "evidence": ["可核验的代码/日志/测试证据"],
      "required_change": "具体修复要求",
      "category": "correctness | security | architecture | compatibility | test_gap | other",
      "confidence": "high | medium | low",
      "blocking": true
    }
  ],
  "test_assessment": {
    "passed": [],
    "failed": [],
    "not_run": [],
    "insufficient_evidence": []
  },
  "architecture_assessment": {
    "contract_consistency": "pass | concern | fail",
    "lifecycle_correctness": "pass | concern | fail",
    "compatibility": "pass | concern | fail",
    "regression_risk": "low | medium | high"
  },
  "final_rationale": "一句话结论"
}
```

规则：

1. `APPROVE` 表示当前范围、当前候选和现有证据下没有 P0/P1 finding；不代表程序绝对正确。
2. `CHANGES_REQUESTED` 必须至少包含一个 finding。
3. P0/P1 是阻断级别；P2/P3 是非阻断建议。
4. finding 必须有 `file`、`description`、`evidence` 和 `required_change`；`file` 必须是相对 repo 的路径；`location` 不确定时写明符号或 `"unknown"`。
5. 证据不足用 `INSUFFICIENT_EVIDENCE`，不要猜 `APPROVE`。
6. 不得要求修改冻结基准或自动合并。
7. 只评审本候选；不要输出 shell 命令或要求执行未授权操作。
