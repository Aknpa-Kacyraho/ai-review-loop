// 显式附件入口：必须提供 review-attachments.json。
// 核心身份/完成判定逻辑与 chatgpt-review.js 保持一致；修改时请同步两个文件。
const packet = await files.read("review-packet.md", "utf8");

const STARTED_AT = new Date().toISOString();
const stateHistory = [];
let lastProgressWriteAt = 0;
let runId = "";
let exchangeKey = "";
let packetSha256 = "";
let taggedPacketSha256 = "";
let taggedPacket = "";
let packetVerified = false;
let sendMethod = "";
let sendAttempts = 0;
let userMessageConfirmed = false;
let baseline = null;
let lastSample = null;
let conversationMode = "";
let conversationUrl = "";
let conversationId = "";
let conversationFallbackReason = "";
let conversationRecordSaved = false;
let newChatButton = "";

async function writeProgressSnapshot() {
  lastProgressWriteAt = Date.now();
  try {
    await files.write(
      "review-progress.json",
      JSON.stringify(
        {
          schema_version: 1,
          run_id: runId || null,
          updated_at: new Date().toISOString(),
          state: stateHistory.length ? stateHistory[stateHistory.length - 1].state : null,
          conversation_mode: conversationMode || null,
          conversation_url: conversationUrl || null,
          state_history: stateHistory.slice(-60),
        },
        null,
        2
      ),
      "utf8"
    );
  } catch (error) {}
}

async function pushState(state, detail = {}) {
  stateHistory.push({
    t: Date.now(),
    state,
    ...detail,
  });
  if (Date.now() - lastProgressWriteAt >= 750) await writeProgressSnapshot();
}

