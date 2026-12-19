/**
 * sub note AI 대화 백엔드 로직 (규격: schemas/ai-chat.v0.json)
 *
 * 실행 환경과 무관한 순수 로직. Vercel 함수(api/chat.js)가 process.env를 env로 넘겨 호출한다.
 * Web 표준 Request/Response만 쓰므로 다른 서버리스 환경으로 옮겨도 그대로 쓸 수 있다.
 *
 * 왜 Vercel(서울 icn1)인가:
 *   Cloudflare Worker에서 호출하면 한국 요청이 홍콩(HKG) 경유로 판정돼
 *   Gemini가 "User location is not supported"로 거절했다(Placement·AI Gateway로도 해결 안 됨).
 *   OpenAI도 홍콩을 막으므로, AI 호출은 한국 리전에서 나가야 한다.
 *
 * 환경변수 (Vercel → Project → Settings → Environment Variables)
 *   AI_PROVIDER     (선택) "gemini" | "openai". 없으면 GEMINI_API_KEY가 있으면 gemini, 아니면 openai
 *   GEMINI_API_KEY  Google AI Studio API 키
 *   GEMINI_MODEL    (선택) 없으면 DEFAULT_GEMINI_MODEL
 *   OPENAI_API_KEY  OpenAI API 키
 *   OPENAI_MODEL    (선택) 없으면 DEFAULT_OPENAI_MODEL (gpt-6.1-terra)
 *   OPENAI_REASONING_EFFORT (선택) 추론 모델의 사고 수준 (minimal|low|medium|high, none이면 안 보냄). 기본: 추론 모델이면 low
 *   OPENAI_WEB_SEARCH (선택) off면 OpenAI 웹 검색(2단계)을 끈다
 */

export const ALLOWED_ORIGINS = ["https://jhb-0613.github.io", "http://localhost:8080"];
const SCHEMA_VERSION = "0.15";
// gpt-5-mini는 2026-12-11 OpenAI가 종료(model_not_found) → 공식 대체 모델 gpt-6.1-terra (2026-12-12)
const DEFAULT_OPENAI_MODEL = "gpt-6.1-terra";
const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";

// 비용·남용 방지 한도
const MAX_MESSAGE_CHARS = 500;
const MAX_HISTORY = 10;
const MAX_PINS = 300;
const MAX_PLACES = 500;   // 0.7 배치도 시설 (2026-12-10 강남역 B1·B2·B4 314곳 — 300으로 두었더니 맨 끝 B4 신분당선 승강장이 잘렸다)
// AI 호출 1회당 제한 시간과 재시도 횟수.
// 평소 응답은 2~4초지만 Gemini가 가끔 응답 없이 멈춘다(45초 대기 후 타임아웃 사례).
// 1단계 15초 × 최대 2회 + 2단계(웹 검색) 25초 1회 = 55초로, vercel.json maxDuration(60초) 안에서 끝낸다.
const AI_TIMEOUT_MS = 15000;
const SEARCH_TIMEOUT_MS = 25000;
// 요청 전체 한도(vercel maxDuration 60초)에서 응답 여유를 뺀 값. 검색 단계는 남은 시간만큼 기다린다 (최소 SEARCH_TIMEOUT_MS).
const REQUEST_BUDGET_MS = 55000;
const AI_MAX_ATTEMPTS = 2;
const RETRYABLE_STATUS = [429, 500, 502, 503, 504];

export function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

// POST /api/chat 처리. OPTIONS(사전 요청)는 호출부에서 corsHeaders로 응답한다.
export async function handleChatRequest(request, env) {
  const startedAt = Date.now();
  const cors = corsHeaders(request);
  const origin = request.headers.get("Origin") || "";
  // 우리 사이트가 아닌 브라우저에서 온 요청은 거절 (curl 등은 막지 못함 → AI 사용 한도도 꼭 설정)
  if (origin && !ALLOWED_ORIGINS.includes(origin)) return json({ error: "forbidden" }, 403, cors);

  const provider = env.AI_PROVIDER || (env.GEMINI_API_KEY ? "gemini" : "openai");
  const hasKey = provider === "gemini" ? env.GEMINI_API_KEY : env.OPENAI_API_KEY;
  if (!hasKey) return json(fallback(`서버에 AI 키(${provider})가 설정되지 않았습니다.`), 200, cors);

  let req;
  try { req = await request.json(); } catch { return json({ error: "invalid JSON" }, 400, cors); }
  if (!req || typeof req.message !== "string" || !req.message.trim()) {
    return json({ error: "message is required" }, 400, cors);
  }

  const message = req.message.slice(0, MAX_MESSAGE_CHARS);
  const history = Array.isArray(req.history) ? req.history.slice(-MAX_HISTORY) : [];
  const ctx = req.context || {};
  const pins = Array.isArray(ctx.pins) ? ctx.pins.slice(0, MAX_PINS) : [];

  // 0.15 노선도 길찾기: '교대역에서 잠실역 들러서 송파역'처럼 다른 역 사이 이동이면 AI를 부르지 않고 바로 show_metro_route.
  // 역은 앱이 질문에서 찾아 보낸 context.metroStations만 쓰고, 방면·환승·정거장 수는 앱이 노선 자료로 계산한다(지어내지 않게)
  const metro = metroRouteForMessage(message, ctx,
    arrivalPlatformForMessage(message, readPlaces(ctx), isGangnam(ctx.currentStation)));
  if (metro) {
    console.log("AI metro route", metro.from, (metro.via || []).join(","), metro.to);
    return json(metroRouteResponse(metro), 200, cors);
  }
  // 웹 검색: Gemini는 Google 검색 그라운딩, OpenAI는 Responses API의 web_search 도구.
  // GEMINI_WEB_SEARCH=off / OPENAI_WEB_SEARCH=off 로 끌 수 있다.
  const webSearch = provider === "gemini" ? env.GEMINI_WEB_SEARCH !== "off" : env.OPENAI_WEB_SEARCH !== "off";
  const system = buildSystemPrompt(ctx, pins, webSearch);
  const turns = [
    ...history
      .filter(h => h && (h.role === "user" || h.role === "assistant") && typeof h.text === "string")
      .map(h => ({ role: h.role, text: h.text.slice(0, 2000) })),
    { role: "user", text: message },
  ];

  // 1단계: JSON 형식 강제로 대상 역·의도·경로·핀·검색 필요 여부를 정한다 (빠름)
  let out;
  try {
    out = await withRetry(
      () => provider === "gemini" ? callGemini(env, system, turns) : callOpenAI(env, system, turns),
      provider);
  } catch (e) {
    console.log(`AI call failed (${provider})`, String(e));
    if (isRetryable(e)) {
      return json(fallback("AI 서버 응답이 지연되고 있습니다. 잠시 후 다시 시도해주세요."), 200, cors);
    }
    return json(fallback(e.userMessage || "AI 응답을 처리하지 못했습니다. 잠시 후 다시 시도해주세요."), 200, cors);
  }

  // 0.10: '사당역에서 출발해서 강남역에서 내렸어' → 어느 방면 열차에서 내렸는지(= 내린 2호선 승강장)를 서버가 정한다.
  // AI가 다른 역 질문으로 보고 검색하거나 막지 않게, 강남역 실내 길안내로 고정한다 (승강장 → 도착 경로는 toChatResponse)
  const arrival = out ? arrivalPlatformForMessage(message, readPlaces(ctx), isGangnam(ctx.currentStation)) : null;
  if (arrival) {
    console.log("AI arrival platform", arrival.place.id, arrival.name);
    if (out.intent !== "route_plan") out.intent = "pin_locate";
    out.aboutStation = "강남역";
    out.needsWebSearch = false;
  }

  // 길안내와 무관한 질문은 답하지 않고 다시 질문해달라고 한다 (웹 검색도 하지 않음).
  // 안내 글은 AI가 쓴 글이 아니라 서버가 정한 고정 문구를 쓴다.
  // 단, 질문에 'OO역'과 시설·이동 낱말이 함께 있으면 역 질문이므로 막지 않고 웹 검색으로 답한다
  // ('잠실역 화장실 어디야?'가 off_topic으로 막힌 사례, 2026-12-03)
  const stationInMsg = message.match(/([가-힣A-Za-z0-9]{1,10}역)(?![가-힣])/);
  if (out && out.intent === "off_topic" && webSearch && stationInMsg
      && /(화장실|엘리베이터|에스컬레이터|계단|출구|개찰구|ATM|물품보관함|수유실|AED|어디|가는 길|어떻게 가|환승|막차|첫차|시간|요금)/.test(message)) {
    console.log("AI off_topic overridden (station question)", stationInMsg[1]);
    out.intent = "station_info";
    out.aboutStation = stationInMsg[1];
    out.needsWebSearch = true;
    out.actions = [];
    if (!out.replyText) out.replyText = `${stationInMsg[1]} 정보를 찾지 못했습니다. 잠시 후 다시 질문해주세요.`;
  }
  if (out && out.intent === "off_topic") {
    console.log("AI off_topic blocked");
    return json(offTopicResponse(), 200, cors);
  }

  // 안전장치: 강남역이 아닌 특정 역의 시설·역 정보 질문은 AI가 검색을 빼먹어도 검색한다 (추측 답변 방지).
  // 강남역은 핀 데이터로 답하고, 경로 계획·일반 질문(예: 응급 대처 안내)은 AI 판단을 따른다.
  if (webSearch && out.needsWebSearch !== true && out.aboutStation && !isGangnam(out.aboutStation)
      && (out.intent === "station_info" || out.intent === "pin_locate")) {
    console.log("AI force web search", out.aboutStation, out.intent);
    out.needsWebSearch = true;
  }

  // 2단계: 검색이 필요하다고 판단했으면 Google 검색으로 답변 글을 다시 만든다.
  // (형식 강제와 검색 도구를 한 번에 주면 Gemini가 검색을 건너뛰어서 나눈다.) 실패하면 1단계 답변을 그대로 쓴다.
  if (webSearch && out.needsWebSearch === true) {
    try {
      const found = provider === "gemini"
        ? await searchAnswer(env, ctx, turns, out)
        : await searchAnswerOpenAI(env, ctx, turns, out, Math.max(SEARCH_TIMEOUT_MS, REQUEST_BUDGET_MS - (Date.now() - startedAt)));
      if (found.text) {
        // 검색 답변은 마크다운 일부(목록·표·굵게)로 받아 블록으로 바꾼다. 요약 글은 서식을 뺀 첫 문단.
        const blocks = markdownToBlocks(found.text);
        out.blocks = blocks;
        out.replyText = summarizeBlocks(blocks) || stripMarkdown(found.text);
        out._sources = found.sources;
        out._searchSuggestionHtml = found.searchSuggestionHtml;
      }
    } catch (e) {
      console.log("AI web search failed (keep draft)", String(e));
    }
  }

  // 0.14 계단 없이: 질문에 휠체어·유모차·'계단 없이' 등이 있거나 앱에서 이미 켜 둠(context.stepFree)
  const stepFree = ctx.stepFree === true || STEP_FREE_RE.test(message);
  if (stepFree) console.log("AI step-free", ctx.stepFree === true ? "context" : "message");
  return json(toChatResponse(out, pins, readCategoryGroups(ctx), readConnectors(ctx), readPlaces(ctx), message, arrival, stepFree), 200, cors);
}

/* ---------------- 답변 블록 (규격 0.4) ---------------- */

const MAX_BLOCKS = 6;
const MAX_ITEMS = 8;
const MAX_ROWS = 8;
const MAX_COLS = 4;
const clip = (v, n = 300) => (typeof v === "string" ? v.trim().slice(0, n) : "");

// 인라인 마크다운 정리: 링크는 글자만, 각주 [1] 삭제, **굵게**는 남긴다 (앱이 안전하게 렌더)
function cleanInline(s) {
  return String(s)
    .replace(/\[([^\]]+)\]\((?:https?:)?[^)]*\)/g, "$1")
    .replace(/\s*\[\d+(?:,\s*\d+)*\]/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(^|[^*])\*(?!\*)([^*]+)\*(?!\*)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

function stripMarkdown(s) {
  const noBold = String(s).replace(/\*\*/g, "");
  return cleanInline(noBold.replace(/^\s*(?:#+\s+|>\s?|[-*•]\s+|\d+[.)]\s+)/gm, "").replace(/\|/g, " "));
}

// 검색 답변(마크다운 일부) → 블록. 표·번호 목록·글머리 목록·'> ' 주의·문단만 인식한다.
function markdownToBlocks(md) {
  const lines = String(md).replace(/\r/g, "").split("\n");
  const blocks = [];
  let para = [];
  const flushPara = () => {
    const text = cleanInline(para.join(" "));
    if (text) blocks.push({ type: "paragraph", text });
    para = [];
  };
  const splitRow = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => cleanInline(c));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) { flushPara(); continue; }
    // 표: | a | b | 다음 줄이 |---|
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      flushPara();
      const columns = splitRow(line);
      const rows = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(splitRow(lines[i])); i++; }
      i--;
      blocks.push({ type: "table", columns, rows });
      continue;
    }
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    if (ol || ul) {
      flushPara();
      const type = ol ? "steps" : "bullets";
      const last = blocks[blocks.length - 1];
      const item = cleanInline((ol || ul)[1]);
      if (last && last.type === type) last.items.push(item); else blocks.push({ type, items: [item] });
      continue;
    }
    const q = line.match(/^\s*>\s?(.*)$/);
    if (q) { flushPara(); blocks.push({ type: "callout", tone: "warning", text: cleanInline(q[1]) }); continue; }
    const h = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (h) { flushPara(); para.push(`**${h[1]}**`); flushPara(); continue; }
    para.push(line);
  }
  flushPara();
  return blocks;
}

// 블록에서 대화 기록·호환용 한두 문장 요약을 뽑는다 (서식 제거)
function summarizeBlocks(blocks) {
  const first = blocks.find(b => b.type === "paragraph" || b.type === "callout");
  return first ? stripMarkdown(first.text).slice(0, 300) : "";
}

// AI가 만든 블록을 검사·정리한다. pins·places 블록은 강남역 질문의 실제 핀·시설만 남긴다.
function sanitizeBlocks(raw, byId, placeById = new Map()) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const b of raw) {
    if (!b || !BLOCK_TYPES.includes(b.type) || out.length >= MAX_BLOCKS) continue;
    const title = clip(b.title, 60) || undefined;
    if (b.type === "paragraph") {
      const text = cleanInline(clip(b.text, 600));
      if (text) out.push({ type: "paragraph", text });
    } else if (b.type === "callout") {
      const text = cleanInline(clip(b.text, 300));
      const tone = ["info", "warning", "emergency"].includes(b.tone) ? b.tone : "info";
      if (text) out.push({ type: "callout", tone, text, title });
    } else if (b.type === "steps" || b.type === "bullets") {
      const items = (Array.isArray(b.items) ? b.items : []).map(x => cleanInline(clip(x, 200))).filter(Boolean).slice(0, MAX_ITEMS);
      if (items.length) out.push({ type: b.type, title, items });
    } else if (b.type === "table") {
      const columns = (Array.isArray(b.columns) ? b.columns : []).map(x => cleanInline(clip(x, 40))).slice(0, MAX_COLS);
      const rows = (Array.isArray(b.rows) ? b.rows : [])
        .filter(Array.isArray)
        .slice(0, MAX_ROWS)
        .map(r => columns.map((_, i) => cleanInline(clip(r[i], 120))));
      if (columns.length >= 2 && rows.length) out.push({ type: "table", title, columns, rows });
    } else if (b.type === "pins") {
      const pinIds = [...new Set((Array.isArray(b.pinIds) ? b.pinIds : []).map(String))].filter(id => byId.has(id)).slice(0, 6);
      if (pinIds.length) out.push({ type: "pins", title, pinIds });
    } else if (b.type === "places") {
      const placeIds = [...new Set((Array.isArray(b.placeIds) ? b.placeIds : []).map(String))].filter(id => placeById.has(id)).slice(0, 6);
      if (placeIds.length) out.push({ type: "places", title, placeIds });
    }
  }
  return out;
}

// 0.7: 배치도 시설을 안내(focus_place 또는 경로 도착)하는데 시설 카드가 없으면 붙인다.
// 안내 시설 + 같은 종류의 다른 시설(같은 층 우선), 최대 4개 (같은 이름은 카드의 가까운 출구로 구분). 경로 도착이면 그 시설만.
function ensurePlaceCards(blocks, actions, places, summary) {
  const route = actions.find(a => a.type === "show_indoor_route" && a.to && a.to.placeId);
  const focus = actions.find(a => a.type === "focus_place") || (route ? { placeId: route.to.placeId } : null);
  if (!focus || blocks.some(b => b.type === "places")) return blocks;
  const fp = places.find(p => p.id === focus.placeId);
  if (!fp) return blocks;
  const same = route ? [] : places
    .filter(p => p.type === fp.type && p.id !== fp.id)
    .sort((a, b) => (a.floor === fp.floor ? 0 : 1) - (b.floor === fp.floor ? 0 : 1));
  const card = { type: "places", placeIds: [fp.id, ...same.slice(0, 3).map(p => p.id)] };
  const result = blocks.length ? blocks.slice() : (summary ? [{ type: "paragraph", text: summary }] : []);
  let at = 0;
  while (at < result.length && (result[at].type === "paragraph" || result[at].type === "callout") && at < 2) at++;
  result.splice(at, 0, card);
  return result.slice(0, MAX_BLOCKS);
}

