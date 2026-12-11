// 2026-12-10 d5c99d0에서 지운 걸으며 안내 JS (예전 index.html 그대로, 앱이 읽지 않음)
        body.onclick = (ev) => { ev.stopPropagation(); focusAiPlace(pl.id, false); };

// ----- 예전 3479행 -----
    // 사용자가 AI 답변의 핀 카드·핀 버튼을 눌렀을 때: 답변 창을 닫아(✕와 같음) 지도를 가리지 않게 하고 그 핀으로 이동.
    // (AI 응답 직후 자동 이동(applyAiActions)은 답변을 읽어야 하므로 창을 닫지 않는다)

// ----- 예전 3482행 -----
      if (!indoorView.classList.contains("hidden")) closeAiReply();

// ----- 예전 3505행 -----
      if (!indoorView.classList.contains("hidden")) closeAiReply();

// ----- 예전 3853행 -----
      else if (next === "mypage") { renderMypage(); updateStrideSetting(); }

// ----- 예전 5592행 -----
       - '걸으며 안내 시작'을 누르면 층별 모델로 돌아와 지금 층 구간만 그린다 (exitRouteOverview). 패널 버튼으로 오갈 수도 있다.

// ----- 예전 5762행 -----
      if (!indoorRoute || walkNav.started || !scene) return;

// ----- 예전 5773행 -----
      if (indoorRoute !== route || walkNav.started || !routeModeOn) return;

// ----- 예전 5840행 -----
          else if (seg.exit) routeGroup.add(createRouteLabel(`${seg.exit.connector.type} ${connectorArrow(seg.floor, seg.exit.toFloor)} ${seg.exit.toFloor}로`, ROUTE_TRANSFER_COLOR, last, seg.floor));

// ----- 예전 5850행 -----
      renderWalkProgress();   // 걸으며 안내 중이면 지나온 부분·현재 위치 점

// ----- 예전 5891행 -----
      updateWalkHeadingArrow();   // 지도를 돌리거나 2D↔3D를 바꾸면 화면에서 방향 부채꼴이 가리키는 각도도 바뀐다

// ----- 예전 5910행 -----
      resetWalkNav();

// ----- 예전 5963행 -----
    // 접혔을 때 보이는 한 줄: 걸으며 안내 상태 > 요약(거리·시간) > 지금 할 일

// ----- 예전 5967행 -----
      const walkStatus = document.getElementById("route-walk-status");

// ----- 예전 5970행 -----
      if (walkNav.started && walkStatus && walkStatus.textContent) text = walkStatus.textContent;
      else if (summary && summary.textContent) text = summary.textContent;

// ----- 예전 6136행 -----
      resetWalkNav();   // 경로가 바뀌면 걸으며 안내도 처음부터

// ----- 예전 6179행 -----
      // 걸으며 안내 중이고 지금 층 구간을 걷고 있었으면 현재 위치도 다음 층 구간 처음으로
      const ws = walkNav.started && walkSeg();
      if (ws && ws.floor === activeFloor && ws.exit) advanceWalkToNextSegment();

// ----- 예전 6185행 -----
    // 이 층에서 다른 층으로 옮겨 가는 구간 (걷는 중이면 지금 걷는 구간 우선)

// ----- 예전 6188행 -----
      const ws = walkNav.started && walkSeg();
      if (ws && ws.floor === floor) return ws.exit ? ws : null;

// ----- 예전 6356행 -----
      // 전체 경로 ↔ 층별 보기 버튼 (길안내 중에는 층별만)

// ----- 예전 6358행 -----
      viewBtn.hidden = !indoorRoute || walkNav.started;
      viewBtn.textContent = routeOverviewOn ? "🗺️ 층별로 보기" : "🏢 전체 경로 한눈에 보기";

// ----- 예전 6361행 -----
      updateWalkPanel();

