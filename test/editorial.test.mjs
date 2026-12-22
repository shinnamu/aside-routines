import assert from "node:assert/strict";
import test from "node:test";
import { buildCollapsedMessage, buildPostBlocks } from "../src/blocks.mjs";
import {
  POST_LIMITS,
  cleanButtonLabel,
  composePost,
  estimateMobileLayout,
  hasWaitingPhrase,
  stripWaitingLine,
  validatePost,
} from "../src/post.mjs";

test("root 450-char safety limit rejects over-budget posts without auto-splitting, while thread replies use 12000-char limit", () => {
  const exact = "a".repeat(POST_LIMITS.MAX_ROOT_CHARS);
  const okReport = validatePost(exact);
  assert.equal(okReport.ok, true);
  assert.equal(okReport.length, 450);

  const over = "a".repeat(POST_LIMITS.MAX_ROOT_CHARS + 1);
  const badReport = validatePost(over);
  assert.equal(badReport.ok, false);
  assert.equal(badReport.errors[0].code, "over_budget");
  assert.equal(badReport.replies.length, 0);
  assert.throws(() => composePost(over), /over the 450 limit/);

  const longThreadReply = validatePost("a".repeat(600), { isThreadReply: true });
  assert.equal(longThreadReply.ok, true);
  assert.equal(longThreadReply.max, POST_LIMITS.MAX_MARKDOWN_BLOCK_CHARS);
});

test("markdown links inside inline or fenced code are not shortened in visible length", () => {
  const codeLink = "`[x](" + "a".repeat(460) + ")`";
  const report = validatePost(codeLink);
  assert.equal(report.ok, false);
  assert.equal(report.errors[0].code, "over_budget");
  assert.ok(report.length > 450);

  const fenced = "```\n[x](" + "a".repeat(460) + ")\n```";
  const fencedReport = validatePost(fenced);
  assert.equal(fencedReport.ok, false);
  assert.equal(fencedReport.errors[0].code, "over_budget");
});

test("THREAD marker separates root and >5 replies, rejects empty root, and enforces Slack block limits", () => {
  const input = [
    "결제 재시도 여부만 결정해 주세요.",
    "",
    "1. 지금 결제",
    "2. 내일 09:00 재시도",
    "===THREAD===",
    "상세 내역:",
    "```",
    "===THREAD===",
    "```",
    "===THREAD===",
    "원본 로그 요약",
  ].join("\n");

  const post = composePost(input, { autoButtons: true });
  assert.equal(post.replies.length, 2);
  assert.match(post.replies[0], /===THREAD===/);
  assert.equal(post.replies[1], "원본 로그 요약");
  assert.equal(post.buttons.length, 2);

  const manyReplies = composePost({
    root: "요약",
    thread: ["r1", "r2", "r3", "r4", "r5", "r6", "r7"],
  });
  assert.equal(manyReplies.replies.length, 7);

  const emptyRoot = validatePost("===THREAD===\n세부 근거");
  assert.equal(emptyRoot.ok, false);
  assert.equal(emptyRoot.errors.some((e) => e.code === "empty_root"), true);

  const longReply = validatePost({ root: "가".repeat(450), thread: ["a".repeat(12001)] });
  assert.equal(longReply.ok, false);
  assert.equal(longReply.errors.some((e) => e.code === "reply_too_long"), true);

  const longMention = validatePost({ root: "Q", mention: "z".repeat(3001) });
  assert.equal(longMention.ok, false);
  assert.equal(longMention.errors.some((e) => e.code === "mention_too_long"), true);
});

test("legacy taste bans removed: range dashes, fenced code numbering, Windows paths, and normal Waiting on sentences pass", () => {
  const withRangeDash = validatePost("예상 배송 시간은 10–12시입니다.");
  assert.equal(withRangeDash.ok, true);

  const withFencedNumbering = validatePost("로그 발췌:\n```\n2. retry step\n3. done\n```");
  assert.equal(withFencedNumbering.ok, true);

  const winPath = composePost("Windows 경로: C:\\new\\notes.txt");
  assert.equal(winPath.root, "Windows 경로: C:\\new\\notes.txt");
  assert.equal(winPath.root.includes("\n"), false);

  const deliverySentence = validatePost("Waiting on delivery.");
  assert.equal(deliverySentence.ok, true);
  assert.equal(hasWaitingPhrase("Waiting on delivery."), false);

  const reportEndingWithDelivery = validatePost("Order placed.\n\nWaiting on delivery.");
  assert.equal(reportEndingWithDelivery.ok, true);
});