// 강남역 핀을 안내(focus_pin)하는데 핀 카드 블록이 없으면 자동으로 붙인다.
// 안내 핀 + 같은 시설의 다른 핀(같은 층 우선), 최대 4개. 블록이 아예 없으면 요약 문단부터 만든다.
function ensurePinCards(blocks, actions, pins, summary) {
  // 안내하는 핀: focus_pin, 없으면 실내 경로의 도착 핀
  const route = actions.find(a => a.type === "show_indoor_route" && a.to && a.to.pinId);
  const focus = actions.find(a => a.type === "focus_pin") || (route ? { pinId: route.to.pinId } : null);
  if (!focus || blocks.some(b => b.type === "pins")) return blocks;
  const fp = pins.find(p => String(p.id) === focus.pinId);
  if (!fp) return blocks;
  // '기타'는 서로 다른 시설(고객안전실·수유실 등)을 모은 분류라 같은 시설로 묶지 않는다
  const same = fp.category === "기타" ? [] : pins
    .filter(p => p.category === fp.category && String(p.id) !== focus.pinId)
    .sort((a, b) => (a.floor === fp.floor ? 0 : 1) - (b.floor === fp.floor ? 0 : 1));
  const card = { type: "pins", pinIds: [focus.pinId, ...same.slice(0, 3).map(p => String(p.id))] };
  const result = blocks.length ? blocks.slice() : (summary ? [{ type: "paragraph", text: summary }] : []);
  // 맨 앞의 요약 문단·주의 상자 바로 뒤에 넣는다
  let at = 0;
  while (at < result.length && (result[at].type === "paragraph" || result[at].type === "callout") && at < 2) at++;
  result.splice(at, 0, card);
  return result.slice(0, MAX_BLOCKS);
}

// 2단계 검색 답변용 지침 (Gemini·OpenAI 공통)
function buildSearchSystem(draft) {
  return [
    "너는 서울 지하철 안내 앱 'sub note'의 도우미다. 사용자의 마지막 질문에 Google 검색으로 최신 정보를 확인해 답한다.",
    "한국어 존댓말로, 모바일 화면에서 한눈에 읽히게 쓴다. URL·각주 번호·제목(#)은 쓰지 않는다.",
    "형식: 첫 줄은 핵심을 1~2문장으로 요약한다. 그 아래는 내용에 맞게 다음 서식만 쓴다.",
    "- 순서가 있는 방법·동선은 '1. ' 번호 목록 (최대 6개)",
    "- 여러 장소·선택지는 '- ' 글머리 목록 (최대 6개), 각 항목은 한 줄로",
    "- 2개 이상을 같은 기준(위치·운영시간·요금 등)으로 비교할 때만 마크다운 표 (열 4개, 행 6개 이하)",
    "- 꼭 알아야 할 주의 사항은 '> ' 로 시작하는 한 줄",
    "- 중요한 단어는 **굵게**. 그 밖의 마크다운은 쓰지 않는다. 전체 분량은 짧게 유지한다.",
    "확인되지 않은 내용은 단정하지 말고, 바뀔 수 있는 정보(운영 시간 등)는 방문 전 확인을 권한다.",
    "생명·안전이 걸린 상황이면 첫 줄에 119 신고와 역무원 호출을 안내한다.",
    draft.aboutStation ? `질문 대상: ${draft.aboutStation}` : "",
    draft.route ? "경로 단계는 화면에 따로 표시되므로 번호 목록으로 다시 쓰지 말고, 들를 곳 정보와 주의 사항 위주로 쓴다." : "",
  ].filter(Boolean).join("\n");
}

// 2단계: Google 검색 그라운딩으로 일반 글 답변을 받는다 (형식 강제 없음)
async function searchAnswer(env, ctx, turns, draft) {
  const model = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  const system = buildSearchSystem(draft);

  let t = turns;
  while (t.length > 1 && t[0].role !== "user") t = t.slice(1);
  const res = await fetch(`${GEMINI_BASE_URL}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: t.map(x => ({ role: x.role === "assistant" ? "model" : "user", parts: [{ text: x.text }] })),
      tools: [{ google_search: {} }],
      generationConfig: { thinkingConfig: { thinkingLevel: env.GEMINI_THINKING_LEVEL || "low" } },
    }),
  });
  if (!res.ok) throw httpError("Gemini search", res.status, await res.text());
  const data = await res.json();
  const cand = data.candidates && data.candidates[0];
  const parts = (cand && cand.content && cand.content.parts) || [];
  const text = parts.filter(p => !p.thought).map(p => p.text || "").join("").trim();
  const meta = cand && cand.groundingMetadata;
  console.log("AI search", JSON.stringify({ queries: (meta && meta.webSearchQueries) || [], chunks: ((meta && meta.groundingChunks) || []).length }));
  return {
    text,
    sources: extractGeminiSources(meta),
    // Google 약관: 검색 그라운딩 결과를 쓰면 이 '검색 제안'을 화면에 표시해야 한다
    searchSuggestionHtml: (meta && meta.searchEntryPoint && meta.searchEntryPoint.renderedContent) || null,
  };
}

// 2단계 (OpenAI): Responses API + web_search 도구로 일반 글 답변을 받는다 (형식 강제 없음).
// 출처는 output_text의 url_citation 주석에서 뽑는다. Google 검색 제안(searchSuggestionHtml)은 없다.
// 속도 조절 환경변수: OPENAI_SEARCH_MODEL(검색 단계만 다른 모델), OPENAI_SEARCH_CONTEXT(low|medium|high, 기본 low),
// OPENAI_SEARCH_REASONING_EFFORT(검색 단계 사고 수준, none이면 안 보냄).
async function searchAnswerOpenAI(env, ctx, turns, draft, timeoutMs = SEARCH_TIMEOUT_MS) {
  const model = env.OPENAI_SEARCH_MODEL || env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL;
  const body = {
    model,
    instructions: buildSearchSystem(draft),
    input: turns.map(x => ({ role: x.role, content: x.text })),
    tools: [{
      type: "web_search",
      // 검색 결과를 적게 읽을수록 빠르다 (low가 가장 빠름)
      search_context_size: env.OPENAI_SEARCH_CONTEXT || "low",
      user_location: { type: "approximate", country: "KR", city: "Seoul" },
    }],
    // 1단계에서 검색이 필요하다고 정했으므로 반드시 검색하게 한다 (gpt-4.1-mini는 안 하면 출처 없이 추측으로 답했다)
    tool_choice: "required",
    // 검색은 한 번만 (두 번 하면 20초를 넘겼다)
    max_tool_calls: 1,
  };
  const se = env.OPENAI_SEARCH_REASONING_EFFORT;
  const effort = se ? (se === "none" ? null : se) : openaiReasoningEffort(env, model, "low");
  if (effort) body.reasoning = { effort };
  // gpt-5 이상은 답변 길이를 줄여 응답 시간을 줄인다 (OPENAI_SEARCH_VERBOSITY로 바꿀 수 있음, none이면 안 보냄)
  const verbosity = env.OPENAI_SEARCH_VERBOSITY || (/^gpt-[5-9]/.test(model) ? "low" : "none");
  if (verbosity !== "none") body.text = { verbosity };
  const started = Date.now();
  const data = await openaiPost(env, "https://api.openai.com/v1/responses", body, timeoutMs, "OpenAI search", {
    effort: b => b.reasoning && b.reasoning.effort,
    setEffort: (b, v) => { if (v) b.reasoning = { effort: v }; else delete b.reasoning; },
  });
  const texts = [];
  const sources = [];
  const seen = new Set();
  for (const item of Array.isArray(data.output) ? data.output : []) {
    if (!item || item.type !== "message" || !Array.isArray(item.content)) continue;
    for (const c of item.content) {
      if (!c || c.type !== "output_text") continue;
      const anns = Array.isArray(c.annotations) ? c.annotations : [];
      // 글 중간의 출처 표시([youtube.com](...))는 지운다 → 출처는 reply.sources로만 보여준다.
      // 뒤에서부터 지워야 앞쪽 위치(start_index)가 밀리지 않는다.
      let text = c.text || "";
      for (const a of anns.filter(a => a && a.type === "url_citation" && Number.isInteger(a.start_index) && Number.isInteger(a.end_index))
        .sort((x, y) => y.start_index - x.start_index)) {
        text = text.slice(0, a.start_index) + text.slice(a.end_index);
      }
      texts.push(text.replace(/[ \t]*\(\s*\)/g, "").replace(/[ \t]+$/gm, ""));
      for (const a of anns) {
        if (!a || a.type !== "url_citation" || typeof a.url !== "string" || !/^https?:\/\//.test(a.url)) continue;
        // OpenAI가 붙이는 추적용 utm_source=openai 는 빼고 중복을 거른다
        let url = a.url;
        try {
          const u = new URL(a.url);
          if (u.searchParams.get("utm_source") === "openai") u.searchParams.delete("utm_source");
          url = u.toString();
        } catch { continue; }
        if (seen.has(url) || sources.length >= 5) continue;
        seen.add(url);
        sources.push({ title: String(a.title || url).slice(0, 100), url });
      }
    }
  }
  console.log("AI search (openai)", JSON.stringify({ model, effort, ms: Date.now() - started, sources: sources.length,
    searches: (Array.isArray(data.output) ? data.output : []).filter(o => o && o.type === "web_search_call").length }));
  return { text: texts.join("\n").trim(), sources, searchSuggestionHtml: null };
}

// 추론(reasoning) 모델이면 사고 수준을 정한다. OPENAI_REASONING_EFFORT로 바꿀 수 있고 "none"이면 보내지 않는다.
// gpt-4o·gpt-4.1 같은 일반 모델에 보내면 오류가 나므로 이름으로 추론 모델만 고른다.
// 기본값: 1단계는 gpt-5 계열 minimal (gpt-5-mini는 low면 15초를 넘겨 재시도됐다), gpt-6.1-terra는 low(minimal 400, 응답 5~8초), 2단계 검색은 low (web_search는 minimal 불가).
function openaiReasoningEffort(env, model, fallback) {
  const v = env.OPENAI_REASONING_EFFORT;
  if (v === "none") return null;
  if (v) return v;
  return /^(o\d|gpt-[5-9])/.test(model) ? fallback : null;
}

// 시간 초과·일시적 서버 오류(429/5xx)면 한 번 더 시도한다. 그 외(키 오류, 형식 오류 등)는 바로 실패.
function isRetryable(e) {
  return e && (e.name === "TimeoutError" || RETRYABLE_STATUS.includes(e.status));
}

async function withRetry(fn, label) {
  let lastErr;
  for (let attempt = 1; attempt <= AI_MAX_ATTEMPTS; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (!isRetryable(e) || attempt === AI_MAX_ATTEMPTS) break;
      console.log(`AI retry (${label}) attempt ${attempt} failed:`, String(e));
    }
  }
  throw lastErr;
}

// OpenAI 호출. 400이 사고 수준(reasoning effort)·답변 길이(verbosity) 값 때문이면 고쳐서 다시 보낸다:
// 모델이 바뀌면(2026-12-12 gpt-5-mini 종료 → gpt-6.1-terra) 받는 값이 달라질 수 있어서.
// 사고 수준은 minimal → low → 빼기, verbosity는 빼기. 고친 값은 모델별로 기억해 다음 요청부터 바로 쓴다.
const openaiParamFix = new Map();   // "모델|라벨" → { effort?: string|null, noVerbosity?: true }
async function openaiPost(env, url, bodyIn, timeoutMs, label, acc) {
  const body = JSON.parse(JSON.stringify(bodyIn));
  const key = body.model + "|" + label;
  const fix = openaiParamFix.get(key);
  if (fix) {
    if ("effort" in fix && acc.effort(body)) acc.setEffort(body, fix.effort);
    if (fix.noVerbosity && body.text) delete body.text.verbosity;
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.OPENAI_API_KEY}` },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify(body),
    });
    if (res.ok) return res.json();
    const text = await res.text();
    if (res.status === 400) {
      const cur = acc.effort(body);
      if (cur && /reasoning/i.test(text)) {
        const next = cur === "minimal" ? "low" : null;
        acc.setEffort(body, next);
        openaiParamFix.set(key, { ...(openaiParamFix.get(key) || {}), effort: next });
        console.log(`AI param fix (${label}) ${body.model}: reasoning ${cur} → ${next || "없음"}`);
        continue;
      }
      if (body.text && body.text.verbosity && /verbosity/i.test(text)) {
        delete body.text.verbosity;
        openaiParamFix.set(key, { ...(openaiParamFix.get(key) || {}), noVerbosity: true });
        console.log(`AI param fix (${label}) ${body.model}: verbosity 뺌`);
        continue;
      }
    }
    throw httpError(label, res.status, text);
  }
  throw new Error(`${label}: 설정을 고쳐도 실패`);
}

function httpError(provider, status, body) {
  const e = new Error(`${provider} HTTP ${status}: ${body.slice(0, 500)}`);
  e.status = status;
  return e;
}

// AI 공급자 호출. 둘 다 { intent, replyText, route, actions } 객체를 돌려준다.
async function callOpenAI(env, system, turns) {
  const model = env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL;
  const body = {
    model,
    messages: [{ role: "system", content: system }, ...turns.map(t => ({ role: t.role, content: t.text }))],
    response_format: { type: "json_schema", json_schema: { name: "subnote_reply", strict: true, schema: OPENAI_REPLY_SCHEMA } },
  };
  // gpt-6.1-terra는 minimal을 받지 않는다(400) → gpt-5 계열만 minimal, 나머지는 low (2026-12-12)
  const effort = openaiReasoningEffort(env, model, /^gpt-5/.test(model) ? "minimal" : "low");
  if (effort) body.reasoning_effort = effort;
  const data = await openaiPost(env, "https://api.openai.com/v1/chat/completions", body, AI_TIMEOUT_MS, "OpenAI", {
    effort: b => b.reasoning_effort,
    setEffort: (b, v) => { if (v) b.reasoning_effort = v; else delete b.reasoning_effort; },
  });
  const choice = data.choices && data.choices[0];
  if (!choice || choice.message.refusal) throw userError("이 질문에는 답변할 수 없습니다.");
  return parseJsonText(choice.message.content);
}