function normalizeLines(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

function cleanReply(text) {
  return String(text || "")
    .replace(/^ChatGPT\s*(?:说|said)\s*[：:]\s*/i, "")
    .replace(/\n?ChatGPT\s*可能会出错[^\n]*$/i, "")
    .trim();
}

const CONTEXT_LIMIT_PATTERN_SOURCE =
  "You(?:['’]ve| have) reached the maximum length for this (?:conversation|chat)|" +
  "You(?:['’]ve| have) reached the length limit for this (?:conversation|chat)|" +
  "You(?:['’]ve| have) reached the (?:maximum |message )?limit for this (?:conversation|chat)|" +
  "maximum length for this (?:conversation|chat)|" +
  "This conversation has reached its maximum length|" +
  "This (?:conversation|chat) (?:has )?(?:reached|hit) (?:its|the) (?:maximum|max|length) (?:length|limit)|" +
  "This (?:conversation|chat) is (?:too long|full)(?=\\s*(?:[.!。！]|$))|" +
  "This conversation is too long|" +
  "We couldn(?:['’])?t continue this conversation|" +
  "Start a new (?:chat|conversation) to (?:keep going|continue)|" +
  "(?:conversation|chat) (?:is )?full(?=\\s*(?:[.!。！]|$))|" +
  "Context window full|Chat memory full|" +
  "conversation (?:is |has become )?too long|" +
  "conversation (?:has )?reached (?:its|the) (?:maximum|max) (?:length|context)|" +
  "(?:context|conversation) (?:window|length|limit) (?:was |has been )?(?:reached|exceeded)|" +
  "exceed(?:s|ed)? (?:the )?(?:maximum )?context|" +
  "message you submitted was too long|" +
  "已达到此对话的长度上限|达到此对话的长度上限|此对话已达到长度上限|" +
  "此对话已达到最大长度|达到最大长度|对话长度上限|" +
  "此对话已达(?:到)?上限|对话已达(?:到)?上限|已达到此对话的消息上限|此对话的消息数量已达上限|" +
  "此(?:对话|聊天)已满|当前(?:对话|聊天)已满|该(?:对话|聊天)已满|" +
  "上下文窗口已满|对话记忆已满|上下文已满|对话已满|对话过长|对话太长";

function looksLikeReviewPayload(text) {
  const value = String(text || "").trim();
  if (!value) return false;
  if (/^\s*\{/.test(value)) return true;
  const fenced = value.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    try {
      JSON.parse(fenced[1]);
      return true;
    } catch (error) {}
  }
  return /"review_run_id"|"schema_version"|"decision"\s*:/.test(value);
}

function isContextLimitText(text) {
  const value = String(text || "").trim();
  if (!value || value.length > 1500) return false;
  if (looksLikeReviewPayload(value)) return false;
  return new RegExp(CONTEXT_LIMIT_PATTERN_SOURCE, "i").test(value);
}

async function readContextLimitNotice(includePageLines = true) {
  try {
    return await page.evaluate(
      ({ source, withPageLines }) => {
        const pattern = new RegExp(source, "i");
        const hits = [];
        const add = (text, where) => {
          const value = String(text || "").trim();
          if (!value || hits.length >= 5) return;
          if (pattern.test(value)) {
            hits.push({ where, text: value.slice(0, 300) });
          }
        };

        for (const el of document.querySelectorAll('[role="alert"], [role="status"], [data-testid*="toast"]')) {
          if (el.getClientRects().length === 0) continue;
          add(el.innerText || el.textContent, "alert");
        }

        const turns = [...document.querySelectorAll("[data-turn-key]")];
        const lastTurn = turns.length ? turns[turns.length - 1] : null;
        if (lastTurn) {
          const assistantNodes = [
            ...lastTurn.querySelectorAll(
              '[data-final-response], [data-chatgpt-assistant-response], [data-message-author-role="assistant"]'
            ),
          ].filter(
            (node, index, nodes) => !nodes.some((other) => other !== node && other.contains(node))
          );
          for (const node of assistantNodes) {
            const text = (node.innerText || "").trim();
            if (!text || text.length > 1500) continue;
            if (/^\s*\{/.test(text) || /"review_run_id"|"decision"\s*:/.test(text)) continue;
            add(text, "last_turn_assistant");
          }
          for (const el of lastTurn.querySelectorAll('[class*="text-red"], [class*="error"], [role="alert"]')) {
            add(el.innerText || el.textContent, "last_turn_error");
          }
        }

        const composer = document.querySelector('div[contenteditable="true"]');
        if (composer) {
          const area = composer.closest("form") || composer.parentElement;
          const areaText = area ? (area.innerText || "").replace(composer.innerText || "", "") : "";
          if (areaText.trim().length <= 1500) add(areaText, "composer_area");
        }

        if (withPageLines) {
          const seen = new Set(hits.map((hit) => hit.text));
          const excluded = [
            ...turns,
            ...document.querySelectorAll(
              'header, nav, aside, [role="navigation"], [data-testid*="sidebar"], [data-testid*="history"]'
            ),
          ];
          if (composer) excluded.push(composer);
          const lines = (document.body.innerText || "")
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.length > 0 && line.length <= 300);
          for (const line of lines) {
            if (!pattern.test(line) || seen.has(line)) continue;
            const excludedLine = excluded.some((el) => (el.innerText || "").includes(line));
            if (excludedLine) continue;
            hits.push({ where: "page", text: line });
            seen.add(line);
            if (hits.length >= 5) break;
          }
        }

        return { found: hits.length > 0, hits };
      },
      { source: CONTEXT_LIMIT_PATTERN_SOURCE, withPageLines: includePageLines }
    );
  } catch (error) {
    return { found: false, hits: [] };
  }
}

const ARCHIVED_NOTICE_PATTERN_SOURCE =
  "此(?:聊天|对话|会话)(?:已|已经|已被|已经被)?归档|" +
  "(?:该|本)(?:聊天|对话|会话)(?:已|已经|已被|已经被)?归档|" +
  "This (?:chat|conversation) (?:is|has been|was) archived|" +
  "To continue, please unarchive|" +
  "Restore it to keep writing|" +
  "要继续[，,]?请先取消归档";

async function readArchivedNotice() {
  try {
    return await page.evaluate((source) => {
      const pattern = new RegExp(source, "i");
      const hits = [];
      const seen = new Set();
      const add = (text, where) => {
        const value = String(text || "").replace(/\s+/g, " ").trim();
        if (!value || value.length > 400 || hits.length >= 5) return;
        const key = value.slice(0, 300);
        if (!pattern.test(value) || seen.has(key)) return;
        seen.add(key);
        hits.push({ where, text: key });
      };

      for (const el of document.querySelectorAll('[role="alert"], [role="status"], [data-testid*="toast"]')) {
        if (el.getClientRects().length === 0) continue;
        add(el.innerText || el.textContent, "alert");
      }

      const turns = [...document.querySelectorAll("[data-turn-key]")];
      const composers = [...document.querySelectorAll('div[contenteditable="true"]')];
      const excluded = [
        ...turns,
        ...document.querySelectorAll(
          'header, nav, aside, [role="navigation"], [data-testid*="sidebar"], [data-testid*="history"]'
        ),
        ...composers,
      ];

      for (const region of document.querySelectorAll(
        "[data-thread-composer-backdrop], [data-thread-scroll-footer], .thread-composer-column"
      )) {
        for (const line of (region.innerText || "").split("\n")) {
          const value = line.trim();
          if (!value || value.length > 400 || !pattern.test(value)) continue;
          const excludedLine = excluded.some((el) => (el.innerText || "").includes(value));
          if (!excludedLine) add(value, "composer_banner");
        }
      }

      for (const line of (document.body.innerText || "").split("\n")) {
        const value = line.trim();
        if (!value || value.length > 400 || seen.has(value.slice(0, 300)) || !pattern.test(value)) continue;
        const excludedLine = excluded.some((el) => (el.innerText || "").includes(value));
        if (excludedLine) continue;
        hits.push({ where: "page", text: value.slice(0, 300) });
        seen.add(value.slice(0, 300));
        if (hits.length >= 5) break;
      }

      return { found: hits.length > 0, hits };
    }, ARCHIVED_NOTICE_PATTERN_SOURCE);
  } catch (error) {
    return { found: false, hits: [] };
  }
}

async function readComposerState(runId) {
  return await page.evaluate((id) => {
    const composer = document.querySelector('div[contenteditable="true"]');
    const text = composer ? (composer.innerText || "") : "";
    return {
      len: composer ? text.length : -1,
      has_marker: !!id && text.includes("PACKET_END: " + id),
    };
  }, runId || "");
}

const SEND_BUTTON_SELECTORS = [
  '[data-testid="send-button"]',
  '[data-testid="composer-send-button"]',
  'button[aria-label="Send prompt"]',
  'button[aria-label="发送提示"]',
  'button[aria-label="发送消息"]',
  'button[aria-label="发送"]',
  'button[aria-label="Send"]',
];

async function clickEnabledSendButton() {
  for (const selector of SEND_BUTTON_SELECTORS) {
    try {
      const button = page.locator(selector).last();
      if ((await button.count()) === 0) continue;
      if (!(await button.isVisible().catch(() => false))) continue;
      if (!(await button.isEnabled().catch(() => false))) continue;
      await button.click({ timeout: 5000 });
      return { clicked: true, selector };
    } catch (error) {
      console.log("send button candidate skipped: " + selector + " " + String(error));
    }
  }
  return { clicked: false, selector: "" };
}

function extractConversationId(value) {
  const text = String(value || "").trim();
  if (!/^https:\/\/(?:[a-z0-9-]+\.)*chatgpt\.com(?::\d+)?(?:\/|$)/i.test(text)) return "";
  const match = text.match(/\/c\/([A-Za-z0-9_-]+)(?:[\/?#]|$)/);
  return match ? match[1] : "";
}

function normalizeConversationUrl(value) {
  const text = String(value || "").trim();
  return extractConversationId(text) ? text : "";
}

function sameConversationUrl(actual, expected) {
  const actualId = extractConversationId(actual);
  const expectedId = extractConversationId(expected);
  return !!actualId && actualId === expectedId;
}

async function readConversationRecord() {
  let raw = "";
  try {
    raw = await files.read("review-conversation.json", "utf8");
  } catch (error) {
    const message = String(error);
    if (/does not exist|ENOENT|not found|no such file/i.test(message)) {
      return { ok: true, record: null };
    }
    return {
      ok: false,
      code: "CONVERSATION_RECORD_INVALID",
      detail: { reason: message },
    };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        code: "CONVERSATION_RECORD_INVALID",
        detail: { reason: "expected a JSON object" },
      };
    }
    return { ok: true, record: parsed };
  } catch (error) {
    return {
      ok: false,
      code: "CONVERSATION_RECORD_INVALID",
      detail: { reason: "invalid JSON" },
    };
  }
}

async function saveConversationRecord(value, mode) {
  const url = normalizeConversationUrl(value);
  const id = extractConversationId(url);
  if (!url || !id) return false;
  const record = {
    schema_version: 1,
    url,
    conversation_id: id,
    updated_at: new Date().toISOString(),
    last_run_id: runId || null,
    last_mode: mode || null,
  };
  try {
    await files.write("review-conversation.json", JSON.stringify(record, null, 2), "utf8");
    return true;
  } catch (error) {
    console.log("conversation record write failed: " + String(error));
    return false;
  }
}

async function waitForFixedConversationReady(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const archived = await readArchivedNotice();
    if (archived.found) return { kind: "archived", archived };
    let composerReady = false;
    try {
      composerReady = await page.evaluate(() => {
        const composer = document.querySelector('div[contenteditable="true"]');
        return (
          !!composer &&
          composer.getClientRects().length > 0 &&
          getComputedStyle(composer).visibility !== "hidden"
        );
      });
    } catch (error) {
      composerReady = false;
    }
    if (composerReady) return { kind: "composer" };
    if (Date.now() >= deadline) return { kind: "timeout" };
    try {
      await page.waitForTimeout(400);
    } catch (error) {
      return { kind: "error", detail: String(error) };
    }
  }
}

async function openFixedConversation(url) {
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  } catch (error) {
    const archived = await readArchivedNotice();
    if (archived.found) {
      return {
        ok: false,
        reason: "CONVERSATION_ARCHIVED",
        actual_url: page.url(),
        notice: archived.hits,
      };
    }
    try {
      const notice = await readContextLimitNotice();
      if (notice.found) {
        return {
          ok: false,
          reason: "CONVERSATION_CONTEXT_FULL",
          actual_url: page.url(),
          notice: notice.hits,
        };
      }
    } catch (noticeError) {}
    return { ok: false, reason: "CONVERSATION_LOAD_FAILED", detail: String(error) };
  }

  const ready = await waitForFixedConversationReady(20000);
  if (ready.kind === "archived") {
    return {
      ok: false,
      reason: "CONVERSATION_ARCHIVED",
      actual_url: page.url(),
      notice: ready.archived.hits,
    };
  }
  if (ready.kind !== "composer") {
    const archived = await readArchivedNotice();
    if (archived.found) {
      return {
        ok: false,
        reason: "CONVERSATION_ARCHIVED",
        actual_url: page.url(),
        notice: archived.hits,
      };
    }
    const notice = await readContextLimitNotice();
    if (notice.found) {
      return {
        ok: false,
        reason: "CONVERSATION_CONTEXT_FULL",
        actual_url: page.url(),
        notice: notice.hits,
      };
    }
    return {
      ok: false,
      reason: "CONVERSATION_LOAD_FAILED",
      detail: ready.detail || "composer not visible within 20000ms",
    };
  }

  const actualUrl = page.url();
  if (!sameConversationUrl(actualUrl, url)) {
    return { ok: false, reason: "CONVERSATION_REDIRECTED", actual_url: actualUrl };
  }

  try {
    await page.waitForSelector("[data-turn-key]", { state: "attached", timeout: 15000 });
  } catch (error) {}
  await page.waitForTimeout(1000);

  const archivedNotice = await readArchivedNotice();
  if (archivedNotice.found) {
    return {
      ok: false,
      reason: "CONVERSATION_ARCHIVED",
      actual_url: page.url(),
      notice: archivedNotice.hits,
    };
  }

  const pageText = await page.evaluate(() => (document.body.innerText || "").slice(0, 4000));
  if (
    /Unable to load conversation|无法加载对话|Conversation not found|对话不存在|This conversation is no longer available/i.test(
      pageText
    )
  ) {
    return { ok: false, reason: "CONVERSATION_UNAVAILABLE", actual_url: page.url() };
  }

  const contextNotice = await readContextLimitNotice();
  if (contextNotice.found) {
    return {
      ok: false,
      reason: "CONVERSATION_CONTEXT_FULL",
      actual_url: page.url(),
      notice: contextNotice.hits,
    };
  }

  const state = await readChatState();
  if (!state.hasComposer) {
    return { ok: false, reason: "COMPOSER_NOT_FOUND", actual_url: page.url() };
  }
  if (!sameConversationUrl(page.url(), url)) {
    return { ok: false, reason: "CONVERSATION_REDIRECTED", actual_url: page.url() };
  }
  return { ok: true, state, actual_url: page.url() };
}