test("button normalization strips bold-wrapped numbering and preserves quantities, colons, and times", () => {
  assert.equal(cleanButtonLabel("1. 5개 주문"), "5개 주문");
  assert.equal(cleanButtonLabel("**1.** 5개"), "5개");
  assert.equal(cleanButtonLabel("**2. 14:32 다시 확인**"), "14:32 다시 확인");
  assert.equal(cleanButtonLabel("2. 14:32 다시 확인"), "14:32 다시 확인");
  assert.equal(cleanButtonLabel("다시 확인: 14:32"), "다시 확인: 14:32");
  assert.equal(cleanButtonLabel("발주 수량: 5개"), "발주 수량: 5개");
  assert.equal(cleanButtonLabel("수량: 5개 주문"), "수량: 5개 주문");
  assert.equal(cleanButtonLabel("1. Order 5 units: ships today"), "Order 5 units");
  assert.equal(cleanButtonLabel("2. 14:32 reminder (recommended)"), "14:32 reminder");
  assert.equal(cleanButtonLabel("3. 보류 (추천)"), "보류");

  const boldAuto = composePost("선택하세요.\n\n**1.** A\n**2.** B", { autoButtons: true });
  assert.deepEqual(boldAuto.buttons.map((b) => b.label), ["A", "B"]);
});

test("button count, duplicate labels, hidden values, and personal Waiting on chrome are validated", () => {
  const oneBtn = validatePost({ root: "진행할까요?", buttons: ["확인"] });
  assert.equal(oneBtn.ok, false);
  assert.equal(oneBtn.errors[0].code, "too_few_buttons");

  const sixBtns = validatePost({ root: "선택하세요.", buttons: ["A", "B", "C", "D", "E", "F"] });
  assert.equal(sixBtns.ok, false);
  assert.equal(sixBtns.errors[0].code, "too_many_buttons");

  const fourBtns = validatePost({ root: "선택하세요.", buttons: ["A", "B", "C", "D"] });
  assert.equal(fourBtns.ok, true);
  assert.equal(fourBtns.warnings.some((w) => w.code === "many_buttons"), true);

  const dupBtns = validatePost({ root: "선택하세요.", buttons: ["1. 5개 주문", "2. 5개 주문: 추가 설명"] });
  assert.equal(dupBtns.ok, false);
  assert.equal(dupBtns.errors.some((e) => e.code === "duplicate_button_label"), true);

  const mismatchedValue = validatePost({
    root: "결정",
    buttons: [{ label: "보류", value: "즉시 주문" }, "닫기"],
  });
  assert.equal(mismatchedValue.ok, false);
  assert.equal(mismatchedValue.errors.some((e) => e.code === "button_value_mismatch"), true);

  const waiting = validatePost("초안을 올렸습니다.\n\nWaiting on owner.");
  assert.equal(waiting.ok, false);
  assert.equal(waiting.errors.some((e) => e.code === "waiting_phrase"), true);
  assert.equal(stripWaitingLine("초안을 올렸습니다.\n\nWaiting on owner."), "초안을 올렸습니다.");

  const waitingNoPeriod = validatePost("초안을 올렸습니다.\n\nWaiting on owner");
  assert.equal(waitingNoPeriod.ok, false);
  assert.equal(waitingNoPeriod.errors.some((e) => e.code === "waiting_phrase"), true);

  assert.equal(hasWaitingPhrase("초안을 올렸습니다.\n\nWaiting on A.B."), true);
  const dottedWaiting = validatePost("초안을 올렸습니다.\n\nWaiting on A.B.");
  assert.equal(dottedWaiting.ok, false);
  assert.equal(dottedWaiting.errors.some((e) => e.code === "waiting_phrase"), true);
  assert.equal(stripWaitingLine("초안을 올렸습니다.\n\nWaiting on A.B."), "초안을 올렸습니다.");
});

test("numbered procedural lists do not auto-generate buttons without explicit autoButtons opt-in", () => {
  const procedure = "순서\n1. 조회\n2. 저장";
  const plainPost = composePost(procedure);
  assert.equal(plainPost.buttons.length, 0);

  const optInPost = composePost(procedure, { autoButtons: true });
  assert.equal(optInPost.buttons.length, 2);
  assert.equal(optInPost.buttons[0].label, "조회");
  assert.equal(optInPost.buttons[1].label, "저장");

  const autoSpecPost = composePost({ root: procedure, buttons: "auto" });
  assert.equal(autoSpecPost.buttons.length, 2);
});