// ----- 예전 6365행 -----
    /* ---------- 걸으며 안내 (보행 추측 항법 1단계) ----------
       경로를 정한 뒤 '걸으며 안내 시작'을 누르면, 휴대폰 가속도 센서로 걸음을 세고 걸음 수 × 보폭(walkStride, 3단계 보정)만큼
       경로선 위의 '현재 위치' 점을 앞으로 옮긴다. 지나온 부분은 회색, 패널에 걸음 수·이동 거리·남은 거리.
       - 방향(나침반)은 위치 계산에 쓰지 않는다: 역 안은 철골·전동차 때문에 나침반이 크게 틀어져서, 경로를 따라간다고 보고 거리만 쓴다.
       - 층 연결점(구간 끝)에 닿으면 멈춰 기다린다 → '…타고 B2로 이동' 버튼을 누르면 다음 층 구간 처음부터 이어서.
         (웹에서는 기압 센서를 못 써서 층 이동을 자동으로 알 수 없다)
       - 실제보다 앞서거나 뒤처지면 경로선 가까이(WALK_SNAP_M 안)를 탭해 위치를 맞춘다.
       - 걸음 감지 (onDeviceMotion → onStepCandidate):
         ① 흔들림 = 가속도 크기를 부드럽게 한 값(lp, STEP_LP_TAU) − 느린 평균(base = 중력, STEP_BASE_TAU). 시간 기준이라 센서 주기와 무관.
         ② 봉우리: 흔들림이 기준(thr)을 넘었다가 thr×0.3 아래로 내려오면 '걸음 후보' 하나. 다시 0 아래(골)로 내려가야 다음 후보를 받는다.
            기준은 고정값이 아니라 최근 봉우리 세기(peakAvg)의 STEP_PEAK_RATIO배(최소 STEP_MIN_PEAK) → 폰을 들고 살살 걸어도(작은 흔들림)
            팔을 흔들며 걸어도(큰 흔들림) 맞춰진다. peakAvg는 후보가 없으면 천천히 기본값으로 돌아온다.
         ③ 리듬 확인: 후보 간격이 STEP_MIN_MS~STEP_MAX_MS이고 앞 간격과 ±STEP_RHYTHM_TOL 안이면 '리듬이 맞는 후보'.
            이런 후보가 STEP_CONFIRM개 연속으로 모여야 '걷는 중'으로 보고 그때 모인 걸음을 한꺼번에 센다. 그 뒤로는 하나씩.
            → 폰을 몇 번 흔드는 것·너무 빠른 흔들기(STEP_MIN_MS 미만)는 세지 않는다. 걷는 리듬으로 계속 흔들면 구분할 수 없다(한계).
         - 주소에 ?walkdebug=1이면 안내 줄에 흔들림·기준·후보 수를 보여 준다 (기준값 맞출 때).
       - 아이폰은 센서 권한을 버튼 탭 안에서 받아야 한다(DeviceMotionEvent.requestPermission). 안드로이드는 권한 창 없음.
       - 안내 중엔 화면이 꺼지지 않게 한다(Wake Lock). 화면이 꺼지거나 앱이 뒤로 가면 센서가 멈춘다.
       - PC(마우스)나 주소에 ?walktest=1이면 '+1걸음 (시험)' 버튼이 보인다. */
    /* 보폭 (3단계): 기본 WALK_STRIDE_M. 설정은 마이페이지 '설정'(#setting-stride)에 있고, 이 기기(localStorage STRIDE_KEY)에 저장한다.
       - 키로 맞추기: 보폭 ≈ 키 × STRIDE_PER_HEIGHT (걷는 보폭은 키의 약 41~42%)
       - 직접 입력: m 단위
       - 경로로 재기: 10걸음(STRIDE_SUGGEST_MIN_STEPS) 이상 걸은 뒤 경로선을 탭해 현재 위치를 맞추면, 경로 위에서 실제로 온 거리 ÷ 움직인 걸음 수로
         보폭을 계산해 5%(STRIDE_SUGGEST_DIFF) 넘게 다르면 '이 값으로 맞추기' 버튼을 띄운다 (경로선이 줄자 역할).
         층 연결점에서 기다리는 동안 센 걸음(에스컬레이터 위 등)은 빼고 계산한다(walkNav.movingSteps).
       - 걸음 감지가 부정확하면 경로로 잰 보폭도 그만큼 틀어진다 (걸음 수를 실제보다 적게 세면 보폭이 커진다). */
    const WALK_STRIDE_M = 0.7;     // 기본 보폭 (m)
    const STRIDE_MIN = 0.4, STRIDE_MAX = 1.0;
    const STRIDE_PER_HEIGHT = 0.415;
    const STRIDE_SUGGEST_MIN_STEPS = 10;
    const STRIDE_SUGGEST_DIFF = 0.05;
    const STRIDE_KEY = "subnote-stride-m";
    let walkStride = WALK_STRIDE_M;
    let walkStrideCustom = false;    // 사용자가 정한 값인지 (표시용)
    try {
      const saved = parseFloat(localStorage.getItem(STRIDE_KEY));
      if (saved >= STRIDE_MIN && saved <= STRIDE_MAX) { walkStride = saved; walkStrideCustom = true; }
    } catch (err) {}
    const STEP_LP_TAU = 0.06;      // 흔들림을 부드럽게 하는 시간(초). 이보다 빠른 잔떨림은 지운다
    const STEP_BASE_TAU = 1.2;     // 중력(느린 평균)을 따라가는 시간(초). 걸음 한 번(0.5초)보다 충분히 길게
    const STEP_MIN_PEAK = 0.2;     // 이보다 작은 흔들림(m/s²)은 걸음 후보로 보지 않는다 (손떨림)
    const STEP_PEAK_RATIO = 0.4;   // 기준 = 최근 봉우리 세기 × 이 비율
    const STEP_PEAK_DEFAULT = 0.6; // 최근 봉우리 세기의 시작값·돌아가는 값
    const STEP_MIN_MS = 330;       // 걸음 사이 최소 간격 (이보다 빠르면 흔드는 것으로 본다. 빠른 걸음 약 2.5걸음/초 = 400ms)
    const STEP_MAX_MS = 1100;      // 걸음 사이 최대 간격 (이보다 길면 멈춘 것으로 본다)
    const STEP_RHYTHM_TOL = 0.35;  // 앞 간격과 이 비율(±35%) 안이어야 리듬이 맞는다
    const STEP_CONFIRM = 5;        // 리듬이 맞는 후보가 연속 이만큼 모여야 걷는 중으로 본다
    /* 리듬 계수기 (2026-12-01, 사용자가 보낸 실제 기록 2개로 맞춤): 폰을 든 손을 내리고 앞뒤로 흔들며 걸으면
       흔들림 크기가 '한 번 흔드는 주기(앞→뒤→앞 ≈ 1.08초) = 두 걸음'마다 반복되고, 그 안에 100~300ms 간격의 뾰족한 봉우리가 여러 개 생긴다.
       → 봉우리 계수기는 '너무 빠름 = 흔들기'로 계속 초기화돼 0걸음이었다.
       그래서 최근 PERIODIC_WIN_MS(4초) 흔들림을 고정 간격(PERIODIC_TICK_MS)으로 모아 자기상관으로 '반복 주기'를 찾는다:
       0.3~1.4초 사이 봉우리 중 가장 센 것의 0.7배 이상인 첫 봉우리 = 반복 주기. 주기가 PERIODIC_STRIDE_MS(0.8초) 이상이면
       한 번 흔들기 = 두 걸음으로 보고 걸음 간격 = 주기/2. 반복이 뚜렷하고(r ≥ PERIODIC_MIN_R), 창 앞·뒤 절반과 최근 1초에도 흔들림이 있으면
       '리듬 걷기'로 보고 PERIODIC_EVAL_MS(0.5초)마다 그동안의 걸음(0.5초 ÷ 걸음 간격)을 더한다. 처음 켜질 때는 창 4초 동안의 걸음을 한꺼번에.
       봉우리 계수기가 이미 걷는 중이면 그쪽이 센다(겹쳐 세지 않게). 리듬 계수기가 세는 동안에는 봉우리 계수기가 세지 않는다.
       흔들기와 구분: ① 창을 1초씩 4토막으로 나눠 모든 토막에 흔들림이 있어야 하고(몇 번 흔든 것 제외),
       ② 0.1~0.3초 간격의 반복이 더 뚜렷하면 손으로 빠르게 흔드는 것으로 보고, ③ 같은 걸음 간격이 두 번 연달아(0.5초 간격) 나와야 켠다(불규칙 흔들기 제외).
       잠깐 꺼졌다 다시 켜질 때는 꺼져 있던 동안의 걸음만 더한다(겹쳐 세지 않게).
       한계: 걷는 리듬으로 4초 넘게 계속 흔들면 걷기로 센다 (예전과 같음). */
    const PERIODIC_TICK_MS = 20;
    const PERIODIC_WIN_MS = 4000;
    const PERIODIC_EVAL_MS = 500;
    const PERIODIC_MIN_STD = 0.35;     // 흔들림 표준편차(m/s²)가 이보다 작으면 걷지 않는 것으로 본다
    const PERIODIC_MIN_R = 0.3;        // 자기상관이 이보다 약하면 반복이 아니다
    const PERIODIC_STRIDE_MS = 800;    // 반복 주기가 이 이상이면 '두 걸음(한 번 흔들기)' 주기로 본다
    const PERIODIC_MIN_STEP_MS = 300;  // 걸음 간격이 이보다 짧으면 흔들기로 본다
    const walkDebug = /(?:\?|&)walkdebug=1(?:&|$)/.test(location.search);
    const WALK_SNAP_M = 8;         // 위치 맞추기: 경로선에서 이 거리(m) 안을 탭해야 맞춘다
    const WALK_MARKER_PX = 30;     // 현재 위치 점 크기 (화면 픽셀)
    const walkTestMode = /(?:\?|&)walktest=1(?:&|$)/.test(location.search) || !matchMedia("(pointer: coarse)").matches;
    // started: 한 번이라도 시작함(점 표시) / on: 지금 걸음을 세는 중 / sensor: "ok" | "waiting" | "none" | "denied"
    // movingSteps: 위치를 실제로 옮긴 걸음 수(층 연결점에서 기다리며 센 걸음 제외, 경로로 보폭 잴 때 씀) / strideSuggest: 제안 보폭(m) 또는 null
    // hiddenAt: 걷는 중 앱을 떠난 시각(ms) / pace: 떠나기 직전 걸음 속도 / stepLog: 최근 10초 걸음 기록 / missed: 돌아왔을 때 '못 센 동안' 안내 {secs, est}
    const walkNav = { started: false, on: false, steps: 0, movingSteps: 0, strideSuggest: null, segIndex: 0, segDist: 0, atConnector: false, arrived: false, sensor: "waiting",
                      hiddenAt: null, pace: null, stepLog: [], missed: null };
    const motionState = {
      lp: null, base: null, lastT: 0, armed: true, inPeak: false, peak: 0, peakAvg: STEP_PEAK_DEFAULT,
      lastCand: 0, lastInterval: 0, streak: 0, walking: false,
      buf: [], tickNext: 0, ticks: 0, periodicOn: false, periodicAcc: 0, stepMs: 0, pendingStepMs: 0, periodicOffAt: -Infinity,
      gotEvent: false, listening: false, checkTimer: null, debugText: "", debugAt: 0,
    };
    function resetStepDetector() {
      Object.assign(motionState, { lp: null, base: null, lastT: 0, armed: true, inPeak: false, peak: 0, peakAvg: STEP_PEAK_DEFAULT,
        lastCand: 0, lastInterval: 0, streak: 0, walking: false,
        buf: [], tickNext: 0, ticks: 0, periodicOn: false, periodicAcc: 0, stepMs: 0, pendingStepMs: 0, periodicOffAt: -Infinity });
    }
    let walkWakeLock = null;

    function polylineLength(pts) {
      let L = 0;
      for (let k = 1; k < pts.length; k++) L += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z);
      return L;
    }
    // 꺾은선 처음부터 d(m) 지점 → { p:{x,y,z}, k: 그 점이 속한 선분 시작 번호 }
    function pointAlongPolyline(pts, d) {
      for (let k = 1; k < pts.length; k++) {
        const a = pts[k - 1], b = pts[k];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        if (d <= len || k === pts.length - 1) {
          const t = len > 0 ? Math.min(1, Math.max(0, d / len)) : 0;
          return { p: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }, k: k - 1 };
        }
        d -= len;
      }
      return { p: { ...pts[0] }, k: 0 };
    }
    // 탭한 점을 꺾은선에 투영 → { along: 처음부터 거리, dist: 선까지 거리 }
    function projectOntoPolyline(pts, q) {
      let best = { along: 0, dist: Infinity }, acc = 0;
      for (let k = 1; k < pts.length; k++) {
        const a = pts[k - 1], b = pts[k];
        const dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz, len = Math.sqrt(len2);
        const t = len2 > 0 ? Math.min(1, Math.max(0, ((q.x - a.x) * dx + (q.z - a.z) * dz) / len2)) : 0;
        const dist = Math.hypot(q.x - (a.x + dx * t), q.z - (a.z + dz * t));
        if (dist < best.dist) best = { along: acc + len * t, dist };
        acc += len;
      }
      return best;
    }

    const walkSeg = () => indoorRoute && indoorRoute.segments[walkNav.segIndex];
    function walkedDistance() {
      if (!indoorRoute) return 0;
      let d = walkNav.segDist;
      for (let k = 0; k < walkNav.segIndex; k++) d += polylineLength(indoorRoute.segments[k].points);
      return d;
    }
    function walkTotalLength() {
      return indoorRoute ? indoorRoute.segments.reduce((s, seg) => s + polylineLength(seg.points), 0) : 0;
    }

    // 걸음 n개만큼 현재 위치를 옮긴다. 구간 끝에서 멈춘다 (층 연결점이면 다음 층 버튼을 기다리고, 마지막 구간이면 도착)
    function addWalkSteps(n) {
      const seg = walkSeg();
      if (!walkNav.on || !seg || walkNav.arrived) return;
      walkNav.steps += n;
      if (walkNav.atConnector) { updateWalkPanel(); return; }   // 에스컬레이터 위 등: 걸음만 세고 위치는 그대로
      const L = polylineLength(seg.points);
      walkNav.movingSteps += n;
      walkNav.segDist = Math.min(L, walkNav.segDist + n * walkStride);
      noteStepsForPace(n);
      updateWalkEndState(seg, L);
      renderWalkProgress();
      updateWalkPanel();
      keepWalkMarkerInView();
      saveWalkSession();
    }

    function updateWalkEndState(seg, L) {
      const atEnd = walkNav.segDist >= L - 0.01;
      if (atEnd && seg.viaEnd && walkNav.segIndex < indoorRoute.segments.length - 1) {
        // 경유지에 닿았다: 같은 자리에서 다음 구간이 시작되므로 바로 이어 간다 (층을 옮기지 않음)
        walkNav.segIndex++;
        walkNav.segDist = 0;
        walkNav.atConnector = false;
        walkNav.arrived = false;
        showToast(`${routeViaLabelText(seg.viaEnd)}에 도착했어요`);
        return;
      }
      walkNav.atConnector = atEnd && !!seg.exit && walkNav.segIndex < indoorRoute.segments.length - 1;
      const arrivedNow = atEnd && walkNav.segIndex === indoorRoute.segments.length - 1;
      if (arrivedNow && !walkNav.arrived) {
        walkNav.arrived = true;
        pauseWalkNav();
        showToast("도착했어요!");
      } else if (!arrivedNow) walkNav.arrived = false;
    }

    function simulateWalkStep() {
      if (walkNav.arrived) return;
      if (!walkNav.on) startWalkNav();
      addWalkSteps(1);
    }

    // 층 연결점을 타고 다음 층 구간으로 (다음 층 버튼에서 호출)
    function advanceWalkToNextSegment() {
      if (!indoorRoute || walkNav.segIndex >= indoorRoute.segments.length - 1) return;
      walkNav.segIndex++;
      walkNav.segDist = 0;
      walkNav.atConnector = false;
      renderWalkProgress();
      updateWalkPanel();
      saveWalkSession();
    }

    // 경로선 가까이를 탭하면 그 자리로 현재 위치를 맞춘다. 맞췄으면 true
    function correctWalkPosition(pt) {
      const seg = walkSeg();
      if (!seg) return false;
      if (seg.floor !== activeFloor) { showToast(`지금 안내 중인 구간은 ${seg.floor}에 있어요`); return true; }
      const pts = seg.points;
      const r = projectOntoPolyline(pts, pt);
      if (r.dist > WALK_SNAP_M) { showToast("경로선 가까이를 탭하면 그 자리로 현재 위치를 옮겨요"); return true; }
      walkNav.segDist = r.along;
      walkNav.missed = null;   // 위치를 직접 맞췄으면 '못 센 동안' 안내는 지난 일
      updateWalkEndState(seg, polylineLength(pts));
      suggestStrideFromRoute();
      renderWalkProgress();
      updateWalkPanel();
      saveWalkSession();
      return true;
    }

    // ---- 보폭 (3단계) ----
    function setWalkStride(m) {
      if (!isFinite(m)) return false;
      walkStride = Math.round(Math.min(STRIDE_MAX, Math.max(STRIDE_MIN, m)) * 100) / 100;
      walkStrideCustom = true;
      try { localStorage.setItem(STRIDE_KEY, String(walkStride)); } catch (err) {}
      walkNav.strideSuggest = null;
      showToast(`보폭을 ${walkStride.toFixed(2)}m로 맞췄어요`);
      updateWalkPanel();
      updateStrideSetting();
      return true;
    }

    // 위치를 맞춘 직후: 경로 위에서 온 거리 ÷ 움직인 걸음 수
    function suggestStrideFromRoute() {
      walkNav.strideSuggest = null;
      if (walkNav.movingSteps < STRIDE_SUGGEST_MIN_STEPS) return;
      const est = walkedDistance() / walkNav.movingSteps;
      if (est < STRIDE_MIN || est > STRIDE_MAX) return;   // 너무 이상한 값(걸음을 크게 놓침 등)은 제안하지 않는다
      if (Math.abs(est - walkStride) / walkStride > STRIDE_SUGGEST_DIFF) walkNav.strideSuggest = Math.round(est * 100) / 100;
    }

    function applyStrideSuggestion() {
      if (walkNav.strideSuggest) setWalkStride(walkNav.strideSuggest);
    }

    // 마이페이지 '설정'의 보폭 칸 (마이페이지를 열 때·값이 바뀔 때)
    function updateStrideSetting() {
      const v = document.getElementById("setting-stride-value");
      if (!v) return;
      v.textContent = `${walkStride.toFixed(2)}m` + (walkStrideCustom ? "" : " (기본)");
      document.getElementById("stride-manual-input").value = walkStride.toFixed(2);
      document.getElementById("btn-stride-reset").hidden = !walkStrideCustom;
    }

    function applyStrideHeight() {
      const input = document.getElementById("stride-height-input");
      const cm = parseFloat(input.value);
      if (!(cm >= 100 && cm <= 230)) { showToast("키를 cm로 넣어 주세요 (예: 170)"); return; }
      if (setWalkStride(cm / 100 * STRIDE_PER_HEIGHT)) input.value = "";
    }

    function applyStrideManual() {
      const m = parseFloat(document.getElementById("stride-manual-input").value);
      if (!(m >= STRIDE_MIN && m <= STRIDE_MAX)) { showToast(`보폭은 ${STRIDE_MIN}~${STRIDE_MAX}m 사이로 넣어 주세요`); updateStrideSetting(); return; }
      setWalkStride(m);
    }

    function resetWalkStride() {
      walkStride = WALK_STRIDE_M;
      walkStrideCustom = false;
      try { localStorage.removeItem(STRIDE_KEY); } catch (err) {}
      walkNav.strideSuggest = null;
      showToast(`보폭을 기본값 ${WALK_STRIDE_M.toFixed(2)}m로 되돌렸어요`);
      updateWalkPanel();
      updateStrideSetting();
    }

    // ---- 센서 ----
    function onDeviceMotion(e) {
      const a = e.accelerationIncludingGravity && e.accelerationIncludingGravity.x != null ? e.accelerationIncludingGravity : e.acceleration;
      if (!a || a.x == null) return;
      if (!motionState.gotEvent) { motionState.gotEvent = true; walkNav.sensor = "ok"; updateWalkPanel(); }
      const tNow = e.timeStamp || performance.now();
      if (sensorRec) recordSensorSample(e, a, tNow);
      feedStepSample(Math.hypot(a.x, a.y || 0, a.z || 0), tNow);
    }

    // 가속도 크기 한 개(m/s²)와 시각(ms)을 받아 걸음 후보를 찾는다 (시험 때는 이 함수에 가짜 신호를 넣는다)
    function feedStepSample(mag, t) {
      const ms = motionState;
      if (ms.lp === null) { ms.lp = ms.base = mag; ms.lastT = t; return; }
      const dt = Math.min(0.2, Math.max(0.002, (t - ms.lastT) / 1000));
      ms.lastT = t;
      ms.lp += (1 - Math.exp(-dt / STEP_LP_TAU)) * (mag - ms.lp);
      ms.base += (1 - Math.exp(-dt / STEP_BASE_TAU)) * (mag - ms.base);
      ms.peakAvg += (1 - Math.exp(-dt / 1.2)) * (STEP_PEAK_DEFAULT - ms.peakAvg);   // 후보가 없으면 1초 남짓에 기본값 쪽으로 (팔 흔들다 들고 걸을 때 빨리 맞춰지게)
      const dyn = ms.lp - ms.base;
      const thr = Math.max(STEP_MIN_PEAK, STEP_PEAK_RATIO * ms.peakAvg);
      if (!ms.inPeak) {
        if (ms.armed && dyn > thr) { ms.inPeak = true; ms.peak = dyn; }
        else if (!ms.armed && dyn < 0) ms.armed = true;   // 골(기준선 아래)을 지나야 다음 봉우리를 받는다
      } else {
        ms.peak = Math.max(ms.peak, dyn);
        if (dyn < thr * 0.3) { ms.inPeak = false; ms.armed = false; onStepCandidate(t, ms.peak); }
      }
      // 리듬 계수기: 흔들림을 고정 간격으로 쌓고 PERIODIC_EVAL_MS마다 검사
      if (!ms.tickNext) ms.tickNext = t;
      const winN = PERIODIC_WIN_MS / PERIODIC_TICK_MS, evalEvery = PERIODIC_EVAL_MS / PERIODIC_TICK_MS;
      while (t >= ms.tickNext) {
        ms.buf.push(dyn);
        if (ms.buf.length > winN) ms.buf.shift();
        ms.tickNext += PERIODIC_TICK_MS;
        if (++ms.ticks % evalEvery === 0) evalPeriodicSteps();
      }
      if (walkDebug && t - ms.debugAt > 250) {
        ms.debugAt = t;
        ms.debugText = `흔들림 ${dyn.toFixed(2)} · 기준 ${thr.toFixed(2)} · 후보 ${ms.streak}${ms.walking ? " · 걷는 중" : ""}`
          + (ms.periodicOn ? ` · 리듬 ${Math.round(ms.stepMs)}ms/걸음` : "");
        updateWalkPanel();
      }
    }

    function stopPeriodicSteps() {
      const ms = motionState;
      if (ms.periodicOn) ms.periodicOffAt = ms.tickNext;
      ms.periodicOn = false;
      ms.periodicAcc = 0;
      ms.pendingStepMs = 0;
    }

    function evalPeriodicSteps() {
      const ms = motionState, buf = ms.buf, N = buf.length;
      if (N < PERIODIC_WIN_MS / PERIODIC_TICK_MS) return;
      let mean = 0;
      for (const v of buf) mean += v;
      mean /= N;
      const x = buf.map(v => v - mean);
      const stdOf = (a, b) => { let q = 0; for (let i = a; i < b; i++) q += x[i] * x[i]; return Math.sqrt(q / (b - a)); };
      const std = stdOf(0, N);
      // 흔들림이 약하거나, 1초 토막 중 하나라도 조용하면(몇 번 흔든 것·멈춤) 걷기가 아니다
      const Q = N >> 2;
      let quietPart = false;
      for (let k = 0; k < 4; k++) if (stdOf(k * Q, (k + 1) * Q) < 0.35 * std) quietPart = true;
      if (std < PERIODIC_MIN_STD || quietPart) { stopPeriodicSteps(); return; }
      let q0 = 0;
      for (const v of x) q0 += v * v;
      q0 /= N;
      const lagFast = Math.round(100 / PERIODIC_TICK_MS);
      const lag0 = Math.round(300 / PERIODIC_TICK_MS), lag1 = Math.round(1400 / PERIODIC_TICK_MS);
      const r = [];
      for (let lag = lagFast - 1; lag <= lag1 + 1; lag++) {
        let q = 0;
        for (let i = 0; i + lag < N; i++) q += x[i] * x[i + lag];
        r[lag] = q / (N - lag) / q0;
      }
      const peaks = [];
      for (let lag = lag0; lag <= lag1; lag++) if (r[lag] > r[lag - 1] && r[lag] >= r[lag + 1]) peaks.push(lag);
      if (!peaks.length) { stopPeriodicSteps(); return; }
      const rMax = Math.max(...peaks.map(l => r[l]));
      if (rMax < PERIODIC_MIN_R) { stopPeriodicSteps(); return; }
      // 0.1~0.3초 간격 반복이 더 뚜렷하면 손으로 빠르게 흔드는 중
      for (let l = lagFast; l < lag0; l++) {
        if (r[l] > r[l - 1] && r[l] >= r[l + 1] && r[l] >= Math.max(PERIODIC_MIN_R, 0.6 * rMax)) { stopPeriodicSteps(); return; }
      }
      const lag = peaks.find(l => r[l] >= 0.7 * rMax);
      const periodMs = lag * PERIODIC_TICK_MS;
      const stepMs = periodMs >= PERIODIC_STRIDE_MS ? periodMs / 2 : periodMs;
      if (stepMs < PERIODIC_MIN_STEP_MS) { stopPeriodicSteps(); return; }
      ms.stepMs = stepMs;
      if (!ms.periodicOn) {
        if (ms.walking) { ms.pendingStepMs = 0; return; }   // 봉우리 계수기가 이미 세고 있다
        // 같은 걸음 간격이 두 번 연달아 나와야 켠다
        const same = ms.pendingStepMs && Math.abs(stepMs - ms.pendingStepMs) <= 0.2 * ms.pendingStepMs;
        ms.pendingStepMs = stepMs;
        if (!same) return;
        ms.periodicOn = true;
        ms.pendingStepMs = 0;
        // 리듬을 확인한 창(4초 + 확인에 쓴 0.5초) 동안의 걸음. 방금 꺼졌다 켜진 거면 꺼져 있던 동안만
        const backMs = Math.min(PERIODIC_WIN_MS + PERIODIC_EVAL_MS, ms.tickNext - ms.periodicOffAt);
        ms.periodicAcc = backMs / stepMs;
      } else ms.periodicAcc += PERIODIC_EVAL_MS / stepMs;
      const n = Math.floor(ms.periodicAcc);
      if (n > 0) { ms.periodicAcc -= n; addWalkSteps(n); }
    }

    function onStepCandidate(t, peak) {
      const ms = motionState;
      const interval = ms.lastCand ? t - ms.lastCand : Infinity;
      ms.lastCand = t;
      if (interval < STEP_MIN_MS) {              // 너무 빠름 = 흔드는 중 → 처음부터
        ms.streak = 0; ms.walking = false; ms.lastInterval = 0;
        return;
      }
      if (interval > STEP_MAX_MS) {              // 한동안 멈췄다 → 이 후보부터 새로 센다
        ms.streak = 1; ms.walking = false; ms.lastInterval = 0;
        ms.peakAvg = ms.peakAvg * 0.7 + peak * 0.3;
        return;
      }
      ms.peakAvg = ms.peakAvg * 0.7 + peak * 0.3;
      const rhythmic = !ms.lastInterval || Math.abs(interval - ms.lastInterval) <= STEP_RHYTHM_TOL * ms.lastInterval;
      ms.lastInterval = interval;
      if (ms.walking) { if (!ms.periodicOn) addWalkSteps(1); return; }   // 걷는 중이면 리듬이 조금 흐트러져도(방향 전환 등) 센다
      ms.streak = rhythmic ? ms.streak + 1 : 2;      // 리듬이 안 맞으면 앞 후보와 이번 후보부터 다시
      if (ms.streak >= STEP_CONFIRM) {
        ms.walking = true;
        if (!ms.periodicOn) addWalkSteps(ms.streak); // 확인하느라 모아 둔 걸음까지 한꺼번에 (리듬 계수기가 세는 중이면 그쪽에 맡김)
      }
    }

    /* 걸음 센서 기록 (?walkdebug=1에서만 '📈 10초 기록' 버튼): 걸으며 안내 중 10초 동안 가속도(중력 포함 x·y·z, 중력 뺀 값)를
       기록해 JSON 파일로 저장한다. 실제 걷는 방식(폰을 든 손을 앞뒤로 흔들기 등)에서 걸음 감지 기준을 맞출 때 쓴다.
       파일: { note, ua, startedAt, steps(기록 동안 센 걸음), samples: [[ms, gx, gy, gz, ax, ay, az, interval]] } */
    const SENSOR_REC_MS = 10000;
    let sensorRec = null;
    function startSensorRecording() {
      if (!walkNav.on) { showToast("먼저 '걸으며 안내 시작'을 눌러 주세요"); return; }
      if (sensorRec) return;
      sensorRec = { t0: null, steps0: walkNav.steps, samples: [], startedAt: new Date().toISOString() };
      showToast("10초 동안 평소처럼 걸어 주세요. 기록 중…");
      updateWalkPanel();
      setTimeout(finishSensorRecording, SENSOR_REC_MS);
    }
    function recordSensorSample(e, a, t) {
      if (sensorRec.t0 === null) sensorRec.t0 = t;
      const r2 = v => v == null ? null : Math.round(v * 1000) / 1000;
      const g = e.accelerationIncludingGravity || {}, l = e.acceleration || {};
      sensorRec.samples.push([Math.round(t - sensorRec.t0), r2(g.x), r2(g.y), r2(g.z), r2(l.x), r2(l.y), r2(l.z), e.interval || null]);
    }
    function finishSensorRecording() {
      const rec = sensorRec;
      sensorRec = null;
      updateWalkPanel();
      if (!rec) return;
      if (!rec.samples.length) { showToast("센서 값이 기록되지 않았어요"); return; }
      const data = { note: "sub note 걸음 센서 기록", ua: navigator.userAgent, startedAt: rec.startedAt,
                     steps: walkNav.steps - rec.steps0, samples: rec.samples };
      const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `subnote-steps-${rec.startedAt.replace(/[:.]/g, "-")}.json`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      showToast(`기록 저장 (${rec.samples.length}개, 센 걸음 ${data.steps})`);
    }

    // 버튼 탭 안에서 불러야 한다 (아이폰 권한 창)
    async function startMotionSensor() {
      if (motionState.listening) return;
      if (typeof DeviceMotionEvent === "undefined") { walkNav.sensor = "none"; return; }
      if (typeof DeviceMotionEvent.requestPermission === "function") {
        try {
          if (await DeviceMotionEvent.requestPermission() !== "granted") { walkNav.sensor = "denied"; return; }
        } catch (err) { walkNav.sensor = "denied"; return; }
      }
      resetStepDetector();
      window.addEventListener("devicemotion", onDeviceMotion);
      motionState.listening = true;
      if (!motionState.gotEvent) {
        walkNav.sensor = "waiting";
        clearTimeout(motionState.checkTimer);
        // 센서가 없는 기기(PC 등)는 이벤트가 아예 오지 않는다
        motionState.checkTimer = setTimeout(() => { if (!motionState.gotEvent) { walkNav.sensor = "none"; updateWalkPanel(); } }, 2500);
      }
    }
    function stopMotionSensor() {
      window.removeEventListener("devicemotion", onDeviceMotion);
      motionState.listening = false;
      clearTimeout(motionState.checkTimer);
    }

    async function requestWalkWakeLock() {
      try { if ("wakeLock" in navigator && !walkWakeLock) walkWakeLock = await navigator.wakeLock.request("screen"); } catch (err) { walkWakeLock = null; }
      if (walkWakeLock) walkWakeLock.addEventListener("release", () => { walkWakeLock = null; });
    }
    function releaseWalkWakeLock() {
      if (walkWakeLock) walkWakeLock.release().catch(() => {});
      walkWakeLock = null;
    }
    // 화면을 다시 켜면 Wake Lock이 풀려 있으므로 다시 건다 (onWalkPageVisible에서)

    // ---- 시작·멈춤 ----
    function toggleWalkNav() {
      if (walkNav.on) pauseWalkNav();
      else if (walkNav.arrived) { resetWalkNav(); startWalkNav(); }
      else startWalkNav();
    }

    function startWalkNav() {
      if (!indoorRoute) return;
      if (!walkNav.started) {
        Object.assign(walkNav, { started: true, steps: 0, movingSteps: 0, strideSuggest: null, segIndex: 0, segDist: 0, atConnector: false, arrived: false });
        const seg = walkSeg();
        // 길안내를 시작하면 통짜 모델에서 층별 모델로 돌아와 첫 구간 층을 보여 준다
        exitRouteOverview({ fit: !seg || seg.floor === activeFloor });
        if (seg && seg.floor !== activeFloor) goToRouteFloor(seg.floor);
      }
      walkNav.on = true;
      walkNav.hiddenAt = null;
      resetStepDetector();   // 멈춰 있던 동안의 흔들림 기록은 버리고 새로 센다
      startMotionSensor().then(updateWalkPanel);
      startCompass().then(() => { renderWalkProgress(); updateWalkPanel(); });   // 둘 다 await 전에 권한을 요청해야 탭 안으로 인정된다
      requestWalkWakeLock();
      renderWalkProgress();
      updateWalkPanel();
      requestAnimationFrame(keepWalkMarkerInView);   // 패널이 커진 뒤 위치를 잰다
      saveWalkSession();
    }

    // 일시정지 버튼(그리고 도착): 센서를 끄고 그대로 멈춘다. 앱을 다녀와도 멈춘 채로 둔다
    function pauseWalkNav() {
      walkNav.on = false;
      walkNav.missed = null;
      stopMotionSensor();
      stopCompass();
      releaseWalkWakeLock();
      updateWalkPanel();
      saveWalkSession();
    }

    // 경로가 바뀌거나 경로 찾기를 닫으면 처음 상태로
    function resetWalkNav() {
      pauseWalkNav();
      Object.assign(walkNav, { started: false, steps: 0, movingSteps: 0, strideSuggest: null, segIndex: 0, segDist: 0, atConnector: false, arrived: false, missed: null, hiddenAt: null, stepLog: [] });
      renderWalkProgress();
      clearWalkSession();
    }

    /* ---------- 앱을 잠깐 떠났다 와도 길안내 유지 ----------
       웹앱은 화면에 보이지 않을 때(다른 앱으로 전환·최근 앱 목록·화면 꺼짐) 동작 센서 값을 받을 수 없다 (브라우저가 막음, 웹에서 폰의 걸음 수 센서도 못 읽음).
       그래서 떠나 있는 동안 걸음은 셀 수 없고, 대신:
       ① 안내를 끄지 않는다. 돌아오면 걸음 세기를 그대로 이어 간다 (센서·화면 꺼짐 방지 다시 켜기, 걸음 감지 기록은 새로 시작).
       ② 안드로이드가 뒤에 둔 페이지를 지웠다가 다시 열어도(새로고침처럼) 이어지게, 경로·진행 상태를 sessionStorage(WALK_SESSION_KEY)에 저장해 두고
          시작할 때 restoreWalkSession으로 되살린다. sessionStorage는 최근 앱에서 지우거나(앱을 완전히 닫음) 탭을 닫으면 없어진다 → '완전히 닫으면 끝'.
          WALK_SESSION_MAX_MS(2시간)보다 오래된 기록은 버린다.
       ③ 돌아왔을 때 WALK_MISSED_MIN_MS(5초) 넘게 떠나 있었으면 '그동안 세지 못했어요' 안내 + 떠나기 직전 10초의 걸음 속도로 어림한
          '그동안 계속 걸었다면 약 N걸음 · 위치에 반영' 버튼(walkNav.missed → applyMissedSteps). 경로선을 탭해 맞춰도 된다.
       ④ 일시정지(pauseWalkNav)한 상태는 그대로 멈춰 둔다 (돌아와도 자동으로 다시 세지 않는다). */
    const WALK_SESSION_KEY = "subnote-walk-session";
    const WALK_SESSION_MAX_MS = 2 * 60 * 60 * 1000;
    const WALK_MISSED_MIN_MS = 5000;
    const WALK_PACE_WINDOW_MS = 10000;

    // 최근 걸음 속도: 걸음이 생길 때마다 기록, 10초 넘은 것은 버린다
    function noteStepsForPace(n) {
      const now = Date.now();
      if (!walkNav.stepLog) walkNav.stepLog = [];
      walkNav.stepLog.push([now, n]);
      while (walkNav.stepLog.length && now - walkNav.stepLog[0][0] > WALK_PACE_WINDOW_MS) walkNav.stepLog.shift();
    }
    // 떠나기 직전 걸음 속도(걸음/초). 마지막 걸음이 2초 넘게 전이거나 너무 적으면 null (걷고 있지 않았다)
    function recentPace(atMs) {
      const log = (walkNav.stepLog || []).filter(([t]) => atMs - t <= WALK_PACE_WINDOW_MS);
      if (!log.length || atMs - log[log.length - 1][0] > 2000) return null;
      const n = log.reduce((a, [, k]) => a + k, 0);
      const span = Math.max(3000, atMs - log[0][0]);
      const pace = n / (span / 1000);
      return pace >= 0.8 && pace <= 3 ? pace : null;
    }

    function saveWalkSession() {
      try {
        if (!walkNav.started || !indoorRoute || !routePick.start || !routePick.end) { sessionStorage.removeItem(WALK_SESSION_KEY); return; }
        const pick = pt => ({ floor: pt.floor, x: pt.x, y: pt.y, z: pt.z, label: pt.label, ref: pt.ref || null });
        sessionStorage.setItem(WALK_SESSION_KEY, JSON.stringify({
          v: 1, savedAt: Date.now(), hiddenAt: walkNav.hiddenAt || null, pace: walkNav.pace || null,
          start: pick(routePick.start), end: pick(routePick.end), via: routePick.via.map(pick),
          walk: { on: walkNav.on, steps: walkNav.steps, movingSteps: walkNav.movingSteps, segIndex: walkNav.segIndex, segDist: walkNav.segDist, atConnector: walkNav.atConnector, arrived: walkNav.arrived },
        }));
      } catch (err) {}
    }
    function clearWalkSession() {
      try { sessionStorage.removeItem(WALK_SESSION_KEY); } catch (err) {}
    }

    function onWalkPageHidden() {
      if (!walkNav.started || !walkNav.on) return;
      const now = Date.now();
      walkNav.hiddenAt = now;
      walkNav.pace = recentPace(now);
      saveWalkSession();
    }

    function onWalkPageVisible() {
      if (!walkNav.started || !walkNav.on || !walkNav.hiddenAt) return;
      const away = Date.now() - walkNav.hiddenAt;
      walkNav.hiddenAt = null;
      resetStepDetector();   // 떠나 있던 동안이 한꺼번에 들어가 걸음으로 잘못 세지 않게 새로 시작
      requestWalkWakeLock();
      offerMissedSteps(away, walkNav.pace);
      saveWalkSession();
    }

    // 떠나 있던 시간(ms)과 그 직전 걸음 속도로 '못 센 걸음' 안내를 만든다
    function offerMissedSteps(awayMs, pace) {
      walkNav.missed = null;
      if (awayMs < WALK_MISSED_MIN_MS || walkNav.arrived) { updateWalkPanel(); return; }
      let est = pace ? Math.round(awayMs / 1000 * pace) : 0;
      // 남은 거리보다 많이 걸었다고 하지는 않는다
      const remainSteps = Math.ceil(Math.max(0, walkTotalLength() - walkedDistance()) / walkStride);
      est = Math.min(est, remainSteps);
      walkNav.missed = { secs: Math.round(awayMs / 1000), est };
      updateWalkPanel();
    }

    function applyMissedSteps() {
      const m = walkNav.missed;
      walkNav.missed = null;
      if (!m || !m.est) { updateWalkPanel(); return; }
      if (!walkNav.on) startWalkNav();
      addWalkSteps(m.est);
      showToast(`${m.est}걸음을 반영했어요. 위치가 다르면 경로선을 탭해 맞추세요`);
    }

    function dismissMissedSteps() {
      walkNav.missed = null;
      updateWalkPanel();
    }

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") onWalkPageHidden();
      else onWalkPageVisible();
    });
    // 페이지가 지워지기 직전에도 저장 (안드로이드가 뒤에 둔 페이지를 정리할 때)
    window.addEventListener("pagehide", () => { if (walkNav.started) { if (walkNav.on && !walkNav.hiddenAt) onWalkPageHidden(); else saveWalkSession(); } });

    // 시작할 때: 저장된 길안내가 있으면 강남역 실내 지도·경로·진행 상태를 되살린다
    async function restoreWalkSession() {
      let saved = null;
      try { saved = JSON.parse(sessionStorage.getItem(WALK_SESSION_KEY) || "null"); } catch (err) {}
      if (!saved || saved.v !== 1 || !saved.start || !saved.end || !saved.walk) return;
      if (Date.now() - saved.savedAt > WALK_SESSION_MAX_MS) { clearWalkSession(); return; }
      const st = STATIONS_LIST.find(x => isIndoorMapStation(x));
      if (!st) return;
      const w = saved.walk;
      selectStation(st);
      enterIndoorView(saved.start.floor);
      for (let i = 0; i < 60 && !(isThreeInitialized && scene); i++) await new Promise(r => setTimeout(r, 100));
      openRouteMode();
      routePick.start = saved.start;
      routePick.end = saved.end;
      routePick.via = Array.isArray(saved.via) ? saved.via.slice(0, ROUTE_VIA_MAX) : [];
      routePick.picking = null;
      await recomputePickedRoute();   // (안에서 걸음 상태를 비우므로 아래에서 다시 넣는다)
      if (!indoorRoute) { showToast("이전 길안내를 이어 가지 못했어요. 경로를 다시 골라 주세요"); return; }
      const segIndex = Math.min(Math.max(0, w.segIndex | 0), indoorRoute.segments.length - 1);
      Object.assign(walkNav, {
        started: true, on: false, steps: w.steps | 0, movingSteps: w.movingSteps | 0, segIndex,
        segDist: Math.min(Math.max(0, +w.segDist || 0), polylineLength(indoorRoute.segments[segIndex].points)),
        atConnector: !!w.atConnector, arrived: !!w.arrived, strideSuggest: null, missed: null, hiddenAt: null, stepLog: [],
      });
      const seg = walkSeg();
      exitRouteOverview({ fit: !seg || seg.floor === activeFloor });   // 이어 가는 안내는 층별 모델로
      if (seg && seg.floor !== activeFloor) goToRouteFloor(seg.floor);
      renderWalkProgress();
      updateWalkPanel();
      if (!w.on || w.arrived) { saveWalkSession(); return; }   // 일시정지해 둔 안내는 멈춘 채로
      // 걷는 중이었으면 이어서 센다. 아이폰은 센서 권한을 버튼 탭으로만 받을 수 있어 '이어서 걷기'를 누르게 한다
      const needsTap = (typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function");
      if (needsTap) showToast("길안내를 이어서 하려면 '▶ 이어서 걷기'를 눌러 주세요");
      else startWalkNav();
      offerMissedSteps(Date.now() - (saved.hiddenAt || saved.savedAt), saved.pace);
      saveWalkSession();
    }

    // ---- 그리기: 지나온 부분(회색 띠) + 현재 위치 점. routeGroup 안에 userData.walk 표시를 달아 따로 지우고 다시 그린다 ----
    let walkMarkerTexture = null;
    function getWalkMarkerTexture() {
      if (walkMarkerTexture) return walkMarkerTexture;
      const S = 96, cv = document.createElement("canvas");
      cv.width = cv.height = S;
      const ctx = cv.getContext("2d");
      ctx.fillStyle = "rgba(37, 99, 235, 0.22)";
      ctx.beginPath(); ctx.arc(S / 2, S / 2, S / 2 - 2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath(); ctx.arc(S / 2, S / 2, S * 0.3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#2563eb";
      ctx.beginPath(); ctx.arc(S / 2, S / 2, S * 0.22, 0, Math.PI * 2); ctx.fill();
      walkMarkerTexture = new THREE.CanvasTexture(cv);
      walkMarkerTexture.minFilter = THREE.LinearFilter;
      walkMarkerTexture.encoding = THREE.sRGBEncoding;
      return walkMarkerTexture;
    }

    function renderWalkProgress() {
      routeGroup.children.filter(o => o.userData.walk).forEach(o => {
        routeGroup.remove(o);
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
      if (!indoorRoute || !walkNav.started || !scene) { updateRouteScale(); return; }
      const lift = p => ({ x: p.x, y: p.y + 0.13, z: p.z });
      indoorRoute.segments.forEach((seg, k) => {
        if (k > walkNav.segIndex) return;
        const pts = seg.points.map(lift);
        let walked = pts;
        if (k === walkNav.segIndex) {
          const at = pointAlongPolyline(pts, walkNav.segDist);
          walked = [...pts.slice(0, at.k + 1), at.p];
          const dot = new THREE.Sprite(new THREE.SpriteMaterial({ map: getWalkMarkerTexture(), depthTest: false, transparent: true }));
          dot.position.set(at.p.x, at.p.y + 0.02, at.p.z);
          dot.renderOrder = 28;
          Object.assign(dot.userData, { walk: true, floor: seg.floor, routeMarker: { px: WALK_MARKER_PX, aspect: 1 } });
          routeGroup.add(dot);
          // 나침반 방향 부채꼴 (2단계). 점 아래에 깔리고, 회전·색은 updateWalkHeadingArrow
          if (compass.status === "ok") {
            const fan = new THREE.Sprite(new THREE.SpriteMaterial({ map: getWalkHeadingTexture(), depthTest: false, transparent: true }));
            fan.position.copy(dot.position);
            fan.renderOrder = 27;
            Object.assign(fan.userData, { walk: true, walkHeading: true, floor: seg.floor, routeMarker: { px: WALK_HEADING_PX, aspect: 1 } });
            routeGroup.add(fan);
          }
        }
        if (walked.length >= 2 && polylineLength(walked) > 0.05) {
          const mat = createRouteMaterial(0.95, false);
          mat.uniforms.uColor.value.set(0x94a3b8);   // 지나온 부분은 회색
          const mesh = new THREE.Mesh(buildRouteRibbonGeometry(walked), mat);
          mesh.renderOrder = 22;
          mesh.frustumCulled = false;
          Object.assign(mesh.userData, { walk: true, floor: seg.floor });
          routeGroup.add(mesh);
        }
      });
      syncRouteVisibility();
      updateRouteScale();
      updateWalkHeading();
    }

    // 현재 위치 점이 '패널 위로 보이는 지도 영역'(가장자리 WALK_FOLLOW_MARGIN_PX 안쪽)을 벗어나면, 배율은 그대로 두고 그 영역 가운데로 부드럽게 옮긴다.
    // 사용자가 지도를 직접 움직이는 중이거나 카메라 전환 중이면 건드리지 않는다.
    const WALK_FOLLOW_MARGIN_PX = 48;
    function keepWalkMarkerInView() {
      const seg = walkSeg();
      if (!seg || seg.floor !== activeFloor || !camera || !controls || !renderer || isCameraTransitioning) return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.height) return;
      const at = pointAlongPolyline(seg.points, walkNav.segDist).p;
      camera.updateMatrixWorld();
      const v = new THREE.Vector3(at.x, at.y, at.z).project(camera);
      const sx = rect.left + (v.x + 1) / 2 * rect.width, sy = rect.top + (1 - v.y) / 2 * rect.height;
      const header = document.getElementById("app-header");
      const top = Math.max(rect.top, header ? header.getBoundingClientRect().bottom : rect.top);
      const bottom = routePanel.hidden ? rect.bottom : Math.min(rect.bottom, routePanel.getBoundingClientRect().top);
      const floorCol = document.getElementById("floor-list");
      const right = Math.min(rect.right, floorCol && floorCol.offsetParent ? floorCol.getBoundingClientRect().left : rect.right);
      const m = WALK_FOLLOW_MARGIN_PX;
      if (sx >= rect.left + m && sx <= right - m && sy >= top + m && sy <= bottom - m) return;
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -at.y);
      const ray = new THREE.Raycaster();
      const groundAt = (x, y) => {
        ray.setFromCamera(new THREE.Vector2((x - rect.left) / rect.width * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1), camera);
        return ray.ray.intersectPlane(plane, new THREE.Vector3());
      };
      const a = groundAt(sx, sy), b = groundAt((rect.left + right) / 2, (top + bottom) / 2);
      if (!a || !b) return;
      const off = a.sub(b);
      const start = { target: controls.target.clone(), pos: camera.position.clone(), zoom: camera.zoom };
      const end = { target: controls.target.clone().add(off), pos: camera.position.clone().add(off), zoom: camera.zoom };
      cancelFocusZoom();
      glideCameraTo(start, end);
    }

    /* ---------- 걸으며 안내 2단계: 나침반 방향 ----------
       - 휴대폰이 향한 방향을 현재 위치 점에 부채꼴 화살표로 그리고, 경로 방향과 크게 다르면(WALK_WRONG_DEG 넘게, WALK_WRONG_MS 이상) '반대 방향' 안내.
         방향은 위치 계산에는 쓰지 않는다 (역 안에서 나침반이 틀어지므로 안내용으로만).
       - 방향 읽기: 안드로이드 Chrome = 'deviceorientationabsolute'(alpha·beta·gamma, 북쪽 기준) → headingFromEuler,
         아이폰 = 'deviceorientation'의 webkitCompassHeading (권한은 시작 버튼 탭 안에서 DeviceOrientationEvent.requestPermission).
         headingFromEuler는 폰 윗변 방향과 뒷면 방향의 수평 성분을 더해 '사용자가 보는 쪽'을 구한다 → 폰을 눕혀 들든 세워 들든 같은 값.
       - 모델 방향 보정: 모델 기준 방위 = 나침반 방위 + compass.offset. 기본값 COMPASS_DEFAULT_OFFSET = MODEL_TRUE_NORTH_OFFSET + MAGNETIC_DECLINATION.
         · MODEL_TRUE_NORTH_OFFSET (22°): 2D 탑뷰에서 신분당선 통로는 정확히 세로(Z), 2호선 대합실은 가로(X)인데, 네이버 지도(위 = 진북)에서
           신분당선은 남북에서 20.6°, 2호선은 동서에서 23.1° 시계 반대 방향으로 기울어 있다(2026-12-01 사용자 제공 화면을 픽셀로 잼) → 평균 약 22°.
           즉 모델의 -Z(지도 위쪽)는 실제로는 진북에서 서쪽으로 22° 돌아간 방향(북북서).
         · MAGNETIC_DECLINATION (−9°): 휴대폰 나침반은 자북 기준이고, 서울의 자북은 진북보다 약 9° 서쪽 → 진북 방위 = 나침반 − 9°.
         · 새 실내 지도 모델로 바꾸면 MODEL_TRUE_NORTH_OFFSET을 다시 잰다 (같은 방법: 모델의 직선 통로 방향 vs 지도 앱의 노선 방향).
         · '🧭 방향 보정' 버튼으로 이 기기에서만 미세 조정할 수 있다 (경로 방향을 보고 서서 누르면 그 차이로 정하고 localStorage에 저장).
       - 모델 방위 각도: 위에서 볼 때 -Z(북)에서 +X(동) 쪽으로 시계 방향 (modelBearing). */
    const MODEL_TRUE_NORTH_OFFSET = 22;  // 모델 방위 = 진북 방위 + 이 값 (네이버 지도와 비교해 잰 값, 위 설명)
    const MAGNETIC_DECLINATION = -9;     // 서울 자기 편각 (자북이 진북보다 서쪽이면 음수)
    const COMPASS_DEFAULT_OFFSET = MODEL_TRUE_NORTH_OFFSET + MAGNETIC_DECLINATION;   // = 13°: 나침반(자북) → 모델 방위
    const COMPASS_SMOOTH_TAU = 0.25;     // 방향 흔들림을 부드럽게 하는 시간(초)
    const WALK_WRONG_DEG = 120;          // 경로 방향과 이 각도보다 크게 다르면
    const WALK_WRONG_MS = 2000;          //   이 시간 이상 계속될 때 '반대 방향' 안내
    const WALK_HEADING_PX = 92;          // 방향 부채꼴 크기 (화면 픽셀)
    const COMPASS_OFFSET_KEY = "subnote-compass-offset-v2";   // v1은 기본값 0° 시절 값이라 버림
    const compass = {
      status: "off",            // off | waiting | ok | none | denied
      listening: false, heading: null, raw: null, sx: 0, sy: 0, lastT: 0, checkTimer: null,
      offset: COMPASS_DEFAULT_OFFSET, offsetSaved: false,
      diff: null, routeBearing: null, wrongSince: 0, wrong: false, rafQueued: false,
    };
    try {
      const saved = localStorage.getItem(COMPASS_OFFSET_KEY);
      if (saved !== null && isFinite(+saved)) { compass.offset = +saved; compass.offsetSaved = true; }
    } catch (err) {}

    const norm360 = d => ((d % 360) + 360) % 360;
    const angleDiff = (a, b) => { const d = norm360(a - b); return d > 180 ? d - 360 : d; };   // a - b, -180~180
    const modelBearing = (dx, dz) => norm360(Math.atan2(dx, -dz) * 180 / Math.PI);

    // alpha·beta·gamma(도, 북쪽 기준 alpha) → 사용자가 보는 방위(도, 북 0 · 동 90, 시계 방향)
    function headingFromEuler(alpha, beta, gamma) {
      const r = Math.PI / 180;
      const cA = Math.cos(alpha * r), sA = Math.sin(alpha * r);
      const cB = Math.cos(beta * r), sB = Math.sin(beta * r);
      const cG = Math.cos(gamma * r), sG = Math.sin(gamma * r);
      // 회전 행렬 R = Rz(alpha)·Rx(beta)·Ry(gamma)의 2열(폰 윗변 t)과 −3열(폰 뒷면 b)의 동·북 성분.
      // 폰을 눕히거나 비스듬히 들면 윗변의 수평 방향이 곧 보는 쪽(좌우로 기울여도 그대로). 거의 세워 들면 윗변이 위를 향해
      // 수평 성분이 사라지므로 그때만 뒷면 방향을 섞는다 (윗변 수평 길이가 0.4보다 작을수록 많이).
      const tE = -sA * cB, tN = cA * cB;
      const bE = -(cA * sG + sA * sB * cG), bN = -(sA * sG - cA * sB * cG);
      const w = Math.min(1, Math.max(0, 1 - Math.hypot(tE, tN) / 0.4));
      const east = tE + w * bE, north = tN + w * bN;
      if (Math.hypot(east, north) < 1e-3) return null;
      return norm360(Math.atan2(east, north) * 180 / Math.PI);
    }

    function onDeviceOrientation(e) {
      let h = null;
      if (typeof e.webkitCompassHeading === "number" && !isNaN(e.webkitCompassHeading)) h = e.webkitCompassHeading;
      else if (e.alpha != null && (e.absolute || e.type === "deviceorientationabsolute")) {
        h = headingFromEuler(e.alpha, e.beta || 0, e.gamma || 0);
        const ang = (screen.orientation && screen.orientation.angle) || 0;
        if (h !== null) h = norm360(h + ang);
      }
      if (h === null) return;
      feedCompassHeading(h, e.timeStamp || performance.now());
    }

    // 방위 하나(도)와 시각(ms) → 부드럽게 한 방위 (각도라 sin·cos로 평균). 시험 때는 이 함수에 직접 넣는다
    function feedCompassHeading(h, t) {
      const r = h * Math.PI / 180;
      if (compass.heading === null) { compass.sx = Math.sin(r); compass.sy = Math.cos(r); }
      else {
        const k = 1 - Math.exp(-Math.min(0.5, Math.max(0.002, (t - compass.lastT) / 1000)) / COMPASS_SMOOTH_TAU);
        compass.sx += k * (Math.sin(r) - compass.sx);
        compass.sy += k * (Math.cos(r) - compass.sy);
      }
      compass.lastT = t;
      compass.raw = h;
      compass.heading = norm360(Math.atan2(compass.sx, compass.sy) * 180 / Math.PI);
      if (compass.status !== "ok") { compass.status = "ok"; renderWalkProgress(); updateWalkPanel(); }
      if (!compass.rafQueued) {
        compass.rafQueued = true;
        requestAnimationFrame(() => { compass.rafQueued = false; updateWalkHeading(); });
      }
    }

    // 버튼 탭 안에서 부른다 (아이폰 권한 창). requestPermission은 await 전에 바로 불려야 탭으로 인정된다
    async function startCompass() {
      if (compass.listening) return;
      if (typeof DeviceOrientationEvent === "undefined") { compass.status = "none"; return; }
      if (typeof DeviceOrientationEvent.requestPermission === "function") {
        try {
          if (await DeviceOrientationEvent.requestPermission() !== "granted") { compass.status = "denied"; return; }
        } catch (err) { compass.status = "denied"; return; }
      }
      const type = "ondeviceorientationabsolute" in window ? "deviceorientationabsolute" : "deviceorientation";
      window.addEventListener(type, onDeviceOrientation);
      compass.listening = type;
      if (compass.status !== "ok") {
        compass.status = "waiting";
        clearTimeout(compass.checkTimer);
        compass.checkTimer = setTimeout(() => { if (compass.status === "waiting") { compass.status = "none"; updateWalkPanel(); } }, 3000);
      }
    }
    function stopCompass() {
      if (compass.listening) window.removeEventListener(compass.listening, onDeviceOrientation);
      compass.listening = false;
      clearTimeout(compass.checkTimer);
      compass.wrong = false;
      compass.wrongSince = 0;
    }

    // 현재 위치에서 경로가 향하는 방위 (모델 기준). 앞으로 2m 지점까지의 방향, 구간 끝이면 직전 방향
    function walkRouteBearing() {
      const seg = walkSeg();
      if (!seg || seg.points.length < 2) return null;
      const L = polylineLength(seg.points);
      let d0 = walkNav.segDist, d1 = Math.min(L, d0 + 2);
      if (d1 - d0 < 0.3) { d0 = Math.max(0, L - 2); d1 = L; }
      const a = pointAlongPolyline(seg.points, d0).p, b = pointAlongPolyline(seg.points, d1).p;
      if (Math.hypot(b.x - a.x, b.z - a.z) < 0.05) return null;
      return modelBearing(b.x - a.x, b.z - a.z);
    }
    const walkModelHeading = () => compass.heading === null ? null : norm360(compass.heading + compass.offset);

    // 방향이 바뀌거나 위치가 바뀔 때: 경로 방향과의 차이 → 부채꼴 색·회전, '반대 방향' 판단
    function updateWalkHeading() {
      const mh = walkModelHeading(), rb = walkRouteBearing();
      compass.routeBearing = rb;
      compass.diff = mh !== null && rb !== null ? angleDiff(mh, rb) : null;
      const now = performance.now();
      const checking = walkNav.on && !walkNav.atConnector && !walkNav.arrived && compass.diff !== null;
      const off = checking && Math.abs(compass.diff) > WALK_WRONG_DEG;
      if (!off) compass.wrongSince = 0;
      else if (!compass.wrongSince) compass.wrongSince = now;
      const wrong = off && now - compass.wrongSince >= WALK_WRONG_MS;
      const changed = wrong !== compass.wrong;
      compass.wrong = wrong;
      updateWalkHeadingArrow();
      if (changed || walkDebug) updateWalkPanel();
      if (off && !wrong) setTimeout(updateWalkHeading, WALK_WRONG_MS + 50);   // 방향이 그대로여도 시간이 지나면 다시 판단
    }

    // 부채꼴: 위쪽을 가리키는 흰 그림 → 화면에서 '모델 방위' 쪽으로 돌리고 경로와의 차이로 색을 입힌다 (SpriteMaterial.color가 곱해짐)
    let walkHeadingTexture = null;
    function getWalkHeadingTexture() {
      if (walkHeadingTexture) return walkHeadingTexture;
      const S = 128, cv = document.createElement("canvas");
      cv.width = cv.height = S;
      const ctx = cv.getContext("2d");
      const c = S / 2, R = S / 2 - 2, half = 32 * Math.PI / 180;
      const grad = ctx.createRadialGradient(c, c, 4, c, c, R);
      grad.addColorStop(0, "rgba(255,255,255,0.85)");
      grad.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.moveTo(c, c); ctx.arc(c, c, R, -Math.PI / 2 - half, -Math.PI / 2 + half); ctx.closePath(); ctx.fill();
      // 끝의 작은 화살촉
      ctx.fillStyle = "rgba(255,255,255,0.95)";
      ctx.beginPath(); ctx.moveTo(c, 10); ctx.lineTo(c - 9, 26); ctx.lineTo(c + 9, 26); ctx.closePath(); ctx.fill();
      walkHeadingTexture = new THREE.CanvasTexture(cv);
      walkHeadingTexture.minFilter = THREE.LinearFilter;
      walkHeadingTexture.encoding = THREE.sRGBEncoding;
      return walkHeadingTexture;
    }

    function updateWalkHeadingArrow() {
      const arrow = routeGroup.children.find(o => o.userData.walkHeading);
      if (!arrow || !camera || !renderer) return;
      const mh = walkModelHeading();
      arrow.material.opacity = mh === null ? 0 : 1;
      if (mh === null) return;
      const r = mh * Math.PI / 180;
      const p = arrow.position, q = p.clone().add(new THREE.Vector3(Math.sin(r), 0, -Math.cos(r)));
      camera.updateMatrixWorld();
      const a = p.clone().project(camera), b = q.project(camera);
      const w = renderer.domElement.clientWidth || 412, h = renderer.domElement.clientHeight || 800;
      const screenCW = Math.atan2((b.x - a.x) * w, (b.y - a.y) * h);   // 화면 위쪽에서 시계 방향
      arrow.material.rotation = -screenCW;
      const d = compass.diff === null ? 0 : Math.abs(compass.diff);
      arrow.material.color.set(d <= 45 ? 0x16a34a : d <= WALK_WRONG_DEG ? 0xf59e0b : 0xdc2626);
    }

    // 사용자가 경로 방향을 보고 서 있을 때 누른다 → 지금 나침반 방위가 경로 방위가 되게 offset을 정한다
    function calibrateCompass() {
      const rb = walkRouteBearing();
      if (compass.heading === null || rb === null) { showToast("방향 센서 값을 기다리는 중이에요"); return; }
      compass.offset = angleDiff(rb, compass.heading);
      compass.offsetSaved = true;
      try { localStorage.setItem(COMPASS_OFFSET_KEY, String(compass.offset)); } catch (err) {}
      showToast("지금 보는 방향을 경로 방향으로 맞췄어요");
      updateWalkHeading();
      updateWalkPanel();
    }

    // 시험용 (콘솔): 방향을 직접 넣는다. setTestHeading(90) = 동쪽
    function setTestHeading(deg) {
      if (compass.status !== "ok") compass.status = "ok";
      compass.heading = null;
      feedCompassHeading(deg, performance.now());
      renderWalkProgress();
      updateWalkPanel();
    }

    // ---- 패널 ----
    function updateWalkPanel() {
      const box = document.getElementById("route-walk");
      if (!box) return;
      box.hidden = !indoorRoute || routeBusy;
      if (box.hidden) return;
      const btn = document.getElementById("btn-walk-toggle");
      const status = document.getElementById("route-walk-status");
      const note = document.getElementById("route-walk-note");
      document.getElementById("btn-walk-test").hidden = !walkTestMode || walkNav.arrived;
      const dirEl = document.getElementById("route-walk-dir");
      dirEl.hidden = !(walkNav.started && compass.wrong);
      if (!dirEl.hidden) dirEl.textContent = "↩ 경로와 반대 방향으로 가고 있는 것 같아요. 부채꼴이 초록색이 되는 쪽으로 돌아 보세요.";
      document.getElementById("btn-compass-calibrate").hidden = !(walkNav.started && !walkNav.arrived && compass.status === "ok");
      const missedBox = document.getElementById("route-walk-missed");
      const mi = walkNav.started && walkNav.missed;
      missedBox.hidden = !mi;
      if (mi) {
        document.getElementById("route-walk-missed-text").textContent =
          `앱을 떠나 있던 ${mi.secs}초 동안은 걸음을 세지 못했어요 (웹앱은 화면에 없을 때 센서를 쓸 수 없어요). 위치가 다르면 경로선을 탭해 맞추세요.`;
        const b = document.getElementById("btn-walk-missed");
        b.hidden = !mi.est;
        b.textContent = `📍 그동안 계속 걸었다면 약 ${mi.est}걸음 · 위치에 반영`;
      }
      const recBtn = document.getElementById("btn-sensor-record");
      recBtn.hidden = !(walkDebug && walkNav.on);
      recBtn.disabled = !!sensorRec;
      recBtn.textContent = sensorRec ? "📈 기록 중…" : "📈 10초 기록";
      const sug = document.getElementById("btn-stride-suggest");
      sug.hidden = !walkNav.strideSuggest;
      if (!sug.hidden) sug.textContent = `📏 방금 맞춘 위치로 재 보니 보폭이 약 ${walkNav.strideSuggest.toFixed(2)}m예요 (지금 ${walkStride.toFixed(2)}m) · 이 값으로 맞추기`;
      btn.textContent = walkNav.on ? "⏸ 안내 멈춤" : walkNav.arrived ? "↺ 처음부터 다시" : walkNav.started ? "▶ 이어서 걷기" : "🚶 걸으며 안내 시작";
      btn.classList.toggle("on", walkNav.on);

      if (!walkNav.started) {
        status.textContent = "";
        note.textContent = "휴대폰을 들고 걸으면 걸음 수로 지도 위 현재 위치를 옮겨 드려요.";
      } else {
        const walked = walkedDistance(), remain = Math.max(0, walkTotalLength() - walked);
        const seg = walkSeg();
        if (walkNav.arrived) status.textContent = `도착 · 걸음 ${walkNav.steps} · ${Math.round(walked)}m 이동`;
        else if (walkNav.atConnector && seg && seg.exit) status.textContent = `${seg.exit.connector.type} 도착 · ${seg.exit.toFloor}로 이동한 뒤 아래 버튼을 눌러 주세요`;
        else status.textContent = `걸음 ${walkNav.steps} · ${Math.round(walked)}m 이동 · 약 ${Math.round(remain)}m 남음`;
        if (walkNav.sensor === "none" && walkNav.on) note.textContent = "이 기기에서는 걸음 센서를 쓸 수 없어요. 경로선을 탭해 현재 위치를 옮길 수 있어요.";
        else if (walkNav.sensor === "denied") note.textContent = "동작 센서 권한이 없어 걸음을 셀 수 없어요. 경로선을 탭해 현재 위치를 옮길 수 있어요.";
        else if (walkNav.on && walkDebug) note.textContent = (motionState.debugText || "센서 값을 기다리는 중…")
          + (compass.heading !== null ? ` · 나침반 ${Math.round(compass.heading)}° 보정 ${Math.round(compass.offset)}° 경로 ${compass.routeBearing === null ? "-" : Math.round(compass.routeBearing)}° 차이 ${compass.diff === null ? "-" : Math.round(compass.diff)}°` : ` · 나침반 ${compass.status}`);
        else if (walkNav.on) note.textContent = "실제보다 앞서거나 뒤처지면 경로선을 탭해 위치를 맞추세요." + (compass.status === "none" || compass.status === "denied" ? " (방향 센서는 쓸 수 없어요)" : "");
        else note.textContent = walkNav.arrived ? "" : "안내를 멈췄어요.";
      }
      status.hidden = !status.textContent;
      note.hidden = !note.textContent;
      updateRoutePanelMini();   // 접힌 패널의 한 줄도 걸음·남은 거리로
    }


// ----- 예전 8275행 -----
    facilitySheet.addEventListener("close", () => { facilitySheetPoint = null; setSelectedFacility(null); });

// ----- 예전 8770행 -----
        // 걸으며 안내 중이면 위치 맞추기. 둘 다 아니면 평소처럼 핀 창·등록 창(창 위쪽 '출발'·'도착' 버튼으로 지점 지정)

// ----- 예전 8795행 -----
          if (walkNav.started && indoorRoute && loadedStationModel) {
            // 걸으며 안내 중: 경로선 가까이를 탭하면 현재 위치를 그 자리로 맞춘다
            const mh = raycaster.intersectObject(loadedStationModel, true);
            if (mh.length) correctWalkPosition(mh[0].point);
            return;
          }

// ----- 예전 10430행 -----
      initStations().then(() => restoreWalkSession()).catch(err => console.warn("[걸으며 안내] 이어 가기 실패:", err));