async function openNewConversation() {
  try {
    await page.goto("https://chatgpt.com/", { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForSelector('div[contenteditable="true"]', { state: "visible", timeout: 15000 });
  } catch (error) {
    let pageHint = "";
    try {
      pageHint = await page.evaluate(() => (document.body.innerText || "").slice(0, 400));
    } catch (hintError) {}
    return {
      ok: false,
      code: "NEW_CONVERSATION_FAILED",
      detail: { reason: String(error), page_hint: pageHint },
    };
  }
  const button = await clickNewChat();
  await page.waitForTimeout(1200);
  const state = await readChatState();
  return { ok: true, button, state };
}

async function switchToNewConversationForFallback(
  phase,
  detail = {},
  fallbackReason = "CONVERSATION_CONTEXT_FULL"
) {
  const opened = await openNewConversation();
  if (!opened.ok) return opened;
  newChatButton = opened.button;
  baseline = opened.state;
  if (!baseline.hasComposer) {
    return {
      ok: false,
      code: "COMPOSER_NOT_FOUND",
      detail: { new_chat_button: newChatButton, new_chat_state: baseline, context_limit_phase: phase },
    };
  }
  if (baseline.turns !== 0 || baseline.finals !== 0 || baseline.userH4 !== 0) {
    return {
      ok: false,
      code: "NEW_CONVERSATION_FAILED",
      detail: { new_chat_button: newChatButton, new_chat_state: baseline, context_limit_phase: phase },
    };
  }
  conversationMode = "new_fallback";
  conversationFallbackReason = fallbackReason;
  conversationRecordSaved = false;
  exchangeKey = "";
  userMessageConfirmed = false;
  packetVerified = false;
  sendMethod = "";
  sendAttempts = 0;
  await pushState("NEW_CHAT_VERIFIED", {
    reason: fallbackReason,
    phase,
    turns: baseline.turns,
    finals: baseline.finals,
    userH4: baseline.userH4,
  });
  return { ok: true };
}

async function closePageSafely() {
  try {
    await page.close();
    return true;
  } catch (error) {
    console.log("page close failed: " + String(error));
    return false;
  }
}

async function sha256(text) {
  return await page.evaluate(async (value) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }, text);
}

async function readChatState() {
  return await page.evaluate(() => {
    const q = (selector) => [...document.querySelectorAll(selector)];
    return {
      turns: q("[data-turn-key]").length,
      finals: q("[data-final-response]").length,
      userH4: q('[data-conversation-role="user"]').length,
      hasComposer: !!document.querySelector('div[contenteditable="true"]'),
      bodyLen: (document.body.innerText || "").length,
    };
  });
}

async function clickNewChat() {
  for (const name of ["新聊天", "New chat"]) {
    try {
      const button = page.getByRole("button", { name }).first();
      if ((await button.count()) > 0 && await button.isVisible()) {
        await button.click();
        await page.waitForTimeout(1200);
        return name;
      }
    } catch (error) {
      console.log("new-chat candidate skipped: " + String(error));
    }
  }
  return "";
}

async function findUserExchange(id) {
  return await page.evaluate((value) => {
    const markerStart = "REVIEW_RUN_ID: " + value;
    const markerEnd = "PACKET_END: " + value;
    const matches = [...document.querySelectorAll("[data-turn-key]")]
      .filter((exchange) => {
        const text = exchange.textContent || "";
        return (
          text.includes(markerStart) &&
          text.includes(markerEnd) &&
          !!exchange.querySelector('[data-conversation-role="user"]')
        );
      })
      .map((exchange) => ({
        key: exchange.getAttribute("data-turn-key"),
        textLen: (exchange.innerText || "").length,
      }));
    return { count: matches.length, matches };
  }, id);
}

async function readExchange(turnKey, includeText = false) {
  return await page.evaluate(async ({ key, withText }) => {
    const hashText = async (text) => {
      try {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
        return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      } catch (error) {
        return "length:" + text.length;
      }
    };

    const turns = [...document.querySelectorAll("[data-turn-key]")];
    const exchange = turns.find((node) => node.getAttribute("data-turn-key") === key);
    if (!exchange) return { found: false };

    const assistantSelectors = [
      "[data-final-response]",
      "[data-chatgpt-assistant-response]",
      '[data-message-author-role="assistant"]',
    ];
    let rawFinals = [];
    let assistantSelector = "";
    for (const selector of assistantSelectors) {
      const nodes = [...exchange.querySelectorAll(selector)];
      if (nodes.length > 0) {
        rawFinals = nodes;
        assistantSelector = selector;
        break;
      }
    }
    const finals = rawFinals.filter(
      (node) => !rawFinals.some((other) => other !== node && other.contains(node))
    );

    const stopButtons = [...document.querySelectorAll("button")].filter((button) =>
      /停止|Stop/i.test((button.getAttribute("aria-label") || "") + " " + (button.innerText || ""))
    );

    const finalInfos = [];
    for (const node of finals) {
      const text = (node.innerText || "").trim();
      finalInfos.push({
        textLen: text.length,
        textHash: text ? await hashText(text) : "",
        text: withText ? text : undefined,
      });
    }

    const exchangeText = exchange.innerText || "";
    const userNodes = [...exchange.querySelectorAll('[data-conversation-role="user"]')];
    const stopPattern = /你已停止生成|You stopped generating|Stopped generating/i;
    let nonContentText = "";
    const walker = document.createTreeWalker(exchange, NodeFilter.SHOW_TEXT);
    let textNode = walker.nextNode();
    while (textNode) {
      const parent = textNode.parentElement;
      if (parent) {
        const inUser = userNodes.some((node) => node.contains(parent));
        const inFinal = finals.some((node) => node.contains(parent));
        if (!inUser && !inFinal) nonContentText += " " + (textNode.textContent || "");
      }
      textNode = walker.nextNode();
    }
    let stopped = stopPattern.test(nonContentText);
    if (!stopped) {
      for (const node of finals) {
        const text = (node.innerText || "").trim();
        if (
          text.length <= 200 &&
          !/^\s*\{/.test(text) &&
          !/"review_run_id"|"decision"\s*:/.test(text) &&
          stopPattern.test(text)
        ) {
          stopped = true;
          break;
        }
      }
    }
    return {
      found: true,
      exchangeTextLen: exchangeText.length,
      stopped,
      rawFinalCount: rawFinals.length,
      finalCount: finals.length,
      finals: finalInfos,
      selector: assistantSelector,
      stopCount: stopButtons.length,
      stopLabels: stopButtons
        .map((button) => button.getAttribute("aria-label") || button.innerText)
        .slice(0, 3),
      turnState:
        exchange.querySelector("[data-talvt-turn-state]")?.getAttribute("data-talvt-turn-state") ||
        null,
      hasUser: !!exchange.querySelector('[data-conversation-role="user"]'),
    };
  }, { key: turnKey, withText: includeText });
}

async function writeRunRecord(result) {
  const record = {
    schema_version: 1,
    run_id: runId,
    started_at: STARTED_AT,
    finished_at: new Date().toISOString(),
    packet_chars: packet.length,
    tagged_packet_chars: taggedPacket.length,
    packet_sha256: packetSha256,
    tagged_packet_sha256: taggedPacketSha256,
    url: result.url || "",
    exchange_key: exchangeKey || null,
    selector: result.selector || null,
    state_history: stateHistory,
    ...result,
  };
  await files.write("review-run.json", JSON.stringify(record, null, 2), "utf8");
  await writeProgressSnapshot();
  return record;
}

async function fail(code, detail = {}) {
  await pushState(code, detail);
  let url = "";
  try { url = page.url(); } catch (error) {}
  let pageHint = "";
  try {
    pageHint = await page.evaluate(() => (document.body.innerText || "").slice(0, 800));
  } catch (error) {
    pageHint = "pageHint unavailable: " + String(error);
  }
  const record = await writeRunRecord({
    ok: false,
    error: code,
    url,
    completion_state: code,
    page_hint: pageHint,
    tab_left_open: true,
    conversation_mode: conversationMode || null,
    conversation_url: conversationUrl || null,
    conversation_id: conversationId || null,
    conversation_fallback_reason: conversationFallbackReason || null,
    conversation_record_saved: conversationRecordSaved,
    ...detail,
  });
  return {
    ok: false,
    error: code,
    runId,
    url,
    exchangeKey: exchangeKey || null,
    state: code,
    stateHistory,
    runPath: "review-run.json",
    conversationMode: conversationMode || null,
    conversationUrl: conversationUrl || null,
    conversationId: conversationId || null,
    conversationFallbackReason: conversationFallbackReason || null,
    conversationRecordSaved,
    record,
  };
}

async function sendPacketAndWaitForExchange() {
  const input = page.locator('div[contenteditable="true"]').first();
  await input.fill(taggedPacket);
  await page.waitForTimeout(500);
  const readback = await input.innerText();
  const expectedNormalized = normalizeLines(taggedPacket);
  const actualNormalized = normalizeLines(readback);
  if (actualNormalized !== expectedNormalized) {
    return {
      ok: false,
      code: "PACKET_FILLED_MISMATCH",
      detail: {
        expected_chars: taggedPacket.length,
        readback_chars: readback.length,
        expected_lines: expectedNormalized.split("\n").length,
        readback_lines: actualNormalized.split("\n").length,
        readback_head: readback.slice(0, 200),
        readback_tail: readback.slice(-200),
      },
    };
  }
  packetVerified = true;
  await pushState("PACKET_VERIFIED", {
    packet_chars: taggedPacket.length,
    readback_chars: readback.length,
    lines: actualNormalized.split("\n").length,
  });

  await page.keyboard.press("Enter");
  sendMethod = "enter";
  sendAttempts = 1;
  await page.waitForTimeout(3000);

  let userExchange = await findUserExchange(runId);
  let contextNotice = null;
  if (userExchange.count === 0) {
    contextNotice = await readContextLimitNotice();
    if (!contextNotice.found) {
      const composerState = await readComposerState(runId);
      if (composerState.len > 0) {
        const clicked = await clickEnabledSendButton();
        if (clicked.clicked) {
          sendMethod = "button:" + clicked.selector;
          sendAttempts = 2;
        }
      }
    }
  }

  if (userExchange.count === 0 && !contextNotice?.found) {
    const userDeadline = Date.now() + 20000;
    let lastNoticeCheck = 0;
    while (Date.now() < userDeadline) {
      userExchange = await findUserExchange(runId);
      if (userExchange.count > 0) break;
      if (Date.now() - lastNoticeCheck >= 2000) {
        const notice = await readContextLimitNotice(false);
        if (notice.found) {
          contextNotice = notice;
          break;
        }
        lastNoticeCheck = Date.now();
      }
      await page.waitForTimeout(500);
    }
  }

  if (userExchange.count === 0) {
    const composerState = await readComposerState(runId);
    if (!contextNotice || !contextNotice.found) {
      contextNotice = await readContextLimitNotice();
    }
    const draftRetained = composerState.has_marker && composerState.len > 0;
    if (contextNotice && contextNotice.found) {
      return {
        ok: false,
        code: "CONTEXT_LIMIT_REACHED",
        contextLimit: true,
        detail: {
          phase: "after_send",
          notice: contextNotice.hits,
          composer_len: composerState.len,
          draft_retained: draftRetained,
          send_method: sendMethod,
          send_attempt_count: sendAttempts,
        },
      };
    }
    return {
      ok: false,
      code: "USER_MESSAGE_NOT_OBSERVED",
      sendBlocked: draftRetained,
      detail: {
        phase: "after_send",
        send_method: sendMethod,
        send_attempt_count: sendAttempts,
        composer_len: composerState.len,
        draft_retained: draftRetained,
      },
    };
  }
  if (userExchange.count > 1) {
    return {
      ok: false,
      code: "USER_MESSAGE_IDENTITY_AMBIGUOUS",
      detail: {
        send_method: sendMethod,
        send_attempt_count: sendAttempts,
        matches: userExchange.matches,
      },
    };
  }

  exchangeKey = userExchange.matches[0].key;
  userMessageConfirmed = true;
  await pushState("USER_MESSAGE_CONFIRMED", {
    exchange_key: exchangeKey,
    user_text_len: userExchange.matches[0].textLen,
    send_method: sendMethod,
    send_attempt_count: sendAttempts,
  });

  if (conversationMode !== "fixed") {
    const sentUrl = page.url();
    if (extractConversationId(sentUrl)) {
      conversationUrl = sentUrl;
      conversationId = extractConversationId(sentUrl);
      conversationRecordSaved = await saveConversationRecord(conversationUrl, conversationMode);
      await pushState("CONVERSATION_RECORD_SAVED", {
        conversation_id: conversationId,
        conversation_url: conversationUrl,
        saved: conversationRecordSaved,
      });
    }
  }

  return { ok: true };
}

async function waitForAssistantResponse() {
  const completionDeadline = Date.now() + 240000;
  let lastSignature = "";
  let lastHash = null;
  let lastExchangeLen = -1;
  let stable = 0;
  let settlingLogged = false;
  let sawStop = false;
  let noFinalSince = null;
  let completed = false;
  let lastNoticeCheck = Date.now();

  while (Date.now() < completionDeadline) {
    const sample = await readExchange(exchangeKey);
    lastSample = sample;

    if (!sample.found) {
      return { ok: false, code: "DOM_CHANGED", detail: { last_sample: lastSample } };
    }
    if (sample.finalCount > 1) {
      return { ok: false, code: "AMBIGUOUS", detail: { last_sample: sample } };
    }
    if (sample.stopped) {
      return { ok: false, code: "INTERRUPTED", detail: { last_sample: sample } };
    }

    const final = sample.finals[0] || null;
    if (
      (!final || final.textLen === 0) &&
      sample.stopCount === 0 &&
      Date.now() - lastNoticeCheck >= 5000
    ) {
      lastNoticeCheck = Date.now();
      const notice = await readContextLimitNotice(false);
      if (notice.found) {
        return {
          ok: false,
          code: "CONTEXT_LIMIT_REACHED",
          detail: { phase: "during_wait", notice: notice.hits, last_sample: sample },
        };
      }
    }
    const signature = JSON.stringify({
      stop: sample.stopCount,
      finalCount: sample.finalCount,
      rawFinalCount: sample.rawFinalCount,
      finalHash: final?.textHash || "",
      finalLen: final?.textLen || 0,
      exchangeLen: sample.exchangeTextLen,
      turnState: sample.turnState,
    });
    if (signature !== lastSignature) {
      lastSignature = signature;
      let phase = "WAITING_FOR_ASSISTANT";
      if (final && final.textLen > 0 && sample.stopCount === 0) phase = "FINAL_CANDIDATE";
      else if (sample.stopCount > 0 || sample.exchangeTextLen > 0) phase = "ASSISTANT_ACTIVE";
      await pushState(phase, {
        stop_count: sample.stopCount,
        final_count: sample.finalCount,
        final_text_len: final?.textLen || 0,
        exchange_text_len: sample.exchangeTextLen,
        turn_state: sample.turnState,
      });
    }

    if (final && final.textLen > 0) {
      if (sample.stopCount > 0) {
        stable = 0;
        settlingLogged = false;
        lastHash = null;
        lastExchangeLen = -1;
      } else {
        if (final.textHash === lastHash && sample.exchangeTextLen === lastExchangeLen) {
          stable++;
        } else {
          stable = 0;
          settlingLogged = false;
          lastHash = final.textHash;
          lastExchangeLen = sample.exchangeTextLen;
        }
        if (stable > 0 && !settlingLogged) {
          settlingLogged = true;
          await pushState("SETTLING", {
            stable,
            stop_count: sample.stopCount,
            final_count: sample.finalCount,
            final_text_len: final.textLen,
            exchange_text_len: sample.exchangeTextLen,
            turn_state: sample.turnState,
          });
        }
        if (stable >= 3) {
          completed = true;
          break;
        }
      }
    } else {
      stable = 0;
      lastHash = null;
      lastExchangeLen = -1;
      if (sample.stopCount > 0) {
        sawStop = true;
        noFinalSince = null;
      } else if (sawStop) {
        if (noFinalSince === null) noFinalSince = Date.now();
        else if (Date.now() - noFinalSince > 10000) {
          return { ok: false, code: "INTERRUPTED", detail: { last_sample: sample } };
        }
      }
    }

    await page.waitForTimeout(500);
  }

  if (!completed) {
    return { ok: false, code: "TIMEOUT", detail: { last_sample: lastSample } };
  }

  const extracted = await readExchange(exchangeKey, true);
  if (!extracted.found || extracted.finalCount !== 1) {
    return { ok: false, code: "DOM_CHANGED", detail: { last_sample: extracted } };
  }

  const extractedRaw = extracted.finals[0].text || "";
  const extractedHash = await sha256(extractedRaw);
  if (lastHash && extractedHash !== lastHash) {
    return {
      ok: false,
      code: "INCONSISTENT",
      detail: {
        expected_hash: lastHash,
        extracted_hash: extractedHash,
        last_sample: extracted,
      },
    };
  }
  const finalText = cleanReply(extractedRaw);
  if (!finalText) {
    return { ok: false, code: "EMPTY_RESPONSE", detail: { last_sample: extracted } };
  }
  if (isContextLimitText(finalText)) {
    return {
      ok: false,
      code: "CONTEXT_LIMIT_REACHED",
      contextLimit: true,
      detail: {
        phase: "assistant_notice",
        notice: finalText.slice(0, 500),
        last_sample: extracted,
      },
    };
  }
  return { ok: true, extracted, finalText };
}

const conversationState = await readConversationRecord();
if (!conversationState.ok) {
  return await fail(conversationState.code, conversationState.detail || {});
}
const conversationRecord = conversationState.record;
const storedConversationUrl =
  conversationRecord && conversationRecord.mode !== "new"
    ? normalizeConversationUrl(conversationRecord.url)
    : "";

if (storedConversationUrl) {
  const fixed = await openFixedConversation(storedConversationUrl);
  if (fixed.ok) {
    conversationMode = "fixed";
    conversationUrl = fixed.actual_url || storedConversationUrl;
    conversationId = extractConversationId(conversationUrl);
    baseline = fixed.state;
    await pushState("FIXED_CONVERSATION_VERIFIED", {
      conversation_id: conversationId,
      conversation_url: conversationUrl,
      turns: baseline.turns,
      finals: baseline.finals,
      userH4: baseline.userH4,
    });
  } else {
    conversationFallbackReason = fixed.reason;
    await pushState("FIXED_CONVERSATION_FALLBACK", {
      reason: fixed.reason,
      conversation_url: storedConversationUrl,
      actual_url: fixed.actual_url || "",
      detail: fixed.detail || "",
      notice: fixed.notice || [],
    });
    if (fixed.reason === "CONVERSATION_CONTEXT_FULL") {
      await pushState("CONTEXT_LIMIT_DETECTED", {
        phase: "before_send",
        conversation_url: storedConversationUrl,
        notice: fixed.notice || [],
      });
    }
  }
}

if (conversationMode !== "fixed") {
  const opened = await openNewConversation();
  if (!opened.ok) return await fail(opened.code, opened.detail);
  newChatButton = opened.button;
  baseline = opened.state;
  if (!baseline.hasComposer) {
    return await fail("COMPOSER_NOT_FOUND", { new_chat_button: newChatButton, new_chat_state: baseline });
  }
  if (baseline.turns !== 0 || baseline.finals !== 0 || baseline.userH4 !== 0) {
    return await fail("NEW_CONVERSATION_FAILED", { new_chat_button: newChatButton, new_chat_state: baseline });
  }
  conversationMode = storedConversationUrl ? "new_fallback" : "new";
  await pushState("NEW_CHAT_VERIFIED", {
    turns: baseline.turns,
    finals: baseline.finals,
    userH4: baseline.userH4,
  });
}

let attachmentsRaw = "";
try {
  attachmentsRaw = await files.read("review-attachments.json", "utf8");
} catch (error) {
  return await fail("ATTACHMENTS_REQUIRED", { reason: String(error) });
}

let attachments = null;
try {
  attachments = JSON.parse(attachmentsRaw);
} catch (error) {
  return await fail("ATTACHMENTS_INVALID", { reason: "invalid JSON" });
}
if (
  !Array.isArray(attachments) ||
  attachments.length === 0 ||
  attachments.some((item) => typeof item !== "string" || !item.trim())
) {
  return await fail("ATTACHMENTS_INVALID", {
    reason: "expected a non-empty array of file paths",
  });
}

async function uploadAttachments() {
  const upload = page
    .locator('input[aria-label="附加文件"], input[aria-label="Attach files"], input[type="file"]')
    .first();
  let uploadReady = false;
  for (let i = 0; i < 20; i++) {
    if (await upload.isEnabled()) {
      uploadReady = true;
      break;
    }
    await page.waitForTimeout(500);
  }
  if (!uploadReady) {
    return { ok: false, code: "UPLOAD_DISABLED", detail: { attachment_count: attachments.length } };
  }

  try {
    await upload.setInputFiles(attachments);
    await page.waitForTimeout(6000);
    await pushState("ATTACHMENTS_UPLOADED", { attachment_count: attachments.length });
  } catch (error) {
    return {
      ok: false,
      code: "UPLOAD_FAILED",
      detail: { attachment_count: attachments.length, reason: String(error) },
    };
  }
  return { ok: true };
}

let extracted = null;
let finalText = "";
let sendFallbackRetries = 0;

while (true) {
  const preSendNotice = await readContextLimitNotice();
  if (preSendNotice.found) {
    if (conversationMode === "fixed" && sendFallbackRetries === 0) {
      sendFallbackRetries++;
      await pushState("CONTEXT_LIMIT_DETECTED", {
        phase: "before_send",
        notice: preSendNotice.hits,
      });
      const reset = await switchToNewConversationForFallback("before_send", {
        notice: preSendNotice.hits,
      });
      if (!reset.ok) return await fail(reset.code, reset.detail);
      continue;
    }
    return await fail("CONTEXT_LIMIT_REACHED", {
      phase: "before_send",
      notice: preSendNotice.hits,
    });
  }

  const uploaded = await uploadAttachments();
  if (!uploaded.ok) return await fail(uploaded.code, uploaded.detail || {});

  runId = "ARL-" + (await page.evaluate(() => crypto.randomUUID()));
  taggedPacket = `REVIEW_RUN_ID: ${runId}\n\n${packet.trim()}\n\nPACKET_END: ${runId}\n`;
  packetSha256 = await sha256(packet);
  taggedPacketSha256 = await sha256(taggedPacket);

  const sent = await sendPacketAndWaitForExchange();
  if (!sent.ok) {
    const draftRetained = !!(sent.detail && sent.detail.draft_retained === true);
    const sendBlocked =
      sent.code === "USER_MESSAGE_NOT_OBSERVED" && sent.sendBlocked === true && draftRetained;
    const canRetry =
      conversationMode === "fixed" &&
      sendFallbackRetries === 0 &&
      sent.detail &&
      sent.detail.composer_len > 0 &&
      (sent.contextLimit || sendBlocked);
    if (canRetry) {
      sendFallbackRetries++;
      const fallbackReason = sent.contextLimit
        ? "CONVERSATION_CONTEXT_FULL"
        : "CONVERSATION_SEND_BLOCKED";
      if (sent.contextLimit) {
        await pushState("CONTEXT_LIMIT_DETECTED", { ...sent.detail, run_id: runId });
      } else {
        await pushState("SEND_BLOCKED_DETECTED", { ...sent.detail, run_id: runId });
      }
      const reset = await switchToNewConversationForFallback(
        sent.detail.phase,
        sent.detail,
        fallbackReason
      );
      if (!reset.ok) return await fail(reset.code, reset.detail);
      continue;
    }
    return await fail(sent.code, sent.detail || {});
  }

  const replied = await waitForAssistantResponse();
  if (!replied.ok) {
    if (
      replied.contextLimit &&
      replied.detail &&
      replied.detail.phase === "assistant_notice" &&
      conversationMode === "fixed" &&
      sendFallbackRetries === 0
    ) {
      sendFallbackRetries++;
      await pushState("CONTEXT_LIMIT_DETECTED", { ...replied.detail, run_id: runId });
      const reset = await switchToNewConversationForFallback(replied.detail.phase, replied.detail);
      if (!reset.ok) return await fail(reset.code, reset.detail);
      continue;
    }
    return await fail(replied.code, replied.detail || {});
  }

  extracted = replied.extracted;
  finalText = replied.finalText;
  break;
}

const responseSha256 = await sha256(finalText);
await files.write("review-response.md", finalText, "utf8");
await pushState("COMPLETED", {
  response_chars: finalText.length,
  response_sha256: responseSha256,
  stop_count: extracted.stopCount,
  final_count: extracted.finalCount,
  exchange_text_len: extracted.exchangeTextLen,
  turn_state: extracted.turnState,
});
const url = page.url();
if (extractConversationId(url)) {
  if (conversationMode !== "fixed") {
    conversationUrl = url;
    conversationId = extractConversationId(url);
  }
  if (conversationMode === "fixed" || !conversationRecordSaved) {
    conversationRecordSaved = await saveConversationRecord(conversationUrl || url, conversationMode);
  }
}
await writeRunRecord({
  ok: true,
  url,
  selector: extracted.selector || "[data-final-response]",
  completion_state: "COMPLETED",
  conversation_mode: conversationMode,
  conversation_reused: conversationMode === "fixed",
  conversation_url: conversationUrl || url,
  conversation_id: conversationId || extractConversationId(conversationUrl || url),
  conversation_fallback_reason: conversationFallbackReason || null,
  conversation_record_saved: conversationRecordSaved,
  baseline_state: baseline,
  new_chat_verified: conversationMode !== "fixed",
  new_chat_button: newChatButton,
  new_chat_state: conversationMode === "fixed" ? null : baseline,
  packet_verified: packetVerified,
  send_method: sendMethod,
  send_attempt_count: sendAttempts,
  user_message_confirmed: userMessageConfirmed,
  attachment_count: attachments.length,
  assistant_count_before: baseline.finals,
  assistant_count_after: extracted.finalCount,
  response_chars: finalText.length,
  response_sha256: responseSha256,
  error: null,
});
const tabClosed = await closePageSafely();

return {
  ok: true,
  runId,
  chars: finalText.length,
  url,
  selector: extracted.selector || "[data-final-response]",
  exchangeKey,
  state: "COMPLETED",
  path: "review-response.md",
  runPath: "review-run.json",
  packetSha256,
  responseSha256,
  conversationMode,
  conversationReused: conversationMode === "fixed",
  conversationUrl: conversationUrl || url,
  conversationId: conversationId || extractConversationId(conversationUrl || url),
  conversationFallbackReason: conversationFallbackReason || null,
  conversationRecordSaved,
  tabClosed,
};