test("button styles enforce default/primary/danger rules and reject all semantic-style conflicts", () => {
  const recommendedBody = [
    "오늘 발주 수량을 고르세요. 추천: 5개 주문.",
    "",
    "1. 5개 주문 (추천)",
    "2. 14:32 다시 확인",
  ].join("\n");
  const autoPost = composePost(recommendedBody, { autoButtons: true });
  const autoRendered = buildPostBlocks(autoPost);
  const autoActions = autoRendered.blocks.find((b) => b.type === "actions");
  assert.equal(autoActions.elements[0].text.text, "5개 주문");
  assert.equal(autoActions.elements[0].value, "5개 주문");
  assert.equal(autoActions.elements[0].style, undefined);
  assert.equal(autoActions.elements[1].text.text, "14:32 다시 확인");
  assert.equal(autoActions.elements[1].style, undefined);

  const styledPost = composePost({
    root: "만료된 초안을 정리할까요? 추천: 보관.",
    buttons: [
      { label: "보관" },
      { label: "확정", style: "primary" },
      { label: "영구 삭제", style: "danger" },
    ],
  });
  const styledRendered = buildPostBlocks(styledPost);
  const styledActions = styledRendered.blocks.find((b) => b.type === "actions");
  assert.equal(styledActions.elements[0].style, undefined);
  assert.equal(styledActions.elements[1].style, "primary");
  assert.equal(styledActions.elements[2].style, "danger");

  const badStyle = validatePost({
    root: "선택하세요.",
    buttons: [{ label: "A", style: "warning" }, { label: "B" }],
  });
  assert.equal(badStyle.ok, false);
  assert.equal(badStyle.errors.some((e) => e.code === "invalid_button_style"), true);

  for (const conflictingButton of [
    { label: "읽기", destructive: false, style: "danger" },
    { label: "나중에", confirm: false, style: "primary" },
    { label: "삭제", kind: "danger", destructive: false },
    { label: "확정", kind: "confirm", confirm: false },
    { label: "확정", style: "default", confirm: true },
    { label: "삭제", style: "default", destructive: true },
    { label: "확정", style: "default", kind: "confirm" },
    { label: "삭제", style: "default", kind: "danger" },
  ]) {
    const res = validatePost({
      root: "선택하세요.",
      buttons: [conflictingButton, { label: "닫기" }],
    });
    assert.equal(res.ok, false, `expected conflict for ${JSON.stringify(conflictingButton)}`);
    assert.equal(res.errors.some((e) => e.code === "button_style_conflict"), true);
  }
});

test("distinct long button labels up to 75 chars remain distinct in collapsed records", () => {
  const labelA = `${"A".repeat(60)}1`;
  const labelB = `${"A".repeat(60)}2`;
  const msg = { text: "Choose", blocks: [{ type: "markdown", text: "Choose" }] };
  const collapsedA = buildCollapsedMessage(msg, { label: labelA, now: new Date(119000), delivery: { status: "posted" } });
  const collapsedB = buildCollapsedMessage(msg, { label: labelB, now: new Date(119000), delivery: { status: "posted" } });
  assert.notEqual(collapsedA.blocks.at(-1).elements[0].text, collapsedB.blocks.at(-1).elements[0].text);
  assert.equal(collapsedA.blocks.at(-1).elements[0].text.includes(labelA), true);
  assert.equal(collapsedB.blocks.at(-1).elements[0].text.includes(labelB), true);
});

test("narrow screen (375px) and large font (22pt) layout check handles KO and EN routine cards", () => {
  const koCard = composePost({
    root: "재고가 2개 남았습니다. 오늘 5개 주문할까요?\n추천: 5개 주문 (배송비 무료 기준 충족).",
    buttons: ["5개 주문", "14:32 다시 확인", "보류"],
  });
  const enCard = composePost({
    root: "Two units left in stock. Order 5 units today?\nRecommendation: Order 5 units to hit free shipping.",
    buttons: ["Order 5 units", "Check at 14:32", "Hold"],
  });

  const koLayout = estimateMobileLayout(koCard, { viewportWidthPx: 375, fontSizePt: 22 });
  const enLayout = estimateMobileLayout(enCard, { viewportWidthPx: 375, fontSizePt: 22 });
  assert.equal(koLayout.fitsOneScreen, true, `KO card should fit: ${koLayout.totalHeightPx}px`);
  assert.equal(enLayout.fitsOneScreen, true, `EN card should fit: ${enLayout.totalHeightPx}px`);

  const bloated = composePost({
    root: Array.from({ length: 12 }, (_, idx) => `항목 ${idx + 1}: 긴 배경 설명과 확인이 필요한 세부 사항입니다.`).join("\n").slice(0, 445),
    buttons: ["첫 번째 매우 긴 선택지 문구", "두 번째 매우 긴 선택지 문구", "세 번째 매우 긴 선택지 문구", "네 번째 선택지", "다섯 번째 선택지"],
  });
  const bloatedLayout = estimateMobileLayout(bloated, { viewportWidthPx: 375, fontSizePt: 22 });
  assert.equal(bloatedLayout.fitsOneScreen, false);
  assert.equal(bloatedLayout.warnings.some((w) => w.code === "mobile_overflow"), true);
});