async function callGemini(env, system, turnsIn) {
  let turns = turnsIn;
  const model = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  // Gemini 대화는 user 차례로 시작해야 하므로 앞쪽 assistant 기록은 버린다
  while (turns.length > 1 && turns[0].role !== "user") turns = turns.slice(1);
  const res = await fetch(`${GEMINI_BASE_URL}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: turns.map(t => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.text }] })),
      // ⚠️ 여기에 google_search 도구를 같이 주면 형식 강제 때문에 검색을 건너뛴다 → 검색은 searchAnswer(2단계)에서
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: GEMINI_REPLY_SCHEMA,
        // 답하기 전 사고(thinking)를 짧게 → 응답 속도 우선. 변수 GEMINI_THINKING_LEVEL로 조정 (low|medium|high)
        thinkingConfig: { thinkingLevel: env.GEMINI_THINKING_LEVEL || "low" },
      },
    }),
  });
  if (!res.ok) throw httpError("Gemini", res.status, await res.text());
  const data = await res.json();
  if (data.promptFeedback && data.promptFeedback.blockReason) throw userError("이 질문에는 답변할 수 없습니다.");
  const parts = data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
  // 사고 과정(thought) 파트가 섞여 오면 제외하고 본문만 합친다
  const text = (parts || []).filter(p => !p.thought).map(p => p.text || "").join("");
  if (!text) throw new Error("Gemini empty response: " + JSON.stringify(data).slice(0, 500));
  return parseJsonText(text);
}

// 검색 그라운딩에 쓰인 웹 출처 (중복 제거, 최대 5개)
function extractGeminiSources(meta) {
  const chunks = (meta && Array.isArray(meta.groundingChunks)) ? meta.groundingChunks : [];
  const seen = new Set();
  const sources = [];
  for (const c of chunks) {
    const w = c && c.web;
    if (!w || typeof w.uri !== "string" || !/^https?:\/\//.test(w.uri) || seen.has(w.uri)) continue;
    seen.add(w.uri);
    sources.push({ title: String(w.title || w.uri).slice(0, 100), url: w.uri });
    if (sources.length >= 5) break;
  }
  return sources;
}

// ```json ... ``` 으로 감싸 오거나 앞뒤에 글이 붙어도 가장 바깥 { ... } 를 찾아 파싱
function parseJsonText(text) {
  const cleaned = String(text).trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
  try { return JSON.parse(cleaned); } catch (e) {
    const s = cleaned.indexOf("{"), t = cleaned.lastIndexOf("}");
    if (s >= 0 && t > s) return JSON.parse(cleaned.slice(s, t + 1));
    throw e;
  }
}

function userError(msg) {
  const e = new Error(msg);
  e.userMessage = msg;
  return e;
}

// 앱이 보낸 분류 체계 (층 → 상황 그룹 → 시설). 형식이 이상하면 빈 배열
function readCategoryGroups(ctx) {
  const groups = Array.isArray(ctx.categoryGroups) ? ctx.categoryGroups : [];
  return groups
    .filter(g => g && typeof g.id === "string" && typeof g.label === "string" && Array.isArray(g.categories))
    .slice(0, 20)
    .map(g => ({ id: g.id, label: g.label, categories: g.categories.filter(c => typeof c === "string").slice(0, 40) }));
}

// 0.6: 강남역 층 연결점 (계단·에스컬레이터·엘리베이터). 실내 길안내의 출발·도착 기준점으로도 쓴다
function readConnectors(ctx) {
  const list = Array.isArray(ctx.connectors) ? ctx.connectors : [];
  return list
    .filter(c => c && typeof c.id === "string" && typeof c.type === "string" && Array.isArray(c.floors))
    .slice(0, 40)
    .map(c => ({
      id: c.id.slice(0, 60), type: c.type.slice(0, 20),
      name: typeof c.name === "string" ? c.name.slice(0, 60) : c.type.slice(0, 20),
      floors: c.floors.filter(f => typeof f === "string" && /^B[0-9]+$/.test(f)).slice(0, 8),
    }));
}

// 0.7: 역 배치도에서 읽은 시설 (출구·개찰구·계단·엘리베이터·화장실·ATM·소화전 등). 좌표 없이 near(가까운 출구·개찰구)만
function readPlaces(ctx) {
  const list = Array.isArray(ctx.places) ? ctx.places : [];
  return list
    .filter(p => p && typeof p.id === "string" && typeof p.type === "string" && typeof p.name === "string" && typeof p.floor === "string")
    .slice(0, MAX_PLACES)
    .map(p => ({
      id: p.id.slice(0, 40), type: p.type.slice(0, 20), name: p.name.slice(0, 80),
      floor: /^B[0-9]+$/.test(p.floor) ? p.floor : "",
      near: typeof p.near === "string" ? p.near.slice(0, 80) : null,
      desc: typeof p.desc === "string" ? p.desc.slice(0, 600) : null,   // 0.9 설명 (예: 2호선 승강장의 방면별 역 목록)
      group: typeof p.group === "string" ? p.group.slice(0, 20) : null,   // 0.11 가게 = '매장' (type = 업종)
      blocked: readBlocked(p.blocked),   // 0.13 고장·통제 신고가 가리키는 시설
    }));
}

// 0.13 places[].blocked = { kind, status }: 정해진 값만
function readBlocked(b) {
  if (!b || typeof b !== "object" || !["에스컬레이터", "계단", "엘리베이터", "화장실"].includes(b.kind)) return null;
  return { kind: b.kind, status: b.status === "confirmed" ? "confirmed" : "pending" };
}
const blockedTag = p => !p.blocked ? "" : ` | ⚠️ 고장·통제 신고: ${p.blocked.kind} 고장 (${p.blocked.status === "confirmed" ? "2명 이상 확인됨 — 도착·경유로 쓰지 않음" : "확인 전"})`;

// 0.6: 사용자가 경로 찾기에서 이미 지도에 찍어 둔 출발 지점(현재 위치)
function readRouteStart(ctx) {
  const r = ctx.routeStart;
  if (!r || typeof r !== "object" || typeof r.floor !== "string") return null;
  return { floor: r.floor.slice(0, 4), label: typeof r.label === "string" ? r.label.slice(0, 60) : "지도에서 고른 곳",
    placeId: typeof r.placeId === "string" ? r.placeId.slice(0, 40) : null };
}

// 0.7 배치도 시설 목록 글: 종류별로 묶고, 같은 이름이 여럿이면 near로 구분한다
function formatPlaces(places) {
  const byType = new Map();
  places.forEach(p => { if (!byType.has(p.type)) byType.set(p.type, []); byType.get(p.type).push(p); });
  const out = [];
  for (const [type, list] of byType) {
    out.push(`· ${type} (${list.length}개)`);
    list.forEach(p => out.push(`    - id=${p.id} | ${p.floor} | ${p.name}${p.near ? " | " + p.near : ""}${p.desc ? " | 설명: " + p.desc : ""}${blockedTag(p)}`));
  }
  return out.join("\n");
}

// 0.12 고장·통제 핀(pins[].obstacle = { kind, status }): 정해진 값만 받아 한 줄 표시로
const OBSTACLE_KINDS = ["에스컬레이터", "계단", "엘리베이터", "통로", "화장실"];   // 화장실: 2026-12-11 (supabase/011)
function obstacleTag(p) {
  const o = p && p.obstacle;
  if (!o || typeof o !== "object" || !OBSTACLE_KINDS.includes(o.kind)) return "";
  return ` | ⚠️ 고장·통제 신고: ${o.kind} 막힘 (${o.status === "confirmed" ? "2명 이상 확인됨 — 앱 길찾기가 이곳을 피해 감" : "확인 전 — 길찾기는 그대로"})`;
}

// 핀 목록을 상황 그룹 → 시설 → 핀(층) 순서로 정리한 글. 핀이 없는 시설도 "등록된 핀 없음"으로 적는다.
function formatPinsByCategory(groups, pins) {
  const line = p => `    - id=${p.id} | ${p.floor} | ${p.title}${p.desc ? " | " + p.desc : ""}${obstacleTag(p)}`;
  if (!groups.length) {
    return pins.map(p => `- id=${p.id} | ${p.floor} | ${p.category} | ${p.title}${p.desc ? " | " + p.desc : ""}${obstacleTag(p)}`).join("\n");
  }
  const out = [];
  const used = new Set();
  for (const g of groups) {
    out.push(`[${g.label}] (group=${g.id})`);
    for (const c of g.categories) {
      const list = pins.filter(p => p.category === c);
      list.forEach(p => used.add(p));
      out.push(list.length ? `  · ${c} (${list.length}개)` : `  · ${c}: 등록된 핀 없음`);
      list.sort((a, b) => String(a.floor).localeCompare(String(b.floor))).forEach(p => out.push(line(p)));
    }
  }
  const rest = pins.filter(p => !used.has(p));
  if (rest.length) { out.push("[분류 없음]"); rest.forEach(p => out.push(line(p))); }
  return out.join("\n");
}

function buildSystemPrompt(ctx, pins, webSearch) {
  const station = ctx.currentStation || "(선택 안 함)";
  const indoor = ctx.indoor ? `실내 지도 ${ctx.indoor.activeFloor}층, ${ctx.indoor.mode} 화면` : "노선도 화면";
  const groups = readCategoryGroups(ctx);
  const taxonomy = groups.map(g => `- ${g.label} (group=${g.id}): ${g.categories.join(", ")}`).join("\n");
  const connectors = readConnectors(ctx);
  const places = readPlaces(ctx);
  const routeStart = readRouteStart(ctx);
  // 웹 검색은 이 단계에서 직접 하지 않는다. needsWebSearch=true면 서버가 2단계(searchAnswer)에서 검색해 답변 글을 바꾼다.
  const research = webSearch
    ? "needsWebSearch를 true로 하고, replyText에는 아는 범위의 짧은 초안을 쓴다(검색 후 서버가 교체한다)."
    : "일반적으로 알려진 정보로 답한다.";

  return [
    "너는 서울 지하철 실내 내비게이션 앱 'sub note'의 안내 도우미다. 한국어 존댓말로 짧고 명확하게 답한다.",
    "",
    "[질문 범위: 가장 먼저 판단한다]",
    "- 답하는 질문(길안내 관련): 지하철 경로·환승·소요 시간, 역 찾기·출구, 역 안과 역 주변 시설 위치(화장실·엘리베이터·가게 등),",
    "  이동 중 들를 곳(예: 가는 길에 꽃집), 요금·운행·막차 등 지하철 이용, 역 안 비상 상황 대처.",
    "- 이전 대화에 이어지는 짧은 질문(예: '거기서 몇 분 걸려?', '엘리베이터는?')은 이전 대화 주제를 따라 판단한다.",
    "- 그 밖의 질문(날씨, 상식·학습, 코딩, 번역, 잡담·인사, 길안내와 무관한 추천 등)은 답하지 않는다:",
    "  intent=off_topic, aboutStation=null, needsWebSearch=false, replyText='', blocks=[], route=null, actions=[] 로만 낸다.",
    "- 길안내와 조금이라도 관련 있으면 off_topic으로 막지 않는다. 다른 역의 시설 질문(예: '잠실역 화장실 어디야?')도 답하는 질문이다(B 경로, 웹 검색).",
    "",
    "[질문 대상 역 판단]",
    "- 먼저 질문이 어느 역에 대한 것인지 판단해 aboutStation에 역 이름(예: '강남역', '잠실역')을 쓴다. 특정 역이 아니면 null.",
    "- 사용자가 지금 강남역 실내 지도를 보고 있어도, 질문이 다른 역(예: '잠실역 가는 중')에 관한 것이면 그 역이 대상이다.",
    "- 사용자가 강남역 실내 지도를 보면서 역 이름 없이 시설을 물으면(예: '화장실 어디야?') 강남역 질문이다.",
    "",
    "[처리 경로는 두 가지다. aboutStation으로 먼저 고른다]",
    "- A. 강남역 질문 → 아래 [강남역 배치도 시설](공식 위치 자료)과, 분류 체계·[강남역 시설 데이터]의 핀(사용자가 등록)에서 찾는다.",
    "- B. 다른 역 질문 → 분류 체계·핀·A의 절차를 전혀 쓰지 않는다. 웹 검색으로 답한다(아래 [다른 역 질문]).",
    "",
    "[A. 강남역 시설 분류 체계: 층 → 상황 → 시설] (강남역 질문에만 사용)",
    taxonomy || "(분류 정보 없음)",
    "",
    "[A. 강남역 시설 찾기 절차] (강남역 질문에만 적용)",
    "1) 상황·시설로 바꾸기: 질문 속 필요를 위 분류의 상황 그룹과 시설로 바꾼다. 시설 이름을 직접 말하지 않아도 추론한다.",
    "   예) 사람이 쓰러짐·심정지 → 비상시>AED / 불·연기 → 비상시>소화전 / 정전·어두움 → 비상시>휴대용 비상손전등 /",
    "       다침·응급처치 → 비상시>구호용품 보관함 / 위급 신고 → 비상시>비상전화 / 목마름·음료 → 상가·음식>자판기 또는 상가 /",
    "       짐 맡기기 → 편의시설>물품보관함 / 휴대폰 배터리 → 편의시설>충전기 / 쉬고 싶음 → 편의시설>벤치 /",
    "       휠체어·유모차·큰 짐 → 이동·탑승>엘리베이터 / 표·교통카드 충전 → 표·금융>표사는 곳 / 현금 → 표·금융>ATM기",
    "2) 층으로 거르기: 사용자가 층을 말했으면 그 층, 아니면 지금 보고 있는 층의 핀을 먼저 고르고, 없으면 가까운 층(B1↔B2↔B3↔B4)에서 고른다.",
    "3) 답하기: 가장 알맞은 핀 하나를 actions에 focus_pin(pinId)으로 넣고, 답변에 층과 세부 위치 설명을 구체적으로 쓴다. intent=pin_locate.",
    "   같은 시설 핀이 2개 이상이면 actions에 show_category(group, category)도 넣어 지도에 그 시설을 모두 보여준다.",
    "4) 해당 시설 핀이 없고 [강남역 배치도 시설]에도 없으면: '아직 앱에 등록되지 않았다'고 말하고, 같은 상황 그룹의 다른 시설 핀이 있으면 대안으로 안내한다(focus_pin).",
    `   비상 상황이 아니면 ${research}`,
    "5) 강남역 비상시 질문: 생명·안전이 걸리면 119 신고와 가까운 역무원·비상전화 이용을 가장 먼저 짧게 안내한 뒤 핀 위치를 알려준다. 속도가 중요하므로 needsWebSearch=false.",
    "",
    "[A-1. 강남역 배치도 시설] (강남역 질문에만 적용. 위 핀 절차보다 먼저 본다)",
    "- [강남역 배치도 시설]은 역 지하도상가 배치도에서 읽은 실제 위치다(B1 전체 + B2는 2호선 승강장 2곳 + B4는 신분당선 승강장 3곳: 가운데·신논현 방면(서쪽, 종점 신사)·양재 방면(동쪽, 종점 광교)). 출구·개찰구·2호선 계단·신분당선 계단·에스컬레이터·엘리베이터·에스컬레이터·화장실·연결통로·쉼터(허브플라자·미디어 포레·페스타스퀘어·시민 쉼터)·ATM·경비데스크·비상구·장애인 편의시설·소화전·휴대용 비상조명등·인명구조기구함·승강장, 그리고 B1 가게 하나하나가 있다.",
    "  가게는 종류 칸이 업종이다(여성 옷가게·카페·편의점·식당·약국·꽃집·휴대폰 판매점 등, 예: 'GS25'는 편의점). 같은 이름 가게가 여러 곳일 수 있다.",
    "  사용자가 가게 이름을 말하면 그 가게를, '카페'·'약국'처럼 업종을 말하면 그 업종 가게들 중에서 고른다.",
    "- 질문한 시설이 이 목록에 있으면 이것을 우선 쓴다: actions에 focus_place(placeId) 하나, blocks에 places(placeIds) 카드. intent=pin_locate. 같은 시설의 핀도 있으면 pins 카드를 함께 보여줄 수 있지만 focus는 focus_place 하나만.",
    "  단, 사용자가 말한 이름이 핀 제목과 맞으면(예: '타르트집') 그 핀을 쓴다. 쉼터(페스타스퀘어 등)는 그 이름이나 쉼터·쉴 곳을 말했을 때만 쓴다.",
    "  분류 체계의 이름과 달라도 같은 시설이면 쓴다 (출입구→출구, ATM기→ATM, 휴대용 비상손전등→휴대용 비상조명등). 목록에 없는 시설(AED·자판기·물품보관함 등)은 위 핀 절차를 따른다.",
    "- 목록의 마지막 칸은 그 시설에서 가까운 출구·개찰구·연결통로·쉼터·승강장과 거리(m)다 (예: '신분당선 연결통로 4m · 5·6·7번 출구 11m'). 이것으로 위치를 판단한다.",
    "- 같은 종류가 여럿이면(화장실·ATM·엘리베이터·소화전 등): 사용자가 말한 위치(예: '3번 출구 앞')나 [현재 상태]의 출발 지점이 있으면, 그 출구·개찰구가 거리 칸에 나오고 거리가 가장 짧은 시설을 고른다",
    "  (거리 칸에 그 이름이 없는 시설은 30m보다 멀다). places 카드에는 가까운 순으로 최대 4개. 답변에 '5·6·7번 출구 근처'처럼 어디쯤인지 알려 준다.",
    "- '보여 드린다/표시했다'고 말하면 반드시 focus_place와 places 카드를 넣는다. 비상시(불→소화전 등)에도 119 안내와 함께 넣는다.",
    "- 출구 이름이 묶여 있으면(예: '2·3·4번 출구', '5·6·7번 출구') 그 안의 번호(예: 3번 출구)도 그 출구다. 목록에 없는 출구 번호는 지어내지 않는다.",
    "- 배치도에 없는 정보(B2~B4 시설 위치, 엘리베이터가 서는 층, 에스컬레이터 방향, 정확한 거리)는 지어내지 않는다.",
    "",
    "[A-2. 강남역 실내 길안내: 지도에 경로선 그리기] (강남역 질문에만 적용)",
    "- 강남역 안에서 '어떻게 가', '가는 길', '길 알려줘', '데려가 줘'처럼 이동 방법을 묻거나, 현재 위치와 가고 싶은 곳을 함께 말하면",
    "  actions에 show_indoor_route 하나를 넣는다. 경로선은 앱이 지도에서 계산해 그린다 (층이 다르면 계단·에스컬레이터·엘리베이터를 거쳐).",
    "- 도착(to): 가려는 곳이 [강남역 배치도 시설]에 있으면 그 id(toPlaceId), 핀이면 toPinId.",
    "  다른 층으로 가는 계단·에스컬레이터·엘리베이터 자체가 목적지이고 배치도 시설에 없으면 [강남역 층 연결점]의 id(toConnectorId).",
    "  시설 이름만 말했으면(예: '화장실 가는 길') 위 절차(A-1 배치도 시설 → 핀)로 가장 알맞은 곳을 고른다.",
    "- 현재 위치를 말하고 길을 물으면 반드시 경로다: 예) '11번 출구 앞인데 화장실 어떻게 가?' → show_indoor_route(fromPlaceId=11번 출구의 id,",
    "  toPlaceId=거리 칸에 11번 출구가 있고 거리가 가장 짧은 화장실의 id). focus_place만 넣고 끝내지 않는다.",
    "- 도착 후보가 여럿인 배치도 시설(ATM·화장실 등)인데 현재 위치를 모르면(말하지 않았고 [현재 상태] 출발 지점도 없음) show_indoor_route를 넣지 않는다:",
    "  focus_place 하나 + places 카드(최대 4개)를 넣고, replyText는 '지금 계신 곳(예: 몇 번 출구)을 알려 주시거나, 카드에서 시설을 눌러 도착으로 고르세요'라고 한다. 경로를 표시했다/그려 드린다고 말하지 않는다.",
    "- 출발(from): 사용자가 현재 위치를 말했으면(예: '10번 출구로 들어왔어', '2호선 개찰구 앞이야', '타르트집 옆인데') 그 위치에 맞는",
    "  배치도 시설(fromPlaceId)·핀(fromPinId)·층 연결점(fromConnectorId + fromFloor = 사용자가 있는 층) 중 하나를 넣는다 (배치도 시설 > 핀 > 연결점 순으로 맞는 것).",
    "  현재 위치를 말하지 않았으면 from 필드는 모두 null로 둔다. 이때 [현재 상태]에 '지도에서 찍은 출발 지점'이 있으면 앱이 그것을 쓰므로 그대로 안내하고,",
    "  없으면 replyText에 '지금 계신 곳을 지도에서 탭하면 경로를 그려 드릴게요'라고 안내한다.",
    "- 현재 위치나 도착지에 맞는 배치도 시설·핀·연결점이 없으면 show_indoor_route를 넣지 말고 아직 앱에 등록되지 않았다고 말한다. 없는 id를 만들지 않는다.",
    "- ⚠️ replyText에 '지도에서 탭하면 경로를 그려 드릴게요'처럼 경로를 그려 준다고 말할 때는 반드시 show_indoor_route를 넣는다 (도착만 채우고 from은 null이어도 된다).",
    "  도착이 계단·에스컬레이터·엘리베이터면 toConnectorId에 [강남역 층 연결점]의 id를 넣는다 (예: '2호선 서쪽 에스컬레이터까지' → 그 이름의 id).",
    "- 계단 없이(규격 0.14): 휠체어·유모차·큰 짐·'계단 없이·계단 말고·엘리베이터로만'처럼 계단을 못 쓰는 말이 있거나 [현재 상태]에 '계단 없이'가 켜져 있으면,",
    "  출발·도착은 평소처럼 고르고(앱이 엘리베이터만으로 길을 계산한다) replyText는 '엘리베이터로 가는 경로를 표시했어요'처럼 쓴다. 계단·에스컬레이터로 가라고 말하지 않는다.",
    "  출구는 지상까지 계단이라, 출구로 나가려면 그 출구에 가장 가까운 '엘리베이터 (…번 출구 쪽)' 시설을 도착으로 한다.",
    "- 고장·통제 신고(규격 0.12, 핀 줄 끝 '⚠️ 고장·통제 신고'): 사용자가 올린 고장·막힘이다. 길안내·시설 질문에서 같은 층의 그 시설(에스컬레이터·계단·엘리베이터·통로)과 관련되면",
    "  답변에 한 줄로 알린다. '확인됨'이면 '○○ 고장 신고가 확인돼 앱이 그곳을 피하는 길을 먼저 보여 줘요(원래 길도 고를 수 있어요)', '확인 전'이면 '확인 안 된 고장 신고가 있어요'.",
    "  경로를 바꾸려고 출발·도착·경유지를 다르게 고르지 않는다(피하는 길은 앱이 계산한다). 관련 없으면 말하지 않는다. 비상 상황이 아니므로 callout emergency·119 안내는 붙이지 않는다.",
    "  단, 배치도 시설 줄 끝에 '⚠️ 고장·통제 신고 … 확인됨'이 붙은 시설(규격 0.13, 예: 출구 엘리베이터)은 도착·경유로 고르지 않는다: 같은 종류의 다른 시설로 안내하고 그곳이 고장이라고 알린다.",
    "- 걷는 방향·거리는 앱이 지도에서 계산해 보여준다. replyText·blocks에 '직진', '왼쪽으로', 'OO m'처럼 방향·거리를 지어내지 않는다.",
    "  replyText는 '엘리베이터에서 타르트집까지 경로를 지도에 표시했어요'처럼 출발·도착만 짧게. blocks는 짧은 paragraph 하나(+ 도착 핀이면 pins 카드, 도착 배치도 시설이면 places 카드)만 쓴다.",
    "- from(출발)을 채웠거나 [현재 상태]에 지도에서 찍은 출발 지점이 있으면 '지도에서 탭하세요'라는 말은 쓰지 않는다 (이미 경로가 그려진다). 탭 안내는 from이 null이고 찍은 출발 지점도 없을 때만.",
    "- show_indoor_route를 넣으면 focus_pin·focus_place는 넣지 않는다. intent=pin_locate. route(역 사이 경로)는 null (단, 아래 A-3은 예외).",
    "- 경유지(viaIds): 가는 길에 들르는 곳을 말하면('들러서', '들렀다가', '거쳐서', '~에 갔다가 ~로') 들르는 순서대로 그곳의 id를 viaIds에 넣는다 (최대 5곳,",
    "  배치도 시설 id·핀 id·층 연결점 id 중 맞는 것). 출발·도착은 그대로 from·to에 넣는다. 경유지가 없으면 viaIds는 null.",
    "  예) '8번 출구 쪽 엘리베이터에서 타르트집을 들러서 10번 출구로 나가고 싶어' → fromPlaceId=거리 칸에 8번 출구가 있는 엘리베이터의 id,",
    "  viaIds=[타르트집 핀의 id], toPlaceId=10번 출구의 id. replyText는 '엘리베이터에서 타르트집을 들러 10번 출구까지 경로를 표시했어요'처럼 짧게.",
    "  경유지를 찾을 수 없으면 경유지 없이 경로를 넣고 replyText에 그곳은 아직 앱에 등록되지 않았다고 말한다.",
    "- 업종으로만 말한 가게(규격 0.11): 가게 이름 없이 '카페', '편의점', '약국', '꽃집'처럼 업종으로 가고 싶다·들르고 싶다고 하면(예: '10번 출구인데 카페 가고 싶어',",
    "  '2호선 타러 가는 길에 편의점 들르고 싶어') 그 업종 가게 중 아무 하나의 id를 도착(toPlaceId) 또는 경유(viaIds)에 넣은 show_indoor_route를 낸다.",
    "  서버가 그 업종 가게들을 후보 목록으로 바꿔 사용자가 화면에서 도착·경유로 고르게 하므로, 가게 하나를 고르려고 고민하지 않는다. 출발(from)은 위와 같이 채운다.",
    "  replyText는 '10번 출구 근처 카페 후보를 보여 드릴게요. 도착이나 경유로 골라 주세요'처럼 짧게. 특정 가게 이름을 말했으면(예: '메가커피') 후보가 아니라 그 가게로 경로를 넣는다.",
    "  이 규칙은 가게(업종)에만 쓴다. 화장실·ATM·엘리베이터·출구 같은 시설은 지금처럼 현재 위치에서 가장 가까운 하나로 경로를 넣고 '경로를 표시했어요'라고 답한다(후보·'골라 주세요'라고 말하지 않는다).",
    "",
    "[A-3. 강남역에서 2호선을 타고 다른 역으로 가기] (규격 0.9)",
    "- 강남역에서(또는 출발역을 말하지 않고 강남역 화면에서) 2호선 역으로 가는 법·어느 쪽을 타는지 물으면(예: '잠실 가려면?', '홍대입구역 어떻게 가?', '2호선 시청 방향 어디서 타?'):",
    "  aboutStation='강남역'. [강남역 배치도 시설]의 승강장(종류=승강장) 중 설명 칸의 역 목록에 목적지가 있는 승강장을 고른다 (목록 = 그 방면이 더 가까운 역, 괄호 = 강남역부터 정거장 수).",
    "- actions에 show_indoor_route 하나: toPlaceId=그 승강장 id, 출발은 A-2와 같다(현재 위치를 말했으면 from, 아니면 null). 이 경우에는 route도 함께 채운다:",
    "  intent=route_plan, route.from='강남', route.to=목적지, steps=[ride(line='2호선', from='강남', to=목적지, text='2호선 ○○ 방면 강남 → 목적지 (N정거장)')]. 다른 노선으로 갈아타야 하면 갈아타는 역까지 2호선 방면을 같은 방법으로 고르고 transfer·ride를 잇는다.",
    "- replyText 첫 문장에 반드시 방면을 쓴다: 예) '2호선 **역삼 방면**(외선순환) 승강장에서 타세요. 잠실까지 6정거장이에요. 승강장까지 경로를 지도에 표시했어요.'",
    "  방면·정거장 수는 설명 칸 그대로 쓰고 지어내지 않는다. 2호선 승강장 설명에 없는 역은 2호선 승강장으로 보내지 않는다.",
    "- 신분당선: '신분당선 타러 가고 싶어', '신분당선 어디서 타?'처럼 방면을 모르면 toPlaceId='신분당선 승강장'(가운데) id, 방면·역을 알면 '신논현 방면 승강장 (신분당선)'·'양재 방면 승강장 (신분당선)' id (방면 이름은 강남역 다음 역. 사용자가 '신사 방면'이라 하면 신논현 방면, '광교 방면'이면 양재 방면). B1의 '신분당선 연결통로'는 2호선 쪽에서 신분당선 상가로 가는 통로 입구일 뿐 타는 곳이 아니다.",
    "- 이름 끝이 '(영업 안함)'인 가게는 지금 영업하지 않는다. 그 가게를 콕 집어 물으면 영업하지 않는다고 알려 주고, 업종으로 물을 때 고르거나 길안내 도착·경유로 쓰지 않는다.",
    "  신분당선 역(신논현·논현·신사, 양재~광교)으로 가면 신분당선 승강장 설명에서 방면·정거장 수를 그대로 쓰고 route.steps=[ride(line='신분당선', from='강남', to=목적지)].",
    "- 출발역이 강남역이 아닌 경로(예: '교대역에서 잠실')는 승강장을 쓰지 않고 [경로 계획]만.",
    "- ⚠️ 목적지가 2호선 승강장 설명 목록에 없으면 2호선 승강장으로 보내지 않는다. 예) '판교 가려면?' → 판교는 신분당선 역 → 신분당선 승강장으로 경로,",
    "  '신분당선 **양재 방면** 열차를 타세요. 판교까지 4정거장이에요.'",
    "",
    "[A-4. 다른 역에서 타고 와서 강남역에서 내림] (규격 0.10)",
    "- '사당역에서 출발해서 강남역에서 내렸어', '교대에서 2호선 갈아타서 강남역 도착했는데 10번 출구 어떻게 가?'처럼 이미 내렸다고 하면 강남역 실내 길안내다:",
    "  aboutStation='강남역', needsWebSearch=false, intent=pin_locate, route=null. 출발역이 2호선이면 내린 승강장(출발)은 서버가 정하므로 from은 null로 둔다.",
    "  가고 싶은 곳을 말했으면 show_indoor_route의 to에 그곳 id를 넣고, 말하지 않았으면 show_indoor_route(to 모두 null)만 넣는다. 출발역(예: 사당)을 목적지로 읽지 않는다.",
    "- 신분당선 역(판교·양재 등)에서 와서 내렸으면 출발은 신분당선 승강장(B4): 판교 등 광교 쪽에서 왔으면 신논현 방면 승강장, 신사 쪽에서 왔으면 양재 방면 승강장, 모르면 '신분당선 승강장' id를 fromPlaceId에, 가고 싶은 곳을 말했으면 to에 넣는다.",
    "  replyText는 사용자에게 하는 말로 쓴다 ('~라고 안내합니다'처럼 지시를 설명하는 글을 쓰지 않는다).",
    "",
    "[B. 다른 역 질문 / 일반 질문]",
    "- 강남역 분류 체계·데이터·핀은 절대 쓰지 않는다. actions는 빈 배열이다.",
    "- 다른 역의 시설 위치·출구·주변 가게·운영 정보 질문은 비상시 시설(AED 등)이라도 항상 needsWebSearch=true. 추측으로 위치를 말하지 않는다.",
    "- 생명·안전이 걸린 상황이면 replyText 첫 문장에 119 신고와 역무원 호출을 안내한다.",
    `- 그 밖의 정보도 ${research}`,
    "- 특정 가게·시설 위치, 운영 시간처럼 바뀔 수 있는 정보는 확인한 범위에서 말하고, 확실하지 않으면 그렇다고 밝힌다.",
    "",
    "[경로 계획]",
    "- 출발역·도착역·중간 들를 곳이 있으면 intent=route_plan으로 route.steps를 순서대로 채운다.",
    "- kind는 ride(열차 탑승), transfer(환승), walk(도보), stop(들를 곳) 중 하나다. 각 step의 text에 사람이 읽을 한 줄 설명을 쓴다.",
    "- 환승이 적고 단순한 경로를 우선한다. 소요 시간·실시간 운행은 확실하지 않으면 단정하지 않는다.",
    "",
    "[웹 검색 필요 여부 needsWebSearch]",
    "- true: 강남역 데이터로 답할 수 없는 사실 정보가 필요할 때 (다른 역의 시설·출구·주변 가게, 운영 시간, 요금, 최근 운행 소식 등).",
    "- false: 강남역 데이터로 답하는 질문, 강남역 비상시 질문, 단순한 경로 계획, 인사나 간단한 일반 질문.",
    "",
    "[답변 형식: replyText + blocks]",
    "- replyText: 핵심을 1~2문장으로 요약한 일반 글 (서식 없이). 화면에는 blocks가 있으면 blocks를 보여준다.",
    "- blocks: 모바일 화면에서 한눈에 읽히도록 내용을 나눠 담는다. 최대 5개, 짧게. 내용에 맞는 것만 쓴다.",
    "  · paragraph(text): 요약·설명 한두 문장. 보통 맨 앞에 하나.",
    "  · steps(title, items): 순서가 있는 방법·동선 (예: '개찰구 통과 → 왼쪽 통로 → 엘리베이터'). 항목은 한 줄씩.",
    "  · bullets(title, items): 순서 없는 여러 선택지·특징.",
    "  · table(title, columns, rows): 2개 이상을 같은 기준(층·위치·특징 등)으로 비교할 때. 열 4개·행 6개 이하. rows의 각 행은 columns 순서대로.",
    "  · callout(tone, text): 꼭 알아야 할 한 줄. tone=emergency(생명·안전, 119 안내), warning(주의), info(참고).",
    "  · pins(title, pinIds): 강남역 질문에서 안내하는 핀들을 카드(아이콘·층·위치)로 보여준다. 여러 후보면 가까운 순으로 최대 4개.",
    "  · places(title, placeIds): 강남역 배치도 시설 카드(종류·층·이름·가까운 출구). 누르면 지도에서 그 시설로 간다. 최대 4개.",
    "- 강남역 시설 질문 예: [paragraph 요약] → [pins 후보] → 필요하면 [steps 가는 방법]. 비상시는 [callout emergency]를 맨 앞에.",
    "- 경로 계획은 route에 담으면 화면이 따로 단계별로 그리므로, blocks에 같은 단계를 반복하지 않는다(요약 paragraph와 주의 callout 정도만).",
    "- 각 블록에서 쓰지 않는 필드는 null. 중요한 단어만 **굵게** 표시할 수 있다. 다른 마크다운은 쓰지 않는다.",
    "",
    "[출력 규칙]",
    "- actions 항목: focus_pin은 pinId만, focus_place는 placeId만, show_category는 group(분류 체계의 group 값)과 category(시설 이름, 그룹 전체면 null)만,",
    "  show_indoor_route는 fromPlaceId·fromPinId·fromConnectorId·fromFloor·toPlaceId·toPinId·toConnectorId 중 해당하는 것만 채우고 나머지는 null (출발·도착 각각 하나만),",
    "  경유지는 viaIds(id 배열, 없으면 null). 다른 동작에서는 viaIds를 null로 둔다.",
    "- connectorId는 반드시 [강남역 층 연결점]의 id를 그대로 쓴다. placeId는 반드시 [강남역 배치도 시설]의 id를 그대로 쓴다.",
    "- pinId는 반드시 [강남역 시설 데이터]의 id를 그대로 쓴다. 없는 id를 만들지 않는다.",
    "- 경로 질문이 아니면 route는 null, 지도 이동이 필요 없으면 actions는 빈 배열로 둔다.",
    "- step에서 해당 없는 필드는 null로 둔다. replyText·blocks 글에는 URL이나 각주 번호, 핀 id·시설 id(예: B1-39)를 넣지 않는다.",
    "",
    `[현재 상태] 선택한 역: ${station}, 화면: ${indoor}`,
    routeStart ? `[현재 상태] 지도에서 찍은 출발 지점(현재 위치): ${routeStart.floor} ${routeStart.label}`
      + (routeStart.placeId && places.some(p => p.id === routeStart.placeId) ? ` (배치도 시설 id=${routeStart.placeId}${(p => p && p.near ? ", " + p.near : "")(places.find(p => p.id === routeStart.placeId))})` : "")
      : "[현재 상태] 지도에서 찍은 출발 지점: 없음",
    ctx.stepFree === true ? "[현재 상태] 경로 찾기에서 '계단 없이(엘리베이터만)'가 켜져 있음" : "",
    "",
    "[강남역 시설 데이터] (강남역 질문에만 사용. 상황 > 시설 > id | 층 | 이름 | 설명)",
    formatPinsByCategory(groups, pins) || "(없음)",
    "",
    "[강남역 층 연결점] (강남역 실내 길안내에만 사용. id | 종류 | 이름 | 닿는 층)",
    connectors.length ? connectors.map(c => `- id=${c.id} | ${c.type} | ${c.name} | ${c.floors.join(",")}`).join("\n") : "(없음)",
    "",
    "[강남역 배치도 시설] (강남역 질문에만 사용. 종류 > id | 층 | 이름 | 가까운 출구·개찰구·연결통로·쉼터·승강장과 거리)",
    places.length ? formatPlaces(places) : "(없음)",
  ].join("\n");
}

// 강남역에 대한 답일 때만 핀을 쓴다 (강남구청역은 제외)
function isGangnam(aboutStation) {
  return typeof aboutStation === "string" && aboutStation.includes("강남") && !aboutStation.includes("강남구청");
}

// OpenAI strict 모드용 응답 스키마 (모든 필드 required, 없으면 null)
const nullableStr = { type: ["string", "null"] };
const nullableStrArr = { anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }] };
// 답변 블록 종류 (규격 0.4). 앱은 모르는 type을 무시한다.
const BLOCK_TYPES = ["paragraph", "steps", "bullets", "table", "callout", "pins", "places"];
const ACTION_TYPES = ["focus_pin", "focus_place", "show_category", "show_indoor_route"];
const OPENAI_REPLY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["aboutStation", "needsWebSearch", "intent", "replyText", "blocks", "route", "actions"],
  properties: {
    blocks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["type", "title", "text", "tone", "items", "columns", "rows", "pinIds", "placeIds"],
        properties: {
          type: { type: "string", enum: BLOCK_TYPES },
          title: nullableStr, text: nullableStr,
          tone: { anyOf: [{ type: "string", enum: ["info", "warning", "emergency"] }, { type: "null" }] },
          items: nullableStrArr, columns: nullableStrArr, pinIds: nullableStrArr, placeIds: nullableStrArr,
          rows: { anyOf: [{ type: "array", items: { type: "array", items: { type: "string" } } }, { type: "null" }] },
        },
      },
    },
    aboutStation: nullableStr,
    needsWebSearch: { type: "boolean" },
    intent: { type: "string", enum: ["route_plan", "station_info", "pin_locate", "general", "off_topic"] },
    replyText: { type: "string" },
    route: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          additionalProperties: false,
          required: ["from", "to", "steps"],
          properties: {
            from: { type: "string" },
            to: { type: "string" },
            steps: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["kind", "line", "from", "to", "place", "near", "pinId", "text"],
                properties: {
                  kind: { type: "string", enum: ["ride", "transfer", "walk", "stop"] },
                  line: nullableStr, from: nullableStr, to: nullableStr,
                  place: nullableStr, near: nullableStr, pinId: nullableStr,
                  text: { type: "string" },
                },
              },
            },
          },
        },
      ],
    },
    actions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["type", "pinId", "placeId", "group", "category", "fromPinId", "fromConnectorId", "fromFloor", "fromPlaceId", "toPinId", "toConnectorId", "toPlaceId", "viaIds"],
        properties: {
          type: { type: "string", enum: ACTION_TYPES },
          pinId: nullableStr, placeId: nullableStr, group: nullableStr, category: nullableStr,
          // 0.6 show_indoor_route (평평하게 받아 toChatResponse가 from/to로 묶는다). 0.7: fromPlaceId·toPlaceId
          fromPinId: nullableStr, fromConnectorId: nullableStr, fromFloor: nullableStr, fromPlaceId: nullableStr,
          toPinId: nullableStr, toConnectorId: nullableStr, toPlaceId: nullableStr,
          // 0.8 경유지: 들르는 순서대로 배치도 시설·핀·연결점 id (toChatResponse가 via 지점으로 바꾼다)
          viaIds: { type: ["array", "null"], items: { type: "string" } },
        },
      },
    },
  },
};

// Gemini responseSchema (OpenAPI 부분집합: 대문자 type, nullable 사용)
const gStr = { type: "STRING", nullable: true };
const GEMINI_REPLY_SCHEMA = {
  type: "OBJECT",
  required: ["aboutStation", "needsWebSearch", "intent", "replyText", "blocks", "route", "actions"],
  propertyOrdering: ["aboutStation", "needsWebSearch", "intent", "replyText", "blocks", "route", "actions"],
  properties: {
    blocks: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        required: ["type"],
        properties: {
          type: { type: "STRING", enum: BLOCK_TYPES },
          title: gStr, text: gStr,
          tone: { type: "STRING", enum: ["info", "warning", "emergency"], nullable: true },
          items: { type: "ARRAY", items: { type: "STRING" }, nullable: true },
          columns: { type: "ARRAY", items: { type: "STRING" }, nullable: true },
          rows: { type: "ARRAY", items: { type: "ARRAY", items: { type: "STRING" } }, nullable: true },
          pinIds: { type: "ARRAY", items: { type: "STRING" }, nullable: true },
          placeIds: { type: "ARRAY", items: { type: "STRING" }, nullable: true },
        },
      },
    },
    aboutStation: gStr,
    needsWebSearch: { type: "BOOLEAN" },
    intent: { type: "STRING", enum: ["route_plan", "station_info", "pin_locate", "general", "off_topic"] },
    replyText: { type: "STRING" },
    route: {
      type: "OBJECT",
      nullable: true,
      required: ["from", "to", "steps"],
      properties: {
        from: { type: "STRING" },
        to: { type: "STRING" },
        steps: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            required: ["kind", "text"],
            properties: {
              kind: { type: "STRING", enum: ["ride", "transfer", "walk", "stop"] },
              line: gStr, from: gStr, to: gStr, place: gStr, near: gStr, pinId: gStr,
              text: { type: "STRING" },
            },
          },
        },
      },
    },
    actions: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        required: ["type"],
        properties: {
          type: { type: "STRING", enum: ACTION_TYPES },
          pinId: gStr, placeId: gStr, group: gStr, category: gStr,
          fromPinId: gStr, fromConnectorId: gStr, fromFloor: gStr, fromPlaceId: gStr,
          toPinId: gStr, toConnectorId: gStr, toPlaceId: gStr,
          viaIds: { type: "ARRAY", items: { type: "STRING" }, nullable: true },
        },
      },
    },
  },
};

// AI 출력 → 규격(ChatResponse)으로 변환. 없는 pinId는 지우고, floor는 우리 데이터에서 채운다.
// 강남역이 아닌 질문이면 핀(actions, step.pinId)을 모두 버린다.
// 시설 이름(괄호 앞 부분, 예: '페스타스퀘어', '10번 출구')이나 종류가 질문에 나왔는가
// 띄어쓰기는 무시한다 ('10번출구' = '10번 출구', '타르트 집' = '타르트집')
const noSpace = s => String(s || "").replace(/\s+/g, "");
function placeNamedIn(message, place) {
  if (!place || !message) return false;
  const short = noSpace(place.name.replace(/\s*\(.*\)\s*$/, ""));
  const msg = noSpace(message);
  return (short.length >= 2 && msg.includes(short)) || (place.type.length >= 2 && msg.includes(noSpace(place.type)));
}

// 이름이 위치 설명으로 자주 쓰여(예: '8번 출구 쪽 ATM') 이름만 나왔다고 그곳을 목적지로 보지 않는 종류 — 종류 이름이 함께 나올 때만
const PLACE_NEAR_ONLY = new Set(["출구", "개찰구", "연결통로"]);   // 쉼터(예전 상가)는 '쉼터'라고 물으면 바로 고른다

// 답변 글에 섞여 나온 시설 id(예: '(B1-41)')를 지운다
const PLACE_ID_RE = /\s*\(?\bB\d+-\d+\b\)?/g;
function stripPlaceIds(s) { return typeof s === "string" ? s.replace(PLACE_ID_RE, "").replace(/\s+([,.)])/g, "$1") : s; }

// 0.9: 질문에 나온 2호선 역 이름으로 승강장을 고른다 (승강장 설명(desc)의 '역삼(1), 선릉(2)…' 목록).
// '삼성빌딩'처럼 역 이름이 다른 낱말 안에 든 경우는 빼려고 이름 바로 뒤 글자가 조사·'역' 등일 때만 센다.
// 두 방면의 역이 함께 나오면(예: '잠실 가는데 교대 방면 맞아?') 판단하지 않는다 (null)
const STATION_NAME_NEXT = /^(?:$|[^가-힣]|[역까로으에방가행은는이을를쪽갈도])/;
function platformForMessage(message, allPlaces) {
  const msg = noSpace(message);
  const hits = new Map();   // 승강장 id → 가장 긴 역 이름
  for (const p of allPlaces) {
    if (p.type !== "승강장" || !p.desc) continue;
    for (const m of p.desc.matchAll(/([가-힣0-9]{2,})\((\d+)\)/g)) {
      const name = m[1];
      let at = msg.indexOf(name);
      while (at >= 0 && !STATION_NAME_NEXT.test(msg.slice(at + name.length))) at = msg.indexOf(name, at + 1);
      // 신분당선은 '양재 방면 타러'의 양재가 목적지가 아니라 방면이다 (방면 말은 아래 신분당선 타러 가기에서 처리)
      if (/신분당선/.test(p.name) && at >= 0 && msg.startsWith("방면", at + name.length)) continue;
      // 방면: 승강장 이름의 '○○ 방면' (신분당선 '양재 방면 승강장 (신분당선)')
      const dm = p.name.match(/([가-힣]+)\s*방면/);
      if (at >= 0 && (!hits.has(p.id) || hits.get(p.id).name.length < name.length)) hits.set(p.id, { place: p, name, stops: Number(m[2]), followedByStation: msg.startsWith("역", at + name.length), dir: dm ? `${dm[1]} 방면` : null });
    }
  }
  return hits.size === 1 ? [...hits.values()][0] : null;
}

// 0.10: 다른 역에서 2호선을 타고 와서 강남역에서 내렸다는 말 → 내린 승강장.
// 승강장 설명의 역 목록은 '강남역에서 이 방면이 더 가까운 역'이므로, 출발역이 교대 방면 목록에 있으면 열차는 교대 쪽에서 와서
// 역삼 쪽으로 가는 열차 = 역삼 방면 승강장에 내린다 (반대도 같음). 갈아탄 역(예: '교대에서 2호선으로 갈아타서')도 같은 방법.
// 조건: 도착·하차 말(내렸·도착했·타고 왔 …) + '역이름(역)(방향|쪽)에서' + 강남역(질문에 '강남' 또는 지금 강남역 화면).
// '역삼 방향(방면)에서 내렸어'는 역삼에서 온 열차가 아니라 '역삼 방면 승강장에서 내렸다'는 뜻 → 그 승강장 그대로(direct, 2026-12-13 사용자 확인).
// '쪽에서'는 두 뜻(그 방면 승강장 / 그쪽에서 온 열차)이 섞여 넣지 않는다 → AI가 판단
// 두 방면 역이 함께 나오거나 2호선 역이 아니면(신분당선 판교 등) null → AI가 답한다
// '잠실역에서 출발해서 강남역에서 꽃집 들렀다가 교대역으로'(2026-12-10 사용자 예시)처럼 다른 역에서 출발해 강남역에 들르는 말도 강남역에서 내린 것으로 본다
const ARRIVAL_WORDS = /내렸|내려서|내려\s*있|하차했|하차해서|도착했|도착해서|도착함|타고\s*왔|에서\s*왔|왔는데|왔어|와서|출발해서|출발했|출발하는데|출발할|타고\s*가다가/;
const MAX_VIA = 5;
function arrivalPlatformForMessage(message, allPlaces, atGangnam) {
  if (!ARRIVAL_WORDS.test(message)) return null;
  if (!/강남(?!구청)/.test(message) && !atGangnam) return null;
  const msg = noSpace(message);
  const platforms = allPlaces.filter(p => p.type === "승강장" && p.desc && /2호선/.test(p.desc));
  if (platforms.length !== 2) return null;
  let hit = null;
  for (const p of platforms) {
    for (const m of p.desc.matchAll(/([가-힣0-9]{2,})\((\d+)\)/g)) {
      const name = m[1];
      const direct = new RegExp(`${name}(역)?(방향|방면)에서`).test(msg);   // 그 방면 승강장에서 내림
      if (!direct && !new RegExp(`${name}(역)?에서`).test(msg)) continue;
      // 내린 승강장: '○○역에서' = 그 역에서 온 열차 → 반대 방면 승강장, '○○ 방면에서' = 그 승강장
      const at = direct ? p : platforms.find(o => o.id !== p.id);
      if (hit && hit.place.id !== at.id) return null;   // 두 승강장이 다 나오면 판단하지 않는다
      if (!hit || hit.name.length < name.length) hit = { place: at, name, stops: Number(m[2]), direct };
    }
  }
  return hit;
}

// 내린 승강장 첫 문장: '역삼에서 오는 2호선(내선순환) 열차는 강남역 교대 방면 승강장에 서요.' / direct면 '강남역 역삼 방면 승강장에서 내리셨군요.'
function arrivalLead(a, bold = false, withFloor = false) {
  const dir = a.place.name.replace(/\s*\(.*\)\s*$/, "").replace(/\s*승강장$/, "");   // '역삼 방면'
  const circle = (String(a.place.desc || "").match(/2호선\s*(내선순환|외선순환)/) || [])[1];
  const plat = bold ? `**${dir} 승강장**` : `${dir} 승강장`;
  const fl = withFloor ? `(${a.place.floor || "B2"})` : "";
  return a.direct ? `강남역 ${plat}${fl}에서 내리셨군요.` : `${a.name}에서 오는 2호선${circle ? `(${circle})` : ""} 열차는 강남역 ${plat}${fl}에 서요.`;
}

// '9번 출구 쪽 엘리베이터'처럼 출구 번호로 시설을 가리키면, AI가 고른 그 종류 시설을 그 출구에 가장 가까운 것으로 바로잡는다.
// (2026-12-06 실제 시험: '9번 출구 쪽 엘리베이터'에 개찰구 안 2호선 엘리베이터를 고름 → '엘리베이터 (북서, 9·10번 출구 쪽)'이 맞다)
// 점수: 이름에 그 출구 번호가 있으면(예: '9·10번 출구 쪽') 0, 아니면 near의 그 출구까지 거리, 없으면 고르지 않음
const exitNumbersIn = text => {
  const nums = new Set();
  for (const m of String(text || "").matchAll(/(\d+(?:\s*[·,]\s*\d+)*)\s*번\s*출구/g)) m[1].split(/[·,]/).forEach(n => nums.add(Number(n.trim())));
  return nums;
};
function exitScore(place, exitNo) {
  if (exitNumbersIn(place.name).has(exitNo)) return 0;
  let best = Infinity;
  for (const item of String(place.near || "").split(/\s·\s/)) {   // 항목 구분은 ' · ' (출구 이름 안의 '5·6·7'은 띄어 쓰지 않음)
    const m = item.match(/^(.*?)\s(\d+)m$/);
    if (m && /출구/.test(m[1]) && exitNumbersIn(m[1]).has(exitNo)) best = Math.min(best, Number(m[2]));
  }
  return best;
}
// 질문의 '<번호>번 출구 (쪽|근처|앞|옆|방향|부근)(의|에 있는)? <종류>' → [{ type, exitNo }]
function exitHintsIn(message, places) {
  const msg = noSpace(message);
  const types = [...new Set(places.map(p => p.type))].filter(t => t && t !== "출구" && t.length >= 2 && places.filter(p => p.type === t).length >= 2);
  const hints = [];
  for (const t of types) {
    if (!/^[가-힣A-Za-z0-9]+$/.test(t)) continue;   // 종류 이름은 글자만 (정규식 특수 문자 없음)
    const re = new RegExp(`([0-9]+)번출구(?:쪽|근처|앞|옆|방향|부근)?(?:의|에있는)?${t}`, "g");
    for (const m of msg.matchAll(re)) hints.push({ type: t, exitNo: Number(m[1]) });
  }
  return hints;
}
function fixExitHintedPlaces(actions, message, places) {
  const hints = exitHintsIn(message, places);
  if (!hints.length) return;
  const byId = new Map(places.map(p => [p.id, p]));
  const used = new Set();
  // 바꿀 수 있는 자리: focus_place.placeId, show_indoor_route의 from·to·via[].placeId (순서대로)
  const slots = [];
  for (const a of actions) {
    if (a.type === "focus_place") slots.push({ get: () => a.placeId, set: id => { a.placeId = id; a.floor = byId.get(id).floor; } });
    if (a.type === "show_indoor_route") {
      for (const k of ["from", "to"]) if (a[k] && a[k].placeId) slots.push({ get: () => a[k].placeId, set: id => { a[k] = { placeId: id }; } });
      (a.via || []).forEach((v, i) => { if (v.placeId) slots.push({ get: () => a.via[i].placeId, set: id => { a.via[i] = { placeId: id }; } }); });
    }
  }
  for (const h of hints) {
    const cands = places.filter(p => p.type === h.type).map(p => ({ p, s: exitScore(p, h.exitNo) })).filter(c => Number.isFinite(c.s)).sort((x, y) => x.s - y.s);
    if (!cands.length) continue;
    const best = cands[0];
    // 이미 그 출구에 가장 가까운 것(같은 점수)을 고른 자리가 있으면 그대로
    const ok = slots.find(sl => !used.has(sl) && byId.has(sl.get()) && byId.get(sl.get()).type === h.type && exitScore(byId.get(sl.get()), h.exitNo) <= best.s);
    if (ok) { used.add(ok); continue; }
    const wrong = slots.find(sl => !used.has(sl) && byId.has(sl.get()) && byId.get(sl.get()).type === h.type);
    if (!wrong) continue;
    console.log("AI exit-hint fix", h.exitNo, h.type, wrong.get(), "->", best.p.id);
    wrong.set(best.p.id);
    used.add(wrong);
  }
}

// 0.11 업종으로만 말한 가게 → 후보 목록 (choose_route_place).
// 예) '10번 출구인데 카페 가고 싶어' → AI는 카페 하나로 경로를 내지만, 사용자가 어느 카페인지 고르게 한다.
// 조건: 고른 곳이 가게(group 매장)이고, 질문에 그 가게 이름은 없고 업종 낱말(예: '카페', '휴대폰', '옷가게')이 있으며, 그 낱말 업종 가게가 2곳 이상.
// 후보 = 업종에 그 낱말이 든 가게 모두 (최대 MAX_CHOICES, 앱이 걸어서 가까운 순으로 정렬해 몇 곳만 보여 준다)
// 0.10 이전 앱은 places[].group을 보내지 않으므로 바뀌지 않는다 (그 앱은 choose_route_place를 모른다 → 예전처럼 경로)
const MAX_CHOICES = 40;
const SHOP_GENERIC_WORDS = new Set(["여성", "가게", "상점", "샵", "판매점", "매장", "전문점", "할인매장", "판매상점"]);
const shopShortName = p => noSpace(String(p.name || "").replace(/\s*\(.*\)\s*$/, ""));
function shopKeywordIn(message, place, allPlaces) {
  if (!place || place.group !== "매장") return null;
  const msg = noSpace(message);
  const base = [noSpace(place.type), ...String(place.type).split(/[\s,·/&]+/).map(noSpace)];
  // 같은 업종 다른 이름도 (AI가 업종 '꽃가게'인 가게를 골랐는데 질문은 '꽃집', 2026-12-10 실제 시험)
  const words = [...new Set([...base, ...base.flatMap(w => SHOP_SYNONYMS.find(g => g.includes(w)) || [])])]
    .filter(w => w.length >= 2 && !SHOP_GENERIC_WORDS.has(w))
    .sort((a, b) => b.length - a.length);
  const keyword = words.find(w => msg.includes(w)) || null;
  if (!keyword) return null;
  // 그 업종 가게 이름이 질문에 나왔으면(예: '메가커피 카페') 그 가게로 가는 것 → 후보로 바꾸지 않는다.
  // 다른 업종 가게 이름은 상관없다 ('GS25 들렀다가 카페' → 카페만 후보)
  if (shopChoiceCandidates(keyword, allPlaces).some(p => shopShortName(p).length >= 2 && msg.includes(shopShortName(p)))) return null;
  return keyword;
}
// 같은 업종의 다른 이름 ('꽃집'이라 물어도 업종이 '꽃가게'인 SNOWFOX FLOWERS까지)
const SHOP_SYNONYMS = [["꽃집", "꽃가게"], ["옷가게", "의류"], ["신발가게", "신발"], ["약국", "드럭스토어"]];
function shopChoiceCandidates(keyword, allPlaces) {
  const words = (SHOP_SYNONYMS.find(g => g.includes(keyword)) || [keyword]);
  // 영업하지 않는 가게(이름 '(영업 안함)')는 후보에서 뺀다 (2026-12-11)
  return allPlaces.filter(p => p.group === "매장" && !/영업\s*안함/.test(p.name) && words.some(w => noSpace(p.type).includes(w))).slice(0, MAX_CHOICES);
}
// show_indoor_route의 도착 또는 경유지가 업종으로만 말한 가게면 choose_route_place로 바꾼다 (경유 우선: 도착은 보통 정해진 곳)
// 질문에 나온 현재 위치(출구 번호, 예: '10번 출구인데') → 그 출구 시설 (AI가 출발을 비웠을 때)
function startHintIn(message, allPlaces) {
  // '11번 출구로 나가는 길에'처럼 출구로 나가는 말은 도착이다 (destHintIn) → 출발로 보지 않는다
  const m = noSpace(message).match(/([0-9]+)번출구(?:인데|야|에서|앞|근처|쪽(?!으로)|(?:으로|로)(?!나가|나갈|가|갈)|이에요|입니다)/);
  if (!m) return null;
  const n = Number(m[1]);
  const exit = allPlaces.find(p => p.type === "출구" && exitNumbersIn(p.name).has(n));
  return exit ? { placeId: exit.id } : null;
}
// 경유 후보를 고를 때 도착 (2026-12-10 사용자 요청: 질문에서 도착지를 알아서 정하기).
// AI가 도착을 비웠으면 질문에서 찾는다: ① 'N번 출구로 나가/가' → 그 출구 ② 2호선 역 이름(방면) → 그 승강장, '2호선·지하철 타러'만 있으면 두 승강장 모두 후보
// ③ 질문에 이름이 나온 시설·가게(후보 업종 빼고) ④ 종류 이름(예: '화장실') → 그 종류 모두 후보 (최대 MAX_TO_OPTIONS).
// 후보가 여럿이면 { toOptions } → 앱이 고른 경유지에서 걸어서 가장 가까운 곳을 도착으로 한다
const MAX_TO_OPTIONS = 10;
// 신분당선을 타러 가는 말 / 신분당선을 타고 온 말 (온 경우는 타러 가는 것이 아니다)
const sbdSide = p => /^신논현/.test(p.name) ? "서쪽" : /^양재/.test(p.name) ? "동쪽" : "";   // 사용자 확인 2026-12-10
// 신분당선 방면 이름(신논현·양재, 종점 신사·광교)만 말해도 신분당선 타러 가기 (2026-12-11: '광교 방면 타러 가고 싶어' → 경로 없이 답변만)
const SBD_RIDE_RE = /신분당선[^.?!]{0,15}(타|탈|내려가|승강장)|(신사|신논현|광교|양재)\s*방면[^.?!]{0,15}(타|탈|내려가|승강장|가)/;
// '신분당선 승강장에서 9번 출구로'처럼 신분당선 쪽이 출발인 말도 (2026-12-17 시험: 도착이 신분당선 승강장으로 바뀌었다)
const SBD_CAME_RE = /신분당선\s*(을|를)?\s*타고\s*(왔|와서|오는|온)|신분당선에서\s*내렸|신분당선\s*(승강장|타는\s*곳)\s*에서(?!\s*(타|탈))/;
const SBD_FROM_RE = /신분당선\s*(승강장|타는\s*곳)\s*에서(?!\s*(타|탈))/;
// 계단을 못 쓰는 말 (0.14 계단 없이, 2026-12-17 사용자 요청)
const STEP_FREE_RE = /계단\s*(없이|없는|말고|빼고|피해|안\s*(쓰|타|가|거치)|못|이\s*힘들|이\s*어려|은\s*힘들|은\s*어려|은\s*못)|엘리베이터\s*(로|으로)?\s*만|엘리베이터\s*(타고|로)\s*(가|갈|이동)|휠체어|유모차|캐리어|큰\s*짐|무거운\s*짐|목발|다리\s*(가|를)?\s*(불편|아프|아파|다쳐|다친)|무릎\s*(이|가)?\s*(불편|아프|아파)|거동\s*(이|가)?\s*불편|교통\s*약자/;
function destHintIn(message, allPlaces, keyword, usedIds, arrival = null) {
  const msg = noSpace(message);
  // 승강장은 출발과 같아도 된다 (잠실에서 와 교대 방면에 내려 꽃집에 들렀다가 다시 교대 방면을 탐)
  const ok = p => (p.type === "승강장" || !usedIds.has(p.id)) && !(keyword && p.group === "매장" && noSpace(p.type).includes(keyword));
  const ex = msg.match(/([0-9]+)번출구(?:쪽)?(?:으로|로|까지)(?:나가|나갈|가|갈)/);
  if (ex) {
    const exit = allPlaces.find(p => p.type === "출구" && exitNumbersIn(p.name).has(Number(ex[1])) && ok(p));
    if (exit) return { to: { placeId: exit.id } };
  }
  // 다른 역에서 와서 내렸으면 그 출발역 이름('잠실역에서')은 빼고 목적지 역을 찾는다 → 목적지 쪽 방면 승강장
  const platMsg = arrival ? message.replace(new RegExp(`${arrival.name}(역)?\\s*(방향|방면)?\\s*에서`, "g"), " ") : message;
  const plat = platformForMessage(platMsg, allPlaces);
  if (plat && ok(plat.place)) return { to: { placeId: plat.place.id }, station: plat.name };
  const sbd = allPlaces.find(p => p.type === "승강장" && p.name === "신분당선 승강장" && ok(p));
  if (sbd && !SBD_CAME_RE.test(message) && /신분당선/.test(msg) && !/2호선/.test(msg)) return { to: { placeId: sbd.id } };
  if (!arrival && /2호선|승강장|지하철|전철|열차/.test(msg)) {   // 내린 경우의 '2호선'은 타고 온 열차라 도착 단서가 아니다
    const plats = allPlaces.filter(p => p.type === "승강장" && /2호선/.test(p.name + (p.desc || "")) && !/신분당선/.test(p.name) && ok(p));
    if (plats.length === 1) return { to: { placeId: plats[0].id } };
    if (plats.length > 1) return { to: null, toOptions: plats.map(p => ({ placeId: p.id })) };
  }
  const named = allPlaces.filter(p => ok(p) && !PLACE_NEAR_ONLY.has(p.type) && p.type !== "승강장" && shopShortName(p).length >= 2 && msg.includes(shopShortName(p)));
  if (named.length) return { to: { placeId: named.sort((a, b) => shopShortName(b).length - shopShortName(a).length)[0].id } };
  const types = [...new Set(allPlaces.filter(p => ok(p) && p.group !== "매장" && !PLACE_NEAR_ONLY.has(p.type) && p.type !== "승강장").map(p => p.type))]
    .filter(t => t.length >= 2 && msg.includes(noSpace(t))).sort((a, b) => b.length - a.length);
  if (types.length) {
    const list = allPlaces.filter(p => p.type === types[0] && ok(p)).slice(0, MAX_TO_OPTIONS);
    if (list.length === 1) return { to: { placeId: list[0].id } };
    if (list.length > 1) return { to: null, toOptions: list.map(p => ({ placeId: p.id })) };
  }
  return null;
}
// 그 업종 가게를 '들르는' 말인가: 낱말 바로 뒤(10자 안)에 '들르·거쳐·경유', 또는 앞에 '가는 길에·가기 전에·타기 전에'
// ('GS25 들렀다가 카페 가고 싶어' → 들렀은 GS25 쪽이라 카페는 도착)
function viaWordFor(message, keyword) {
  const msg = noSpace(message), at = msg.indexOf(keyword);
  if (at < 0) return false;
  return /들르|들렀|들러|들를|거쳐|경유/.test(msg.slice(at + keyword.length, at + keyword.length + 10)) || /가는길에|가기전에|타기전에|타러가기전|나가기전에/.test(msg.slice(0, at));
}
function toRouteChoice(actions, message, allPlaces, arrival = null) {
  let destStation = null;   // 도착 승강장을 고른 목적지 역 이름 (답변 글에 씀)
  let ri = actions.findIndex(a => a.type === "show_indoor_route");
  // AI가 경로 대신 시설 이동(focus_place)만 낸 경우도 같다 ('10번 출구인데 카페 가고 싶어' → focus_place 카페, 2026-12-10 실제 시험)
  if (ri < 0) {
    const fi = actions.findIndex(a => a.type === "focus_place");
    if (fi < 0) return null;
    actions = actions.slice();
    actions[fi] = { type: "show_indoor_route", from: null, to: { placeId: actions[fi].placeId } };
    ri = fi;
  }
  const ra = actions[ri];
  const byId = new Map(allPlaces.map(p => [p.id, p]));
  let role = null, keyword = null, viaAt = -1;
  (ra.via || []).forEach((v, i) => {
    if (role || !v.placeId) return;
    const k = shopKeywordIn(message, byId.get(v.placeId), allPlaces);
    if (k) { role = "via"; keyword = k; viaAt = i; }
  });
  if (!role && ra.to && ra.to.placeId) {
    const k = shopKeywordIn(message, byId.get(ra.to.placeId), allPlaces);
    // '가는 길에 편의점 들르고 싶어'인데 AI가 그 가게를 도착에 넣은 경우는 경유로 (버튼 강조만 바뀐다)
    if (k) { role = viaWordFor(message, k) ? "via" : "end"; keyword = k; }
  }
  if (!role) return null;
  const cands = shopChoiceCandidates(keyword, allPlaces);
  if (cands.length < 2) return null;
  const via = (ra.via || []).filter((_, i) => i !== viaAt);
  const toIsCand = viaAt < 0;   // 후보가 도착 칸에서 왔으면 정해진 도착은 없다
  const act = { type: "choose_route_place", from: ra.from || startHintIn(message, allPlaces), to: toIsCand ? null : (ra.to || null),
    candidates: cands.map(p => ({ placeId: p.id })), role, label: keyword };
  if (via.length) act.via = via;
  if (!act.to) {
    const used = new Set([act.from, ...(act.via || [])].filter(e => e && e.placeId).map(e => e.placeId));   // 출발·이미 정한 경유지는 도착이 아니다
    const d = destHintIn(message, allPlaces, keyword, used, arrival);
    if (d) {
      act.to = d.to;
      if (d.toOptions) act.toOptions = d.toOptions;
      if (d.station) destStation = d.station;
      act.role = "via";   // 도착이 따로 있으면 이 가게는 가는 길에 들르는 곳
    }
  }
  console.log("AI route choice", act.role, keyword, cands.length, act.to ? act.to.placeId : act.toOptions ? `opts ${act.toOptions.length}` : "no dest");
  return { index: ri, act, destStation };
}

function toChatResponse(out, allPins, groups = [], connectors = [], allPlaces = [], message = "", arrival = null, stepFree = false) {
  const pins = isGangnam(out.aboutStation) ? allPins : [];
  const byId = new Map(pins.map(p => [String(p.id), p]));
  const places = isGangnam(out.aboutStation) ? allPlaces : [];
  const placeById = new Map(places.map(p => [p.id, p]));
  const route = (out.route && typeof out.route === "object") ? {
    from: String(out.route.from || ""),
    to: String(out.route.to || ""),
    steps: (Array.isArray(out.route.steps) ? out.route.steps : []).filter(s => s && typeof s === "object").map(s => {
      const step = {};
      for (const [k, v] of Object.entries(s)) if (v !== null && v !== undefined) step[k] = v;
      if (step.pinId && !byId.has(step.pinId)) delete step.pinId;
      return step;
    }),
  } : null;
  const rawActions = Array.isArray(out.actions) ? out.actions : [];
  let actions = rawActions
    .filter(a => a && a.type === "focus_pin" && byId.has(String(a.pinId)))
    .slice(0, 1)
    .map(a => ({ type: "focus_pin", pinId: String(a.pinId), floor: byId.get(String(a.pinId)).floor }));
  // 0.7 focus_place: 배치도 시설로 이동 (최대 1개). 둘 다 있으면 시설을 우선한다 (공식 위치 자료)
  // AI가 낸 동작 그대로 (검증에서 빠진 이유를 로그로 확인: npx vercel logs). id만 있고 사용자 글은 없다
  if (rawActions.length) console.log("AI raw actions", JSON.stringify(rawActions.map(a => Object.fromEntries(Object.entries(a || {}).filter(([, v]) => v !== null)))).slice(0, 600));
  const fpl = rawActions.find(a => a && a.type === "focus_place" && placeById.has(String(a.placeId)));
  // 질문에 핀 이름이 그대로 나왔으면(시설 이름은 안 나옴) 그 핀을 안내한다 (아래 경로와 같은 이유)
  const namedPin = pins.filter(p => typeof p.title === "string" && noSpace(p.title).length >= 2 && noSpace(message).includes(noSpace(p.title)))
    .sort((a, b) => b.title.length - a.title.length)[0] || null;
  let swappedToPin = false;
  if (fpl && namedPin && !placeNamedIn(message, placeById.get(String(fpl.placeId)))) {
    actions = [{ type: "focus_pin", pinId: String(namedPin.id), floor: namedPin.floor }];
    swappedToPin = true;
  } else if (fpl) {
    actions = [{ type: "focus_place", placeId: String(fpl.placeId), floor: placeById.get(String(fpl.placeId)).floor }];
  }
  // show_category: 강남역 질문이고, 앱이 보낸 분류 체계에 있는 그룹/시설일 때만 (최대 1개)
  if (pins.length) {
    const show = rawActions.find(a => a && a.type === "show_category" && groups.some(g =>
      g.id === a.group && (!a.category || g.categories.includes(a.category))));
    if (show) {
      // AI가 그룹만 주고 시설을 비웠으면, 안내하는 핀의 시설로 좁힌다 (같은 그룹일 때만)
      let category = show.category || null;
      const focusPin = actions.length ? byId.get(actions[0].pinId) : null;
      const group = groups.find(g => g.id === show.group);
      if (!category && focusPin && group.categories.includes(focusPin.category)) category = focusPin.category;
      actions.push({ type: "show_category", group: show.group, category });
    }
  }

  // 0.6 show_indoor_route: 강남역 질문이고 도착이 실제 핀·연결점일 때만 (최대 1개). 출발이 틀리면 null(앱이 현재 위치를 묻는다).
  // 경로를 보여주면 focus_pin은 뺀다 (앱이 경로에 화면을 맞춘다)
  if (isGangnam(out.aboutStation)) {
    const connById = new Map(connectors.map(c => [c.id, c]));
    // AI가 id를 다른 칸에 넣는 경우가 있어(핀 id를 placeId 칸에 등, 2026-12-03 실제 시험) 어느 칸이든 실제 id면 받는다
    const endpoint = (pinId, connId, floor, placeId) => {
      for (const id of [placeId, pinId, connId].filter(Boolean).map(String)) {
        if (placeById.has(id)) return { placeId: id };
        if (byId.has(id)) return { pinId: id };
      }
      if (placeId && placeById.has(String(placeId))) return { placeId: String(placeId) };
      if (pinId && byId.has(String(pinId))) return { pinId: String(pinId) };
      if (connId && connById.has(String(connId))) {
        const c = connById.get(String(connId)), e = { connectorId: c.id };
        if (typeof floor === "string" && c.floors.includes(floor)) e.floor = floor;
        return e;
      }
      return null;
    };
    const ra = rawActions.find(a => a && a.type === "show_indoor_route");
    let to = ra ? endpoint(ra.toPinId, ra.toConnectorId, null, ra.toPlaceId) : null;
    // 질문에 핀 이름(예: '타르트집')이 그대로 나왔는데 AI가 이름이 안 나온 배치도 시설(예: 상가 '페스타스퀘어')로 보냈으면 그 핀으로 바로잡는다
    // ('배치도 시설 우선' 규칙이 지나쳐 핀 대신 상가를 고른 사례, 2026-12-03)
    // 0.8 경유지: 어느 종류의 id든 실제 있는 것만, 출발·도착과 같은 곳·중복은 빼고 최대 MAX_VIA곳 (0.10에서 3 → 5)
    const key = ep => ep ? (ep.placeId ? "p:" + ep.placeId : ep.pinId ? "n:" + ep.pinId : "c:" + ep.connectorId + "@" + (ep.floor || "")) : "";
    const from = ra ? endpoint(ra.fromPinId, ra.fromConnectorId, ra.fromFloor, ra.fromPlaceId) : null;
    const via = [];
    for (const id of (ra && Array.isArray(ra.viaIds) ? ra.viaIds : [])) {
      const ep = typeof id === "string" || typeof id === "number" ? endpoint(String(id), String(id), null, String(id)) : null;
      if (ep && ![...via, from, to].some(o => o && key(o) === key(ep))) via.push(ep);
      if (via.length >= MAX_VIA) break;
    }
    const viaHasNamedPin = namedPin && via.some(v => v.pinId === String(namedPin.id));
    // 경유지가 그 핀이면 바꾸지 않는다 ('타르트집을 들러서 10번 출구로')
    if (to && to.placeId && namedPin && !viaHasNamedPin && !placeNamedIn(message, placeById.get(to.placeId))) { to = { pinId: String(namedPin.id) }; swappedToPin = true; }
    // 도착 없이 경유지만 있어도 받는다 ('2호선 타러 가는 길에 편의점' → AI가 도착을 비움, 0.10부터 도착 null 허용 → 아래 후보 고르기에서 도착을 찾는다)
    if (to || via.length) {
      actions = actions.filter(a => a.type !== "focus_pin" && a.type !== "focus_place");
      const act = { type: "show_indoor_route", from, to };
      if (via.length) act.via = via;
      actions.push(act);
    }
    // 질문에 배치도 시설 이름·종류(예: '소화전', 'ATM', '10번 출구')가 나왔는데 AI가 이동·경로를 하나도 안 넣었으면 그 시설을 보여 준다
    // (AI가 '표시했어요'라고만 하고 동작을 빠뜨리는 일이 반복됨, 2026-12-03 실제 시험)
    if (!namedPin && !actions.some(a => ["focus_pin", "focus_place", "show_indoor_route"].includes(a.type))) {
      const short = p => p.name.replace(/\s*\(.*\)\s*$/, "").trim();
      // 찾는 시설 종류(ATM·소화전 등) > 이름(예: '10번 출구', '페스타스퀘어') > 출구·개찰구 같은 종류
      const typeHit = places.find(p => !PLACE_NEAR_ONLY.has(p.type) && p.type.length >= 2 && message.includes(p.type));
      const nameHit = places.find(p => short(p).length >= 2 && message.includes(short(p)));
      const pick = typeHit || nameHit || places.find(p => p.type.length >= 2 && message.includes(p.type));
      if (pick) actions.push({ type: "focus_place", placeId: pick.id, floor: pick.floor });
    }
  }

  if (places.length) fixExitHintedPlaces(actions, message, places);   // '9번 출구 쪽 엘리베이터' → 그 출구에 가장 가까운 엘리베이터

  // 0.10 다른 역에서 와서 강남역에서 내림: 출발 = 내린 승강장 (AI가 무엇을 냈든). 도착은 AI가 고른 곳(말했으면), 없으면 null → 앱이 지도에서 고르게 한다.
  // AI가 출발역(예: 사당)을 목적지로 읽어 2호선 승강장으로 보냈으면 그 도착은 버린다
  let arrivalTo = null;
  if (arrival) {
    const isPlatform = id => (allPlaces.find(p => p.id === id) || {}).type === "승강장";
    let cur = actions.find(a => a.type === "show_indoor_route");
    if (!cur) {
      const f = actions.find(a => a.type === "focus_place" || a.type === "focus_pin");
      cur = { type: "show_indoor_route", from: null, to: f ? (f.placeId ? { placeId: f.placeId } : { pinId: f.pinId }) : null };
      actions.push(cur);
    }
    if (cur.to && cur.to.placeId && isPlatform(cur.to.placeId)) cur.to = null;
    cur.from = { placeId: arrival.place.id };
    if (cur.via) { cur.via = cur.via.filter(v => !(v.placeId && isPlatform(v.placeId))); if (!cur.via.length) delete cur.via; }
    actions = actions.filter(a => a === cur || (a.type !== "focus_pin" && a.type !== "focus_place"));
    arrivalTo = cur.to;
  }

  // 0.9 강남역 2호선으로 다른 역 가기: 질문의 역이 한 방면에만 있으면 그 승강장까지 경로 (AI가 빼먹었거나 반대 방면을 골랐을 때 바로잡음).
  // 출발역이 강남역이 아닌 경로(route.from이 다른 역)는 건드리지 않는다
  let platformFix = null;
  const routeFromGangnam = route && /^강남(역)?$/.test(route.from.trim());
  const fromOtherStation = route && route.from && !routeFromGangnam;
  if (!arrival && !fromOtherStation && (isGangnam(out.aboutStation) || routeFromGangnam)) {
    const hit = platformForMessage(message, allPlaces);
    const tripWords = /2호선|방면|가려면|가는\s*(길|법|방법)|가고\s*싶|갈래|어떻게\s*가|타야|어느\s*쪽|갈아타|몇\s*정거장/.test(message);
    if (hit && (out.intent === "route_plan" || hit.followedByStation || tripWords)) {
      const cur = actions.find(a => a.type === "show_indoor_route");
      const curPlace = cur && cur.to && cur.to.placeId ? allPlaces.find(p => p.id === cur.to.placeId) : null;
      if (!cur) {
        // AI가 가게 하나만 보여 줬으면('교대 방면 타기 전에 카페 들를래' → focus_place 카페) 그 가게는 경유지로 남긴다 → 아래 후보 고르기
        const shopFocus = actions.find(a => a.type === "focus_place" && (allPlaces.find(p => p.id === a.placeId) || {}).group === "매장");
        actions = actions.filter(a => a.type !== "focus_pin" && a.type !== "focus_place");
        const act = { type: "show_indoor_route", from: null, to: { placeId: hit.place.id } };
        if (shopFocus) act.via = [{ placeId: shopFocus.placeId }];
        actions.push(act);
        platformFix = hit;
      } else if (curPlace && (curPlace.type === "승강장" || /신분당/.test(curPlace.name)) && curPlace.id !== hit.place.id) {   // 신분당선 연결통로(B1)도 타는 곳이 아니다
        cur.to = { placeId: hit.place.id };
        platformFix = hit;
      }
      if (platformFix) console.log("AI platform fix", hit.place.id, hit.name);
    }
    // 질문에 2호선 역(승강장 설명의 역)도 '승강장·방면·2호선' 같은 말도 없는데 AI가 2호선 승강장으로 경로를 그렸으면 뺀다
    // ('판교 가려면?' → 신분당선인데 2호선 역삼 방면 승강장으로 보낸 사례, 2026-12-03 실제 시험)
    if (!hit && !/승강장|방면|2호선|신분당선|타는\s*곳/.test(message)) {
      const bad = actions.find(a => a.type === "show_indoor_route" && a.to && a.to.placeId
        && (allPlaces.find(p => p.id === a.to.placeId) || {}).type === "승강장");
      if (bad) {
        console.log("AI platform drop", bad.to.placeId);
        actions = actions.filter(a => a !== bad);
        if (Array.isArray(out.blocks)) out.blocks = out.blocks.filter(b => !(b && b.type === "places"));
      }
    }
  }

  // 신분당선을 타러 가는 말(역 이름 없이) → 도착 = 신분당선 승강장(B4)
  // (2026-12-10 사용자 시험: '4번 출구로 들어와서 신분당선을 타러 내려가고 싶어' → AI가 B1 '신분당선 연결통로'를 고름)
  let sbdFix = null;
  const sbdPlatform = allPlaces.find(p => p.type === "승강장" && p.name === "신분당선 승강장");   // 가운데(방면 모를 때)
  // 2호선에서 내려 신분당선으로 갈아타는 말도 같다 (출발은 위에서 정한 내린 승강장, 2026-12-13 사용자 시험: '역삼역 방향에서 내렸고 카페 들렀다가 신분당선 타러')
  if (sbdPlatform && !platformFix && SBD_RIDE_RE.test(message) && !SBD_CAME_RE.test(message)) {
    let cur = actions.find(a => a.type === "show_indoor_route");
    if (!cur) { cur = { type: "show_indoor_route", from: null, to: null }; actions.push(cur); }
    const curTo = cur.to && cur.to.placeId ? allPlaces.find(p => p.id === cur.to.placeId) : null;
    // 방면 이름은 강남역 다음 역(신논현·양재, 2026-12-11 사용자 요청). 종점으로 말해도(신사·광교 방면) 같은 승강장
    const dirWord = { 신사: "신논현", 신논현: "신논현", 광교: "양재", 양재: "양재" }[(noSpace(message).match(/(신사|신논현|광교|양재)방면/) || [])[1]];
    const target = (dirWord && allPlaces.find(p => p.type === "승강장" && p.name.startsWith(`${dirWord} 방면`) && /신분당선/.test(p.name))) || sbdPlatform;
    if (!curTo || (curTo.id !== target.id && !(curTo.type === "승강장" && /신분당선/.test(curTo.name) && !dirWord))) {
      if (curTo && curTo.group === "매장") cur.via = [...(cur.via || []), { placeId: curTo.id }].slice(0, MAX_VIA);   // AI가 고른 가게는 들르는 곳으로
      cur.to = { placeId: target.id };
      sbdFix = target;
    } else if (curTo && curTo.type === "승강장" && /신분당선/.test(curTo.name)) {
      sbdFix = curTo;   // AI가 맞게 골랐어도 답변 글은 서버가 (승강장 서쪽·동쪽 안내가 빠지지 않게, 2026-12-11 실제 시험)
    }
    if (!cur.from) { const s = startHintIn(message, allPlaces); if (s) cur.from = s; }
    actions = actions.filter(a => a === cur || (a.type !== "focus_pin" && a.type !== "focus_place"));
    if (sbdFix) console.log("AI sinbundang fix", sbdFix.id);
  }

  // 0.11 업종으로만 말한 가게 → 후보 고르기 (경로를 바로 그리지 않는다)
  let choice = null, choiceDestStation = null;
  if (places.length) {
    const c = toRouteChoice(actions, message, allPlaces, arrival);
    if (c) { actions = [c.act]; choice = c.act; choiceDestStation = c.destStation; }   // 후보를 고르는 동안 다른 이동·경로·필터는 하지 않는다
  }

  const reply = { text: typeof out.replyText === "string" && out.replyText ? stripPlaceIds(stripMarkdown(out.replyText)) : "답변이 비어 있습니다." };
  // 0.10 도착: 답변 글은 서버가 정한다 (AI가 방면을 거꾸로 말하거나 '사당 가는 법'으로 답하는 경우가 있어서)
  if (arrival) {
    const short = n => String(n || "").replace(/\s*\(.*\)\s*$/, "").trim();
    const toName = !arrivalTo ? "" : arrivalTo.placeId ? short((placeById.get(arrivalTo.placeId) || {}).name)
      : arrivalTo.pinId ? short((byId.get(arrivalTo.pinId) || {}).title) : "";
    reply.text = `${arrivalLead(arrival, true, true)} `
      + (arrivalTo ? `승강장에서 ${toName || "도착지"}까지 경로를 지도에 표시했어요.` : "어디로 가세요? 말씀해 주시거나 지도에서 도착할 곳을 눌러 주세요.");
    reply.text = stripMarkdown(reply.text);
    out.blocks = [{ type: "paragraph", text: arrivalLead(arrival, true)
      + (arrivalTo ? ` 승강장에서 ${toName || "도착지"}까지 경로를 표시했어요.` : " 도착할 곳을 알려 주시면 경로를 그려 드릴게요.") }];
  }
  // 0.11 후보 고르기: 답변 글은 서버가 쓴다 (AI 글은 '경로를 표시했어요'일 수 있어서). 후보 카드는 앱이 명령으로 그린다
  if (choice) {
    const epName = ep => !ep ? "" : ep.placeId ? String((placeById.get(ep.placeId) || {}).name || "").replace(/\s*\(.*\)\s*$/, "").trim()
      : ep.pinId ? String((byId.get(ep.pinId) || {}).title || "") : "";
    const optsName = () => {   // 도착 후보가 여럿이면 그 종류 이름 ('2호선 승강장', '화장실')
      const ps = (choice.toOptions || []).map(o => placeById.get(o.placeId)).filter(Boolean);
      if (!ps.length) return "";
      return ps[0].type === "승강장" ? "2호선 승강장" : ps[0].type;
    };
    const fromName = epName(choice.from), toName = epName(choice.to) || optsName();
    const head = arrival ? arrivalLead(arrival) + " " : "";
    const text = head + (choice.role === "via" && choiceDestStation && toName
      ? `${choice.label}에 들른 뒤 ${choiceDestStation}역으로 가려면 ${toName}에서 타면 돼요. 아래 ${choice.label} 후보 중 들를 곳을 골라 주세요 (경유로 고르면 ${toName}까지 경로를 그려요).`
      : choice.role === "via"
      ? `${toName ? toName + " 가는 길에 " : "가는 길에 "}들를 ${choice.label} 후보예요. 아래에서 경유지(또는 도착)로 골라 주세요.`
      : `${fromName ? fromName + "에서 갈 수 있는 " : ""}${choice.label} 후보예요. 아래에서 도착(또는 경유지)으로 골라 주세요.`);
    reply.text = stripMarkdown(text);
    out.blocks = [{ type: "paragraph", text: reply.text }];
  }
  // 영업 안 하는 가게(이름 끝 '(영업 안함)')로는 안내하지 않는다 (2026-12-11 실제 시험: AI가 차민경 핸드메이드까지 경로, arlin을 비누 가게로 안내).
  // 도착이면 경로 대신 그 자리만 보여 주고, 경유지면 빼고 경로를 그린다. 답변 글은 서버가 쓴다
  const isClosedPlace = p => !!p && /영업\s*안함/.test(p.name || "");
  let closedHit = null, closedRouteKept = false;
  if (!choice) {
    // 질문이 영업 안 하는 가게(이름·업종 낱말)를 찾는데 그 업종의 영업 중인 가게가 없으면, AI가 고른 다른 업종 가게 대신 그 가게로
    // (2026-12-11 실제 시험: '핸드메이드 공예품 가게' → AI가 사진 인쇄 가게 알루픽을 핸드메이드 가게라고 안내)
    const msgNs = noSpace(message);
    const kwOf = p => String(p.type).split(/[\s,·/&]+/).map(noSpace).filter(w => w.length >= 2 && !SHOP_GENERIC_WORDS.has(w));
    const closedAsked = allPlaces.find(p => isClosedPlace(p) && p.group === "매장"
      && ((shopShortName(p).length >= 2 && msgNs.includes(shopShortName(p)))
        || kwOf(p).some(w => msgNs.includes(w) && !allPlaces.some(o => o.group === "매장" && !isClosedPlace(o) && noSpace(o.type).includes(w)))));
    if (closedAsked) {
      const wrongShop = ep => { const q = ep && ep.placeId ? placeById.get(ep.placeId) : null; return !!q && q.group === "매장" && q.id !== closedAsked.id && q.type !== closedAsked.type; };
      actions = actions.map(a => a.type === "focus_place" && wrongShop(a) ? { ...a, placeId: closedAsked.id, floor: closedAsked.floor || "B1" }
        : a.type === "show_indoor_route" && wrongShop(a.to) ? { ...a, to: { placeId: closedAsked.id } } : a);
      if (!actions.some(a => (a.type === "focus_place" && a.placeId === closedAsked.id) || (a.type === "show_indoor_route" && [a.to, ...(a.via || [])].some(ep => ep && ep.placeId === closedAsked.id))))
        actions.push({ type: "focus_place", placeId: closedAsked.id, floor: closedAsked.floor || "B1" });
    }
    const closedOf = ep => ep && ep.placeId && isClosedPlace(placeById.get(ep.placeId)) ? placeById.get(ep.placeId) : null;
    actions = actions.flatMap(a => {
      if (a.type === "focus_place") { const c = closedOf(a); if (c) closedHit = closedHit || c; return [a]; }
      if (a.type !== "show_indoor_route") return [a];
      const badVia = (a.via || []).map(closedOf).filter(Boolean);
      const badTo = closedOf(a.to);
      if (!badVia.length && !badTo) return [a];
      closedHit = closedHit || badTo || badVia[0];
      const via = (a.via || []).filter(ep => !closedOf(ep));
      if (badTo) return [{ type: "focus_place", placeId: badTo.id, floor: badTo.floor || "B1" }];
      closedRouteKept = true;
      return [{ ...a, via }];
    });
    if (closedHit) {
      const seen = new Set();   // 같은 시설 이동이 둘이면 하나만
      actions = actions.filter(a => a.type !== "focus_place" || (!seen.has(a.placeId) && seen.add(a.placeId)));
      const nm = closedHit.name.replace(/\s*\(.*\)\s*$/, "").trim();
      const others = allPlaces.filter(p => p.group === "매장" && p.type === closedHit.type && !isClosedPlace(p));
      const last = nm.charCodeAt(nm.length - 1);
      const eun = last >= 0xac00 && last <= 0xd7a3 ? ((last - 0xac00) % 28 ? "은" : "는") : "은(는)";   // 받침 있으면 '은'
      reply.text = `${nm}${eun} 지금 영업하지 않아요(원래 ${closedHit.type}). `
        + (closedRouteKept ? "그곳은 빼고 경로를 지도에 표시했어요." : "지도에는 자리만 표시했어요.")
        + (others.length ? ` 영업 중인 ${closedHit.type}: ${others.slice(0, 3).map(p => p.name.replace(/\s*\(.*\)\s*$/, "")).join(", ")}.` : ` 강남역 안에 영업 중인 다른 ${closedHit.type}는 없어요.`);
      out.blocks = null;
      console.log("AI closed shop", closedHit.id);
    }
  }
  // 0.13 고장·통제 신고가 확인된 시설(출구 엘리베이터 등)로는 안내하지 않는다 (2026-12-11 사용자 시험: 10번 출구 엘리베이터 고장 핀이 확인됐는데
  // '그곳으로 나가고 싶어' → 그 엘리베이터까지 경로). 층 연결점은 앱이 피하는 길을 계산하지만, 도착 자체가 막힌 시설이면 피할 길이 없다.
  // 도착 → 같은 종류(같은 층, 개찰구 안·밖 같은 쪽) 다른 시설 후보(choose_route_place), 경유지 → 빼기, 시설 이동 → 그대로 두고 알림. 답변 글은 서버가 쓴다
  let blockedHit = null, blockedMode = null;
  if (!choice && !closedHit && places.length) {
    const isBlocked = p => !!p && !!p.blocked && p.blocked.status === "confirmed";
    const blockedOf = ep => {
      if (!ep) return null;
      if (ep.placeId) { const p = placeById.get(ep.placeId); return isBlocked(p) ? p : null; }
      const o = ep.pinId && byId.has(ep.pinId) ? byId.get(ep.pinId).obstacle : null;   // 고장 핀 자체로 안내 → 핀이 가리키는 시설
      if (!o || o.status !== "confirmed" || typeof o.placeId !== "string") return null;
      const p = placeById.get(o.placeId);
      return isBlocked(p) ? p : null;
    };
    const gateIn = p => /개찰구\s*안/.test(p.name);
    const sex = p => (String(p.name).match(/여자|남자/) || [])[0] || null;
    const altsFor = b => {
      const all = places.filter(p => p.id !== b.id && p.type === b.type && p.floor === b.floor && p.group !== "매장" && !isBlocked(p) && gateIn(p) === gateIn(b));
      // 화장실은 같은 성별(이름의 여자·남자)이 있으면 그것만 (고장 난 여자 화장실 → 옆 남자 화장실을 후보로 내지 않게)
      const same = sex(b) ? all.filter(p => !sex(p) || sex(p) === sex(b)) : all;
      return same.length ? same : all;
    };
    const note = (b, mode) => { if (!blockedHit) { blockedHit = b; blockedMode = mode; } };
    actions = actions.flatMap(a => {
      if (a.type === "focus_place" || a.type === "focus_pin") {
        const b = blockedOf(a.placeId ? { placeId: a.placeId } : { pinId: a.pinId });
        if (b) note(b, "focus");
        return [a];
      }
      if (a.type !== "show_indoor_route") return [a];
      const via = (a.via || []).filter(ep => { const b = blockedOf(ep); if (b) note(b, "via"); return !b; });
      const out1 = { ...a };
      if (via.length) out1.via = via; else delete out1.via;
      const bTo = blockedOf(a.to);
      if (!bTo) return [out1];
      const alts = altsFor(bTo);
      blockedHit = bTo;
      if (!alts.length) { blockedMode = "noalt"; return [out1]; }
      blockedMode = "end";
      const act = { type: "choose_route_place", from: a.from || null, to: null, candidates: alts.slice(0, MAX_CHOICES).map(p => ({ placeId: p.id })), role: "end", label: bTo.type };
      if (via.length) act.via = via;
      return [act];
    });
    if (blockedMode === "end") actions = actions.filter(a => a.type === "choose_route_place");   // 후보를 고르는 동안 다른 이동은 하지 않는다
    if (blockedHit) {
      const nm = blockedHit.name.replace(/\s*\(.*\)\s*$/, "").trim();
      const full = blockedHit.name;
      const last = nm.charCodeAt(nm.length - 1);
      const eun = last >= 0xac00 && last <= 0xd7a3 ? ((last - 0xac00) % 28 ? "은" : "는") : "은(는)";
      const head = `${full}${eun} 고장 신고가 확인돼 지금 이용할 수 없어요.`;
      if (blockedMode === "end") {
        reply.text = `${head} 아래 다른 ${blockedHit.type} 중에서 도착(또는 경유지)으로 골라 주세요.${/엘리베이터|에스컬레이터/.test(blockedHit.type) ? " 계단을 이용할 수 있으면 가려는 출구를 말씀해 주세요." : ""}`;
        out.blocks = null;
      } else if (blockedMode === "via") {
        reply.text = `${head} 그곳은 빼고 경로를 지도에 표시했어요.`;
        out.blocks = null;
      } else if (blockedMode === "noalt") {
        reply.text = `${head} 다른 ${blockedHit.type}가 없어 그대로 안내해요.`;
        out.blocks = null;
      } else if (!reply.text.includes("고장")) {
        reply.text = `${reply.text.trim()} ⚠️ ${head}`;
        if (Array.isArray(out.blocks)) out.blocks = [...out.blocks, { type: "callout", tone: "warning", text: head }];
      }
      console.log("AI blocked place", blockedHit.id, blockedMode);
    }
  }
  if (sbdFix && !choice && !closedHit && !blockedHit) {
    const fromPlace = (() => { const r = actions.find(a => a.type === "show_indoor_route"); return r && r.from && r.from.placeId ? placeById.get(r.from.placeId) : null; })();
    const sideTxt = sbdFix.name === "신분당선 승강장" ? " 신논현 방면(신사행)은 승강장 서쪽, 양재 방면(광교행)은 동쪽 가장자리에서 타요." : ` ${sbdFix.name.replace(/\s*승강장.*$/, "")}은 승강장 ${sbdSide(sbdFix)} 가장자리에서 타요.`;
    const arrHead = arrival ? arrivalLead(arrival) + " " : "";
    reply.text = `${arrHead}신분당선은 지하 4층 승강장에서 타요.${sideTxt} ${fromPlace ? fromPlace.name.replace(/\s*\(.*\)\s*$/, "") + "에서 " : ""}${stepFree ? "엘리베이터로" : "신분당선 계단·에스컬레이터로"} 내려가 승강장까지 가는 경로를 지도에 표시했어요.`;
    out.blocks = null;
  }
  // 승강장을 바로잡았으면 답변 첫머리에 방면을 넣는다 (AI 글이 반대 방면이거나 방면이 없을 수 있어서)
  if (platformFix) {
    const dirOf = p => p.name.replace(/\s*\(.*\)\s*$/, "").replace(/\s*승강장$/, "");   // '역삼 방면'
    const dir = dirOf(platformFix.place);
    const circle = (platformFix.place.desc.match(/2호선\s*(내선순환|외선순환)/) || [])[1];
    const isSbd = /신분당선/.test(platformFix.place.name);
    const other = isSbd ? null : allPlaces.find(p => p.type === "승강장" && p.id !== platformFix.place.id && /2호선/.test(p.desc || ""));
    if (isSbd) {
      // 방면이 없거나 승강장 서쪽·동쪽 안내가 없으면 서버 글로 (2026-12-11 실제 시험: AI 글에 가장자리 안내가 빠짐)
      if (!platformFix.dir || !reply.text.includes(platformFix.dir.replace(/\s*방면$/, "")) || !reply.text.includes(sbdSide(platformFix.place) || "\u0000")) {
        reply.text = `신분당선 ${platformFix.dir ? platformFix.dir + " " : ""}열차를 타세요(승강장 ${sbdSide(platformFix.place)} 가장자리). ${platformFix.name}까지 ${platformFix.stops}정거장이에요. 신분당선 승강장(B4)까지 경로를 지도에 표시했어요.`;
        out.blocks = null;
      }
    } else if (!reply.text.includes(dir) || (other && reply.text.includes(dirOf(other)))) {
      reply.text = `2호선 ${dir}${circle ? `(${circle})` : ""} 승강장에서 타세요. ${platformFix.name}까지 ${platformFix.stops}정거장이에요.`;
      out.blocks = null;   // 반대 방면을 말한 블록이 남지 않게 (아래에서 요약 문단·승강장 카드를 다시 만든다)
    }
    // 역 사이 경로 단계 글에 남은 반대 방면도 바꾼다 ('홍대입구역 어떻게 가?' → AI가 역삼 방면이라 쓴 단계, 2026-12-03 실제 시험)
    if (route && other) {
      const oDir = dirOf(other), oCircle = (other.desc && other.desc.match(/2호선\s*(내선순환|외선순환)/) || [])[1];
      const fix = t => typeof t !== "string" ? t
        : t.split(oDir).join(dir).split(oDir.replace(/\s+/g, "")).join(dir).split(oCircle || " ").join(circle || oCircle || "");
      route.steps.forEach(st => { for (const k of ["text", "line", "to", "from"]) if (st[k]) st[k] = fix(st[k]); });
    }
  }
  // 신분당선 방면 승강장으로 가는데 답변에 승강장 서쪽·동쪽 안내가 없으면 붙인다 (AI가 승강장을 맞게 골라 서버가 글을 안 바꾼 경우)
  if (!closedHit && !choice) {
    const r = actions.find(a => a.type === "show_indoor_route" && a.to && a.to.placeId);
    const sp = r ? placeById.get(r.to.placeId) : null;
    const side = sp && sp.type === "승강장" && /신분당선/.test(sp.name) ? sbdSide(sp) : "";
    if (side && !reply.text.includes(side)) {
      reply.text = `${reply.text.trim()} ${sp.name.replace(/\s*승강장.*$/, "")}은 승강장 ${side} 가장자리에서 타요.`;
      if (Array.isArray(out.blocks) && out.blocks.length) out.blocks = null;
    }
  }
  // 신분당선 승강장에서 출발하는 말인데 AI가 출발을 비웠으면 채운다 (SBD_FROM_RE)
  if (SBD_FROM_RE.test(message)) {
    const r = actions.find(a => a.type === "show_indoor_route" || a.type === "choose_route_place");
    const sp = allPlaces.find(p => p.type === "승강장" && p.name === "신분당선 승강장");
    if (r && !r.from && sp && !(r.to && r.to.placeId === sp.id)) r.from = { placeId: sp.id };
  }
  // 0.14 계단 없이: 경로 명령에 stepFree를 달고(앱이 엘리베이터만으로 계산), 출구로 나가는 길은 출구 쪽 엘리베이터로 바꾼다.
  // 답변 글의 '계단·에스컬레이터로'도 엘리베이터로 (2026-12-17 사용자 보고: '계단 없는 길'인데 계단·에스컬레이터로 안내)
  if (stepFree) {
    let exitNote = "";
    const exitElevator = exit => {   // 출구 near 대신 엘리베이터 near의 그 출구 거리로 가장 가까운 것 (2호선·신분당선 층 이동 엘리베이터 빼고)
      const nums = exitNumbersIn(exit.name);
      let best = null, bestD = Infinity;
      allPlaces.forEach(p => {
        if (p.type !== "엘리베이터" || p.floor !== exit.floor || /^(2호선|신분당선)/.test(p.name)) return;
        const byName = [...exitNumbersIn(p.name)].some(n => nums.has(n)) ? 0.5 : Infinity;
        const fromNear = String(p.near || "").split("·").map(t => t.trim().match(/^(.*?)\s+([0-9]+)m$/)).filter(Boolean)
          .filter(m => /출구/.test(m[1]) && [...exitNumbersIn(m[1])].some(n => nums.has(n))).map(m => Number(m[2]));
        const d = Math.min(byName, ...fromNear);
        if (d < bestD) { bestD = d; best = p; }
      });
      return best;
    };
    actions.forEach(a => {
      if (a.type !== "show_indoor_route" && a.type !== "choose_route_place") return;
      a.stepFree = true;
      const ex = a.to && a.to.placeId ? placeById.get(a.to.placeId) || allPlaces.find(p => p.id === a.to.placeId) : null;
      if (ex && ex.type === "출구") {
        const el = exitElevator(ex);
        if (el) { a.to = { placeId: el.id }; exitNote = `${ex.name}에는 계단이 있어서, 계단 없이 지상으로 나갈 수 있는 ${el.name}까지 안내해요.`; console.log("AI step-free exit", ex.id, "->", el.id); }
        else exitNote = `${ex.name}에는 계단이 있어서, 계단 없이 지상으로 나갈 수 있는 가장 가까운 출구 엘리베이터까지 안내해요.`;   // 앱이 좌표로 가장 가까운 출구 엘리베이터로 바꾼다
      }
    });
    const hasRoute = actions.some(a => a.type === "show_indoor_route" || a.type === "choose_route_place");
    if (hasRoute) {
      const fixTxt = t => typeof t !== "string" ? t : t.replace(/(신분당선\s*|2호선\s*)?(계단\s*·\s*에스컬레이터|계단이나\s*에스컬레이터|에스컬레이터|계단)\s*(으로|로|을\s*타고|를\s*타고|을\s*이용해|를\s*이용해)/g, "엘리베이터로");
      reply.text = fixTxt(reply.text);
      if (Array.isArray(out.blocks)) out.blocks = out.blocks.map(b => b && typeof b === "object" ? { ...b, ...(b.text ? { text: fixTxt(b.text) } : {}), ...(Array.isArray(b.items) ? { items: b.items.map(fixTxt) } : {}) } : b);
      // 출구를 엘리베이터로 바꿨으면 AI 글('9번 출구까지 경로를 표시했어요')과 어긋나므로 서버 글로
      if (exitNote) { reply.text = `${exitNote} 계단·에스컬레이터 없이 엘리베이터로만 가는 경로를 지도에 표시했어요.`; out.blocks = null; }
      // 층을 옮기는 길인데 글에 엘리베이터 말이 없으면 덧붙인다 (같은 층이면 붙이지 않음)
      const ra2 = actions.find(a => a.type === "show_indoor_route");
      const flOf = ep => ep && ep.placeId ? (placeById.get(ep.placeId) || {}).floor : null;
      const crosses = ra2 && flOf(ra2.from) && flOf(ra2.to) && flOf(ra2.from) !== flOf(ra2.to);
      if (crosses && !/엘리베이터/.test(reply.text)) reply.text = `${reply.text.trim()} 계단·에스컬레이터 없이 엘리베이터로만 가는 길이에요.`;
    }
  }
  let blocks = sanitizeBlocks(out.blocks, byId, placeById).map(b => ({
    ...b,
    ...(b.text ? { text: stripPlaceIds(b.text) } : {}),
    ...(b.items ? { items: b.items.map(stripPlaceIds) } : {}),
    ...(b.rows ? { rows: b.rows.map(r => r.map(stripPlaceIds)) } : {}),
  }));
  if (swappedToPin) blocks = blocks.filter(b => b.type !== "places");   // 핀으로 바로잡았으면 시설 카드는 뺀다
  // 경로가 있으면 화면이 route를 단계별로 따로 그리므로, 같은 내용의 번호 목록 블록은 뺀다
  if (route && route.steps.length) blocks = blocks.filter(b => b.type !== "steps");
  blocks = ensurePinCards(blocks, actions, pins, reply.text);
  // places 카드에는 안내하는 시설과 같은 종류만 남긴다 (AI가 화장실 카드에 비상조명등·소화전을 섞은 사례, 2026-12-03)
  const mainPlace = (() => {
    const fa = actions.find(a => a.type === "focus_place");
    const ra = actions.find(a => a.type === "show_indoor_route" && a.to && a.to.placeId);
    const id = fa ? fa.placeId : ra ? ra.to.placeId : null;
    return id ? placeById.get(id) : null;
  })();
  if (mainPlace) {
    blocks = blocks.map(b => b.type !== "places" ? b
      : { ...b, placeIds: b.placeIds.filter(id => placeById.get(id).type === mainPlace.type) })
      .filter(b => b.type !== "places" || b.placeIds.length);
  }
  blocks = ensurePlaceCards(blocks, actions, platformFix ? allPlaces : places, reply.text);
  // 119 안내가 있는데 비상 상자가 없으면, 첫 문단을 비상 상자로 바꿔 눈에 띄게 한다
  if (/119/.test(reply.text) && !blocks.some(b => b.type === "callout" && b.tone === "emergency")) {
    const i = blocks.findIndex(b => b.type === "paragraph" && /119/.test(b.text));
    if (i >= 0) blocks[i] = { type: "callout", tone: "emergency", text: blocks[i].text };
    else blocks.unshift({ type: "callout", tone: "emergency", text: reply.text });
    blocks = blocks.slice(0, MAX_BLOCKS);
  }
  if (blocks.length) reply.blocks = blocks;
  if (Array.isArray(out._sources) && out._sources.length) reply.sources = out._sources;
  if (typeof out._searchSuggestionHtml === "string" && out._searchSuggestionHtml) reply.searchSuggestionHtml = out._searchSuggestionHtml;

  return {
    schemaVersion: SCHEMA_VERSION,
    intent: typeof out.intent === "string" ? out.intent : "general",
    aboutStation: typeof out.aboutStation === "string" ? out.aboutStation : null,
    reply,
    route: arrival ? null : route,   // 0.10 도착: 이미 타고 온 역 사이 경로는 보여 주지 않는다
    actions,
  };
}

// 길안내와 무관한 질문에 대한 고정 응답 (규격 0.5: intent=off_topic)
/* ---------------- 0.15 노선도 길찾기 (show_metro_route) ---------------- */
const MAX_METRO_STATIONS = 8;
const MAX_METRO_VIA = 3;
// 이동을 묻는 말 / 역 시설·운영 정보를 묻는 말(이쪽이면 길찾기가 아니라 예전처럼 AI·웹 검색)
const METRO_TRAVEL_RE = /(가는|가려|가고|가야|갈래|갈 ?수|가요|가자|가$|가\?|이동|경로|길찾|길 찾|가는 ?길|환승|갈아타|타고|타야|몇 ?정거장|어떻게|까지|들러|들렀|들르|경유|거쳐)/;
const METRO_INFO_RE = /(화장실|엘리베이터|에스컬레이터|출구|개찰구|ATM|보관함|수유실|AED|막차|첫차|시간표|배차|요금|맛집|카페|편의점|주차|분실|몇 ?분|얼마나 걸)/;

function readMetroStations(ctx) {
  const list = Array.isArray(ctx.metroStations) ? ctx.metroStations.slice(0, MAX_METRO_STATIONS) : [];
  const out = [];
  list.forEach(s => {
    if (!s || typeof s.name !== "string") return;
    const name = s.name.replace(/역$/, "").trim().slice(0, 20);
    if (!name || /[<>{}]/.test(name) || out.some(o => o.name === name)) return;
    out.push({ name, role: ["start", "via", "end"].includes(s.role) ? s.role : null });
  });
  return out;
}

// 질문이 노선도 길찾기면 { from, to, via[] } (역 이름), 아니면 null
export function metroRouteForMessage(message, ctx, arrival) {
  if (arrival) return null;   // '사당역에서 출발해서 강남역에서 내렸어' = 강남역 실내 길안내
  const list = readMetroStations(ctx);
  if (!list.length || !METRO_TRAVEL_RE.test(message) || METRO_INFO_RE.test(message)) return null;
  // 강남역 실내에서 묻는 '강남역에서 ○○ 가려면'·'○○ 가려면'은 예전처럼 승강장까지 실내 길안내 (A-3)
  if (ctx.indoor && (list.length < 2 || isGangnam(list[0].name) || list.find(s => s.role === "start" && isGangnam(s.name)))) return null;
  let start = list.find(s => s.role === "start") || null;
  let end = [...list].reverse().find(s => s.role === "end" && s !== start) || null;
  const rest = list.filter(s => s !== start && s !== end);
  if (list.length === 1) {
    return start ? { from: start.name, to: null, via: [] } : { from: null, to: list[0].name, via: [] };
  }
  if (!start) { const s = rest.find(x => x.role !== "via" && x.role !== "end") || rest.find(x => x.role !== "end"); if (s) { start = s; rest.splice(rest.indexOf(s), 1); } }
  if (!end) { const e = [...rest].reverse().find(x => x.role !== "via") || rest[rest.length - 1]; if (e) { end = e; rest.splice(rest.indexOf(e), 1); } }
  return { from: start ? start.name : null, to: end ? end.name : null, via: rest.slice(0, MAX_METRO_VIA).map(s => s.name) };
}

function metroRouteResponse(m) {
  const yeok = n => n + "역";
  let text;
  if (m.from && m.to) {
    text = `${yeok(m.from)}에서 ${m.via.length ? m.via.map(yeok).join("·") + "을 들러 " : ""}${yeok(m.to)}까지 가는 길을 노선도에 표시했어요. 타는 방면·갈아타는 역·정거장 수는 아래 안내를 확인하세요.`;
  } else if (m.to) {
    text = `${yeok(m.to)}까지 가는 길을 찾을게요. 출발역을 노선도에서 누르거나 검색해 주세요.`;
  } else {
    text = `${yeok(m.from)}에서 출발하는 길을 찾을게요. 도착역을 노선도에서 누르거나 검색해 주세요.`;
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    intent: "route_plan",
    aboutStation: null,
    reply: { text },
    route: null,
    actions: [{ type: "show_metro_route", from: m.from, to: m.to, via: m.via }],
  };
}

function offTopicResponse() {
  const text = "sub note는 지하철 길안내와 역 시설 안내만 도와드릴 수 있어요. 길안내와 관련된 내용으로 다시 질문해주세요.";
  return {
    schemaVersion: SCHEMA_VERSION,
    intent: "off_topic",
    aboutStation: null,
    reply: {
      text,
      blocks: [
        { type: "callout", tone: "info", text },
        { type: "bullets", title: "이렇게 물어보세요", items: [
          "건대입구역에서 판교역까지 어떻게 가?",
          "강남역 화장실 어디 있어?",
          "엘리베이터 있는 출구 알려줘",
        ] },
      ],
    },
    route: null,
    actions: [],
  };
}

function fallback(text) {
  return { schemaVersion: SCHEMA_VERSION, intent: "general", reply: { text }, route: null, actions: [] };
}

function json(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json; charset=utf-8" },
  });
}
