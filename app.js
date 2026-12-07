// 연간 업무 다이어리 — 구글 캘린더 전용 버전 (서버·Firebase 없음)
// 승인: 관리자의 "회원명부" 캘린더를 공유받은 사람만 사용
// 일일 기록: 사용자 본인의 "업무다이어리 기록" 캘린더에 날짜별 종일 일정으로 저장
// 일정 공유: 구글 캘린더 참석자 초대
import { CLIENT_ID, ADMIN_EMAIL, APPROVAL_CAL_ID, REDIRECT_URI, APP_NAME } from "./config.js";

// ---------- 공통 ----------
const pad = n => String(n).padStart(2, "0");
const K = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const P = s => { const [a, b, c] = s.split("-").map(Number); return new Date(a, b - 1, c); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const enc = encodeURIComponent;
const DOW = ["일", "월", "화", "수", "목", "금", "토"];
const uid = () => Math.random().toString(36).slice(2, 10);
const TODAY = new Date(); TODAY.setHours(0, 0, 0, 0);
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Seoul";
const ADMIN = ADMIN_EMAIL.toLowerCase();
const DIARY_CAL = "업무다이어리 기록", APPROVAL_CAL_NAME = "업무다이어리 회원명부";
const SC = "https://www.googleapis.com/auth/";
const BASE_SCOPES = [SC + "calendar.events", SC + "calendar.calendarlist.readonly", SC + "calendar.app.created"];
const ACL_SCOPE = SC + "calendar.acls";   // 관리자만: 회원명부 공유 권한
const REDIRECT = REDIRECT_URI || location.origin + location.pathname.replace(/index\.html$/, "");
const ls = (k, d) => { try { const v = localStorage.getItem("diary." + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
const lss = (k, v) => { try { v === null ? localStorage.removeItem("diary." + k) : localStorage.setItem("diary." + k, JSON.stringify(v)); } catch (e) { } };
const safeColor = c => /^#[0-9a-f]{6}$/i.test(c || "") ? c : "";
const mkey = k => { const d = P(k); return `${d.getFullYear()}-${d.getMonth()}`; };
const fmt = k => { const d = P(k); return `${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`; };
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

const app = document.getElementById("app"), phone = document.getElementById("phone");
let tt; const toast = m => { const t = document.getElementById("toast"); t.textContent = m; t.classList.add("on"); clearTimeout(tt); tt = setTimeout(() => t.classList.remove("on"), 2400); };

const S = {
  view: "loading", tab: "month", ym: [TODAY.getFullYear(), TODAY.getMonth()], sel: K(TODAY),
  email: null, isAdmin: false, approvalId: "", members: [], allCals: [], cals: [], diaryCal: null,
  days: {}, dirty: {}, events: {}, calSel: ls("calSel", {}), showShared: ls("showShared", true),
  loadedYears: {}, sheet: null, editId: null, err: "", newApproval: ""
};

// ---------- 구글 로그인 (리디렉션 방식: 아이폰 홈 화면 앱에서도 안정적으로 동작) ----------
let token = null, tokenExp = 0, tokenScope = "";
const haveTok = () => !!token && tokenExp > Date.now() + 60000;
function goAuth(prompt) {
  const st = uid() + uid(); lss("oauthState", st);
  const scopes = [...BASE_SCOPES, ...(ls("isAdmin", false) ? [ACL_SCOPE] : [])].join(" ");
  const p = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: REDIRECT, response_type: "token", scope: scopes, include_granted_scopes: "true", state: st });
  if (prompt) p.set("prompt", prompt);
  const hint = ls("email", null); if (hint && prompt !== "select_account") p.set("login_hint", hint);
  location.href = "https://accounts.google.com/o/oauth2/v2/auth?" + p.toString();
}
async function gcal(path, opts = {}) {
  if (!haveTok()) { const e = new Error("NOTOKEN"); e.status = 401; throw e; }
  const r = await fetch("https://www.googleapis.com/calendar/v3" + path, { ...opts, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" } });
  if (r.status === 401) { token = null; lss("tok", null); const e = new Error("NOTOKEN"); e.status = 401; throw e; }
  if (!r.ok) { const e = new Error("구글 캘린더 오류 " + r.status); e.status = r.status; throw e; }
  return r.status === 204 ? null : r.json();
}
async function gcalAll(path) {
  const out = []; let pt = "";
  do { const r = await gcal(path + (pt ? "&pageToken=" + enc(pt) : "")); out.push(...(r.items || [])); pt = r.nextPageToken || ""; } while (pt);
  return out;
}

// ---------- 시작 ----------
async function boot() {
  if (CLIENT_ID.startsWith("YOUR")) { S.view = "setup"; return render(); }
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.has("access_token") || h.has("error")) {
    history.replaceState(null, "", location.pathname + location.search);
    if (h.get("state") !== ls("oauthState", "x")) { S.authErr = "state"; }
    else if (h.has("access_token")) {
      token = h.get("access_token"); tokenExp = Date.now() + (Number(h.get("expires_in")) || 3600) * 1000; tokenScope = h.get("scope") || "";
      lss("tok", { v: token, e: tokenExp, s: tokenScope });
    } else S.authErr = h.get("error");
    lss("oauthState", null);
  } else {
    const t = ls("tok", null); if (t && t.e > Date.now() + 60000) { token = t.v; tokenExp = t.e; tokenScope = t.s || ""; }
  }
  if (!haveTok()) {
    // 전에 로그인한 적이 있으면 화면 없이 조용히 다시 확인 (prompt=none)
    if (ls("email", null) && !S.authErr && navigator.onLine) return goAuth("none");
    S.view = "login"; return render();
  }
  try { await start(); } catch (e) { console.error(e); if (e.message === "NOTOKEN") { S.view = "login"; } else { S.view = "error"; S.err = e.message; } render(); }
}
async function start() {
  const me = await gcal("/users/me/calendarList/primary");
  S.email = String(me.id).toLowerCase(); lss("email", S.email);
  S.isAdmin = S.email === ADMIN;
  if (S.isAdmin !== ls("isAdmin", false)) lss("isAdmin", S.isAdmin);
  if (S.isAdmin && !tokenScope.includes("calendar.acls") && !ls("aclAsked", false)) { lss("aclAsked", true); return goAuth("consent"); }   // 관리자 권한 1회 추가 요청
  if (tokenScope.includes("calendar.acls")) lss("aclAsked", false);
  const cache = ls("cache." + S.email, null); if (cache) { S.days = cache.days || {}; S.dirty = cache.dirty || {}; }
  await loadCalendars();
  S.approvalId = APPROVAL_CAL_ID || (S.isAdmin ? findApprovalCal() : "");
  if (!S.approvalId) { S.view = S.isAdmin ? "adminSetup" : "notready"; return render(); }
  if (S.isAdmin) { await loadMembers().catch(() => { }); }
  else if (!(await checkApproval())) { S.view = "pending"; return render(); }
  await ensureDiaryCal();
  S.view = "app"; render();
  flushAll(); await loadMonth();
}
const findApprovalCal = () => (S.allCals.find(c => c.name === APPROVAL_CAL_NAME && c.owner) || {}).id || "";

// ---------- 캘린더 목록 · 승인 ----------
async function loadCalendars() {
  const items = await gcalAll("/users/me/calendarList?maxResults=250");
  S.allCals = items.map(c => ({ id: c.id, name: c.summaryOverride || c.summary, color: safeColor(c.backgroundColor), primary: !!c.primary, owner: c.accessRole === "owner", write: c.accessRole === "owner" || c.accessRole === "writer" }));
  refreshDisplayCals();
}
function refreshDisplayCals() {
  S.cals = S.allCals.filter(c => c.id !== S.diaryCal && c.id !== S.approvalId && c.name !== DIARY_CAL && c.name !== APPROVAL_CAL_NAME)
    .sort((a, b) => (b.primary - a.primary) || a.name.localeCompare(b.name));
}
async function loadMembers() {
  const items = await gcalAll(`/calendars/${enc(S.approvalId)}/events?maxResults=2500&singleEvents=true`);
  S.members = items.map(e => ({ id: e.id, email: String(e.extendedProperties?.shared?.member || e.description || "").trim().toLowerCase(), name: e.extendedProperties?.shared?.name || String(e.summary || "").replace(/^회원:\s*/, "") }))
    .filter(m => /@/.test(m.email));
}
async function checkApproval() {
  try { await loadMembers(); return S.members.some(m => m.email === S.email); }
  catch (e) { if (e.status === 403 || e.status === 404) return false; throw e; }
}
async function createApprovalCal() {
  const c = await gcal("/calendars", { method: "POST", body: JSON.stringify({ summary: APPROVAL_CAL_NAME, description: "연간 업무 다이어리 회원 명부입니다. 삭제하지 마세요.", timeZone: TZ }) });
  S.newApproval = c.id; S.approvalId = c.id; await loadCalendars(); render();
}
async function ensureDiaryCal() {
  let id = ls("diaryCal." + S.email, null);
  if (!(id && S.allCals.some(c => c.id === id))) {
    const f = S.allCals.find(c => c.name === DIARY_CAL && c.owner);
    if (f) id = f.id;
    else { const c = await gcal("/calendars", { method: "POST", body: JSON.stringify({ summary: DIARY_CAL, description: "연간 업무 다이어리 일일 기록입니다. 삭제하지 마세요.", timeZone: TZ }) }); id = c.id; await loadCalendars(); }
    lss("diaryCal." + S.email, id);
  }
  S.diaryCal = id; refreshDisplayCals();
}
const shareTargets = () => [{ email: ADMIN, name: "관리자" }, ...S.members].filter((m, i, a) => m.email !== S.email && a.findIndex(x => x.email === m.email) === i);
const nameOf = em => (shareTargets().find(m => m.email === em) || {}).name || em;

// ---------- 일일 기록: 구글 캘린더 일정 설명란에 사람이 읽을 수 있는 형식으로 저장 ----------
const ST = { prog: "진행중", done: "완료", cancel: "취소" }, RST = { "진행중": "prog", "완료": "done", "취소": "cancel" };
function serialize(d) { return ["■ 일간목표", ...d.goals.map(g => `[${ST[g.s]}] ${g.t.replace(/\n/g, " ")}`), "", "■ 업무 내용", d.body || "", "", "■ 특이사항", d.note || ""].join("\n"); }
function htmlToText(t) {
  if (!/<[a-z][\s\S]*>/i.test(t)) return t;   // 구글 캘린더 웹에서 고치면 HTML로 바뀌는 경우 대비
  const doc = new DOMParser().parseFromString(t.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li)>/gi, "\n"), "text/html");
  return doc.body.textContent || "";
}
function parseDiary(raw) {
  const out = { goals: [], body: "", note: "" }, buf = { body: [], note: [] }; let sec = null;
  for (const line of htmlToText(raw || "").split("\n")) {
    const l = line.trim();
    if (l === "■ 일간목표") { sec = "g"; continue; } if (l === "■ 업무 내용") { sec = "body"; continue; } if (l === "■ 특이사항") { sec = "note"; continue; }
    if (sec === "g") { const m = l.match(/^\[(진행중|완료|취소)\]\s?(.*)$/); if (m && m[2].trim()) out.goals.push({ id: uid(), t: m[2].trim(), s: RST[m[1]] }); }
    else if (sec) buf[sec].push(line);
  }
  out.body = buf.body.join("\n").replace(/\n+$/, ""); out.note = buf.note.join("\n").replace(/\n+$/, "");
  return out;
}
const day = k => S.days[k] || (S.days[k] = { goals: [], body: "", note: "" });
const isEmpty = d => !d.goals.length && !d.body.trim() && !d.note.trim();
function persist() {
  // 최근 90일 기록과 아직 못 올린 기록만 휴대폰에 임시 보관 (오프라인 대비)
  const lim = K(addDays(TODAY, -90)), keep = {};
  for (const [k, v] of Object.entries(S.days)) if (k >= lim || S.dirty[k]) keep[k] = v;
  lss("cache." + S.email, { days: keep, dirty: S.dirty });
}
let saveT = {}, saving = {}, again = {};
function saveDay(k, delay = 0) { S.dirty[k] = true; persist(); clearTimeout(saveT[k]); saveT[k] = setTimeout(() => flush(k), delay); }
async function flush(k) {
  if (saving[k]) { again[k] = true; return; }
  if (!S.diaryCal || !haveTok()) { markSaved("휴대폰에 임시 저장됨 — 다시 연결하면 올라갑니다"); return; }
  saving[k] = true;
  try {
    const d = S.days[k], live = d.goals.filter(g => g.s !== "cancel"), done = live.filter(g => g.s === "done").length;
    const body = { summary: live.length ? `업무일지 (완료 ${done}/${live.length})` : "업무일지", description: serialize(d), start: { date: k }, end: { date: K(addDays(P(k), 1)) }, transparency: "transparent", visibility: "private", extendedProperties: { private: { diary: "1" } } };
    const base = `/calendars/${enc(S.diaryCal)}/events`;
    if (isEmpty(d)) { if (d.eid) { await gcal(`${base}/${enc(d.eid)}`, { method: "DELETE" }).catch(e => { if (e.status !== 404 && e.status !== 410) throw e; }); delete d.eid; } }
    else if (d.eid) {
      try { await gcal(`${base}/${enc(d.eid)}`, { method: "PATCH", body: JSON.stringify(body) }); }
      catch (e) { if (e.status === 404 || e.status === 410) { d.eid = (await gcal(base, { method: "POST", body: JSON.stringify(body) })).id; } else throw e; }
    } else d.eid = (await gcal(base, { method: "POST", body: JSON.stringify(body) })).id;
    delete S.dirty[k]; persist(); markSaved("구글 캘린더에 저장됨");
  } catch (e) { markSaved(e.message === "NOTOKEN" ? "휴대폰에 임시 저장됨 — 다시 연결하면 올라갑니다" : "휴대폰에 임시 저장됨 — 인터넷 연결 후 올라갑니다"); }
  finally { saving[k] = false; if (again[k]) { again[k] = false; flush(k); } }
}
function flushAll() { Object.keys(S.dirty).forEach(k => flush(k)); }
function markSaved(t) { document.querySelectorAll(".saved").forEach(s => s.textContent = t); }
async function loadDiaryRange(s, e) {
  if (!S.diaryCal || !haveTok()) return;
  const items = await gcalAll(`/calendars/${enc(S.diaryCal)}/events?singleEvents=true&maxResults=2500&timeMin=${enc(P(s).toISOString())}&timeMax=${enc(addDays(P(e), 1).toISOString())}`);
  for (const ev of items) { const k = ev.start?.date; if (!k || S.dirty[k]) continue; S.days[k] = { ...parseDiary(ev.description || ""), eid: ev.id }; }
  persist();
}

// ---------- 일정 ----------
async function loadMonth() {
  const [y, m] = S.ym, key = `${y}-${m}`;
  if (!haveTok()) return render();
  try { await loadDiaryRange(K(new Date(y, m, 1)), K(new Date(y, m + 1, 0))); } catch (e) { console.warn(e); }
  render();
  try { S.events[key] = await fetchGoogle(y, m); } catch (e) { if (e.message !== "NOTOKEN") toast(e.message); }
  render();
}
async function fetchGoogle(y, m) {
  const tmin = enc(new Date(y, m, 1).toISOString()), tmax = enc(new Date(y, m + 1, 1).toISOString()), out = [], seen = new Set();
  for (const c of S.cals.filter(c => S.calSel[c.id] !== false)) {
    const items = await gcalAll(`/calendars/${enc(c.id)}/events?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=${tmin}&timeMax=${tmax}`);
    for (const ev of items) {
      if (ev.status === "cancelled" || !ev.start) continue;
      const key = ev.iCalUID || ev.id; if (seen.has(key)) continue; seen.add(key);
      const allDay = !!ev.start.date, sd = allDay ? null : new Date(ev.start.dateTime), ed = allDay ? null : new Date(ev.end?.dateTime || ev.start.dateTime);
      const mine = ev.organizer ? ev.organizer.self === true || (ev.organizer.email || "").toLowerCase() === S.email || ev.organizer.email === c.id : true;
      const me = (ev.attendees || []).find(a => a.self);
      if (me && me.responseStatus === "declined") continue;
      out.push({ id: ev.id, calId: c.id, color: c.color, write: c.write && mine, mine, title: ev.summary || "(제목 없음)",
        date: allDay ? ev.start.date : K(sd), allDay, time: allDay ? "종일" : sd.toTimeString().slice(0, 5), end: allDay ? "" : ed.toTimeString().slice(0, 5),
        guests: (ev.attendees || []).filter(a => !a.self && !a.resource).map(a => String(a.email).toLowerCase()),
        owner: (ev.organizer?.email || "").toLowerCase(), ownerName: ev.organizer?.displayName || "" });
    }
  }
  return out;
}
async function loadYear(y) {
  if (S.loadedYears[y]) return; S.loadedYears[y] = true;
  try { await loadDiaryRange(`${y}-01-01`, `${y}-12-31`); } catch (e) { S.loadedYears[y] = false; }
  render();
}

// ---------- 표시 ----------
const rate = k => { const g = S.days[k]?.goals || []; const live = g.filter(x => x.s !== "cancel"); return live.length ? live.filter(x => x.s === "done").length / live.length : null; };
function visEv(k) {
  const ev = (S.events[mkey(k)] || []).filter(e => e.date === k && (e.mine || S.showShared));
  return ev.sort((a, b) => (a.allDay ? "00:00" : a.time).localeCompare(b.allDay ? "00:00" : b.time));
}
const evStyle = e => e.mine && e.color ? `style="--c:${e.color}"` : "";
const ownerLabel = e => e.ownerName || nameOf(e.owner);
const evTitle = e => e.mine ? e.title : `${ownerLabel(e)}·${e.title}`;
const shBadge = e => !e.mine ? `<span class="badge on">${esc(ownerLabel(e))}님 공유</span>` : e.guests.length ? `<span class="badge on">공유 ${e.guests.length}명</span>` : `<span class="badge">나만 보기</span>`;
const evRow = e => `<div class="row ${e.write ? "tap" : ""}" ${e.write ? `data-edit="${esc(e.id)}"` : ""}><span class="time">${esc(e.time)}</span><span class="dot ${e.mine ? "" : "sh"}" ${evStyle(e)}></span><span style="flex:1">${esc(e.title)}</span>${shBadge(e)}${e.write ? `<button class="del" data-del-ev="${esc(e.id)}" aria-label="삭제">×</button>` : ""}</div>`;
const banner = () => haveTok() ? "" : `<div class="banner"><span>구글 보안 확인 시간이 지났습니다. 눌러서 다시 연결하세요.${Object.keys(S.dirty).length ? " (임시 저장된 기록은 연결 후 자동으로 올라갑니다)" : ""}</span><button class="mini-btn" data-a="reauth">다시 연결</button></div>`;
const svg = p => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">${p}</svg>`;
const ic = { month: '<path d="M4 6h16v14H4zM4 10h16M9 3v4M15 3v4"/>', day: '<path d="M6 3h12v18H6zM9 8h6M9 12h6M9 16h4"/>', year: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>', set: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/>' };
const cover = inner => `<div class="login"><div class="cover">${inner}</div></div>`;
const installHint = () => isIOS && !standalone ? `<p class="muted" style="margin-top:14px">아이폰 설치: Safari 아래쪽 <b>공유 버튼</b> → <b>홈 화면에 추가</b> → (웹 앱으로 열기 켜기) → <b>추가</b></p>` : "";

function render() {
  const v = S.view;
  if (v !== "app") {
    app.innerHTML = ({
      loading: () => `<div class="center"><div><div class="spin"></div><p class="muted">불러오는 중…</p></div></div>`,
      setup: () => cover(`<h2>설정이 필요합니다</h2><p class="muted"><code>config.js</code>의 <code>CLIENT_ID</code>를 넣고 다시 올려 주세요.</p>`),
      error: () => cover(`<h2>문제가 생겼습니다</h2><p class="muted">${esc(S.err)}</p><button class="btn full" data-a="login">다시 로그인</button>`),
      login: () => cover(`<div class="yr">${TODAY.getFullYear() + (TODAY.getMonth() === 11 ? 1 : 0)}</div><h2>${esc(APP_NAME)}</h2>
        <p class="muted">승인된 사용자만 사용할 수 있습니다. 구글 계정으로 로그인하면 본인 구글 캘린더와 연결됩니다.</p>
        ${S.authErr && S.authErr !== "state" ? `<p class="muted">처음이거나 보안 확인이 필요해 다시 로그인해야 합니다.</p>` : ""}
        <button class="gbtn" data-a="login">Google 계정으로 로그인</button>
        <p class="muted" style="margin-top:12px">"확인되지 않은 앱" 경고가 뜨면 <b>고급 → ${esc(APP_NAME)}(으)로 이동</b>을 누르고 캘린더 권한을 모두 체크해 주세요.</p>${installHint()}`),
      pending: () => cover(`<h2>승인 대기 중</h2><p class="muted">아래 구글 계정 주소를 관리자에게 보내 승인을 요청하세요.</p>
        <p style="font-size:17px"><b>${esc(S.email)}</b></p><button class="btn ghost full" data-a="copyme">주소 복사</button>
        <button class="btn full" data-a="recheck" style="margin-top:8px">승인 여부 다시 확인</button><button class="btn ghost full" data-a="switch" style="margin-top:8px">다른 계정으로 로그인</button>`),
      notready: () => cover(`<h2>관리자 설정 전입니다</h2><p class="muted">관리자가 회원명부를 만들고 앱을 다시 올린 뒤 사용할 수 있습니다.</p><button class="btn full" data-a="recheck">다시 확인</button>`),
      adminSetup: () => cover(S.newApproval ? `<h2>회원명부를 만들었습니다</h2>
        <p class="muted">아래 ID를 복사해서 <code>config.js</code>의 <code>APPROVAL_CAL_ID</code>에 넣고 다시 올려 주세요. 그래야 직원들이 승인 여부를 확인할 수 있습니다.</p>
        <p><code>${esc(S.newApproval)}</code></p><button class="btn ghost full" data-a="copyid">ID 복사</button><button class="btn full" data-a="goapp" style="margin-top:8px">계속 사용하기</button>`
        : `<h2>관리자 첫 설정</h2><p class="muted">직원 승인에 쓸 "회원명부" 캘린더를 관리자 구글 캘린더에 만듭니다. 처음 한 번만 하면 됩니다.</p><button class="btn full" data-a="mkapproval">회원명부 만들기</button>`)
    })[v]();
    drawSheet(); return;
  }
  const mainEl = document.getElementById("main"), sc = mainEl ? mainEl.scrollTop : 0;
  if (["body", "note"].includes(document.activeElement?.id) && S.tab === "day") return;   // 입력 중 화면 갱신 보류
  const title = { month: "월간 일정", day: fmt(S.sel), year: `${S.ym[0]}년 다이어리`, set: "설정" }[S.tab];
  app.innerHTML = `<header class="top">${S.tab === "day" ? `<button data-a="dprev" aria-label="이전 날">‹</button>` : ""}<h1>${esc(title)}</h1>${S.tab === "day" ? `<button data-a="dnext" aria-label="다음 날">›</button>` : ""}</header>
  <main id="main">${banner()}${({ month: monthView, day: dayView, year: yearView, set: setView })[S.tab]()}</main>
  ${S.tab === "month" ? '<button class="fab" data-a="addev" aria-label="일정 추가">+</button>' : ""}
  <nav class="tabs">${[["month", "월간"], ["day", "일일기록"], ["year", "연간"], ["set", "설정"]].map(([k, l]) => `<button data-tab="${k}" class="${S.tab === k ? "on" : ""}">${svg(ic[k])}${l}</button>`).join("")}</nav>`;
  const m2 = document.getElementById("main"); if (m2 && sc) m2.scrollTop = sc;
  drawSheet();
}
function monthView() {
  const [y, m] = S.ym, start = new Date(y, m, 1 - new Date(y, m, 1).getDay()); let cells = "";
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i); if (i === 35 && d.getMonth() !== m) break;
    const k = K(d), ev = visEv(k), r = rate(k);
    cells += `<button class="day ${d.getMonth() !== m ? "out" : ""} ${d.getDay() === 0 ? "sun" : d.getDay() === 6 ? "sat" : ""} ${k === K(TODAY) ? "today" : ""} ${k === S.sel ? "sel" : ""}" data-d="${k}"><span class="n">${d.getDate()}</span>
    ${ev.slice(0, 2).map(e => `<span class="ev ${e.mine ? "" : "sh"}" ${evStyle(e)}>${esc(evTitle(e))}</span>`).join("")}${ev.length > 2 ? `<span class="muted" style="font-size:10px">+${ev.length - 2}</span>` : ""}
    ${r !== null ? `<span class="gbar"><i style="width:${Math.round(r * 100)}%"></i></span>` : ""}</button>`;
  }
  const ev = visEv(S.sel), g = S.days[S.sel]?.goals || [];
  return `<div class="mhead"><button data-a="mprev" aria-label="이전 달">‹</button><b>${y}. ${pad(m + 1)}</b><button data-a="mnext" aria-label="다음 달">›</button></div>
  <div class="grid">${DOW.map(d => `<div class="dow">${d}</div>`).join("")}${cells}</div>
  <p class="muted" style="margin:6px 0 12px"><span style="color:var(--g)">■</span> 내 일정 <span style="color:var(--sh)">□</span> 공유받은 일정 <span style="color:var(--done)">▬</span> 목표 달성률 · 같은 날짜를 한 번 더 누르면 일일 기록</p>
  <div class="card"><div class="h2">${fmt(S.sel)}<small>구글 캘린더</small></div><div class="list">${ev.length ? ev.map(evRow).join("") : '<p class="muted">일정이 없습니다.</p>'}</div>
  <p class="muted" style="margin:8px 0">일간목표 ${g.length}개 · 완료 ${g.filter(x => x.s === "done").length} · 진행중 ${g.filter(x => x.s === "prog").length} · 취소 ${g.filter(x => x.s === "cancel").length}</p>
  <button class="btn full" data-a="openday">일일 기록 열기</button></div>`;
}
function dayView() {
  const d = day(S.sel), g = d.goals, c = { prog: 0, done: 0, cancel: 0 }; g.forEach(x => c[x.s]++); const r = rate(S.sel), ev = visEv(S.sel);
  return `<div class="card"><div class="h2">일간목표<small>${r === null ? "목표 없음" : `달성률 ${Math.round(r * 100)}%`}</small></div>
  <div class="stat"><span style="color:var(--prog)">진행중 ${c.prog}</span><span style="color:var(--done)">완료 ${c.done}</span><span style="color:var(--cancel)">취소 ${c.cancel}</span></div>
  <div class="prog"><i style="width:${Math.round((r || 0) * 100)}%"></i></div>
  ${g.map(x => `<div class="goal ${x.s}"><div class="t"><span>${esc(x.t)}</span><button class="del" data-del-g="${x.id}" aria-label="목표 삭제">×</button></div>
    <div class="seg">${[["prog", "진행중"], ["done", "완료"], ["cancel", "취소"]].map(([s, l]) => `<button class="${s} ${x.s === s ? "on" : ""}" data-g="${x.id}" data-s="${s}">${l}</button>`).join("")}</div></div>`).join("") || '<p class="muted">오늘의 목표를 추가해 보세요.</p>'}
  <form class="addrow" id="gform"><input type="text" id="gtext" placeholder="새 목표 입력" autocomplete="off"><button class="btn">추가</button></form></div>
  <div class="card"><div class="h2">이날 일정<small>${ev.length}건</small></div><div class="list">${ev.map(evRow).join("") || '<p class="muted">일정 없음</p>'}</div></div>
  <div class="card"><div class="h2">업무 내용<span class="saved">${S.dirty[S.sel] ? "임시 저장됨" : ""}</span></div><textarea id="body" rows="8" placeholder="오늘 한 일, 회의 내용, 메모를 기록하세요">${esc(d.body)}</textarea></div>
  <div class="card"><div class="h2">특이사항<span class="saved"></span></div><textarea id="note" rows="4" placeholder="사고·지연·민원 등 특이사항">${esc(d.note)}</textarea></div>
  <p class="muted">기록은 구글 캘린더의 "${DIARY_CAL}" 캘린더에 저장되며 본인만 볼 수 있습니다.</p>`;
}
function yearView() {
  const y = S.ym[0]; loadYear(y); let tot = 0, dn = 0, rec = 0;
  const mons = Array.from({ length: 12 }, (_, m) => {
    const n = new Date(y, m + 1, 0).getDate(); let cells = '<i class="e"></i>'.repeat(new Date(y, m, 1).getDay()), mr = 0, mc = 0;
    for (let i = 1; i <= n; i++) {
      const k = K(new Date(y, m, i)), r = rate(k);
      if (r !== null) { mc++; mr += r; rec++; const gg = S.days[k].goals; tot += gg.filter(x => x.s !== "cancel").length; dn += gg.filter(x => x.s === "done").length; }
      cells += `<i class="${r === null ? "" : r >= .75 ? "l2" : "l1"}"></i>`;
    }
    return `<button class="mon ${y === TODAY.getFullYear() && m === TODAY.getMonth() ? "cur" : ""}" data-m="${m}"><b>${m + 1}월</b><span class="mini">${cells}</span><span class="muted">${mc ? `기록 ${mc}일 · ${Math.round(mr / mc * 100)}%` : "기록 없음"}</span></button>`;
  }).join("");
  // 연간 달성률 = 완료 목표 수 ÷ (전체 목표 수 − 취소 목표 수)
  return `<div class="mhead"><button data-a="yprev" aria-label="이전 해">‹</button><b>${y}년</b><button data-a="ynext" aria-label="다음 해">›</button></div>
  <div class="ybig"><b>${tot ? Math.round(dn / tot * 100) : 0}%</b><span class="muted">연간 목표 달성률 (완료 ÷ 취소 제외 목표)<br>기록한 날 ${rec}일 · 완료 목표 ${dn}개</span></div>
  <div class="yr">${mons}</div><p class="muted" style="margin-top:10px">연한 초록 = 달성 75% 미만, 진한 초록 = 75% 이상. 달을 누르면 월간 일정으로 이동합니다.</p>`;
}
function setView() {
  const hasAcl = tokenScope.includes("calendar.acls");
  return `<div class="card set"><div class="h2">내 계정</div><div class="row"><span class="av" style="background:var(--brand)">${esc(S.email[0].toUpperCase())}</span><div><b>${esc(S.email)}</b><div class="muted">${S.isAdmin ? "관리자" : "승인된 사용자"}</div></div></div></div>
  <div class="card set"><div class="h2">구글 캘린더<small>필수</small></div>
  <div class="row"><div><b>${haveTok() ? "연결됨" : "다시 확인 필요"}</b><div class="muted">일정과 일일 기록이 모두 구글 캘린더에 저장됩니다</div></div>${haveTok() ? `<button class="mini-btn" data-a="sync">새로고침</button>` : `<button class="mini-btn ok" data-a="reauth">다시 연결</button>`}</div>
  ${S.cals.map(c => `<div class="row calrow"><span class="dot" ${c.color ? `style="--c:${c.color}"` : ""}></span><div>${esc(c.name)}${c.primary ? ' <span class="muted">(기본)</span>' : ""}</div><button class="sw ${S.calSel[c.id] !== false ? "on" : ""}" data-cal="${esc(c.id)}" aria-label="${esc(c.name)} 표시"></button></div>`).join("")}</div>
  <div class="card set"><div class="h2">일정 공유</div>
  <div class="row"><div><b>공유받은 일정 표시</b><div class="muted">다른 사람이 나를 초대한 일정</div></div><button class="sw ${S.showShared ? "on" : ""}" data-a="shtoggle" style="--g:var(--sh)" aria-label="공유받은 일정 표시"></button></div>
  <div class="row"><div class="muted">일정을 공유하면 상대방 구글 캘린더에 초대장이 들어갑니다. 공유하지 않은 일정과 일일 기록은 본인만 봅니다.</div></div></div>
  ${S.isAdmin ? `<div class="card set"><div class="h2">사용자 승인 관리<small>관리자 전용</small></div>
  ${!hasAcl ? `<div class="banner"><span>승인 관리에는 "캘린더 공유 권한" 허용이 필요합니다.</span><button class="mini-btn" data-a="aclgrant">허용</button></div>` : ""}
  ${!APPROVAL_CAL_ID ? `<p class="muted">⚠️ config.js에 회원명부 ID가 아직 없습니다: <code>${esc(S.approvalId)}</code> <button class="mini-btn" data-a="copyid">복사</button></p>` : ""}
  ${S.members.map(m => `<div class="row"><span class="av" style="background:var(--g)">${esc((m.name || "?")[0])}</span><div><b>${esc(m.name)}</b><div class="muted">${esc(m.email)}</div></div><button class="mini-btn no" data-rv="${esc(m.email)}">해제</button></div>`).join("") || '<p class="muted">승인된 사용자가 없습니다.</p>'}
  <form id="uform"><div class="two" style="margin-top:8px"><input type="text" id="uname" placeholder="이름" autocomplete="off"><input type="text" id="uemail" placeholder="구글 계정 주소" autocomplete="off" inputmode="email"></div><button class="btn full" style="margin-top:8px">승인(초대)</button></form>
  <p class="muted">승인하면 그 사람에게 회원명부 캘린더 보기 권한이 주어지고, 앱에 로그인하면 바로 사용할 수 있습니다.</p></div>` : ""}
  <div class="card set"><div class="row"><div>다른 계정으로 로그인</div><button class="mini-btn" data-a="switch">계정 전환</button></div><div class="row"><div>이 휴대폰에서 로그아웃</div><button class="mini-btn no" data-a="logout">로그아웃</button></div></div>`;
}

// ---------- 일정 시트 ----------
function drawSheet() {
  phone.querySelector(".ov")?.remove(); if (!S.sheet) return;
  const ov = document.createElement("div"); ov.className = "ov";
  const E = S.editId ? (S.events[mkey(S.sel)] || []).find(x => x.id === S.editId) : null, sh = E ? E.guests : [];
  const cals = S.cals.filter(c => c.write), targets = shareTargets();
  ov.innerHTML = `<div class="sheet"><h3>${E ? "일정 수정" : "일정 추가"}</h3><form id="evform">
  <div class="fld"><label for="et">제목</label><input type="text" id="et" required value="${esc(E?.title || "")}" placeholder="예: 배차 회의"></div>
  <div class="fld"><label for="ed">날짜</label><input type="date" id="ed" value="${esc(E?.date || S.sel)}"></div>
  <label class="chk"><input type="checkbox" id="ea" ${E?.allDay ? "checked" : ""}>종일</label>
  <div class="two" id="etw" style="${E?.allDay ? "display:none" : ""}"><div class="fld"><label for="es1">시작</label><input type="time" id="es1" value="${esc(E && !E.allDay ? E.time : "09:00")}"></div><div class="fld"><label for="es2">종료</label><input type="time" id="es2" value="${esc(E && !E.allDay ? E.end : "10:00")}"></div></div>
  <div class="fld"><label for="ec">저장할 구글 캘린더</label><select id="ec" ${E ? "disabled" : ""}>${cals.map(c => `<option value="${esc(c.id)}" ${E ? (E.calId === c.id ? "selected" : "") : c.primary ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></div>
  <label class="chk"><input type="checkbox" id="esh" ${sh.length ? "checked" : ""} style="accent-color:var(--sh)">다른 사용자와 공유 (초대)</label>
  <div class="shlist" id="eshw" style="${sh.length ? "" : "display:none"}">${targets.length ? targets.map(u => `<label class="chk"><input type="checkbox" class="shu" value="${esc(u.email)}" ${sh.includes(u.email) || !E ? "checked" : ""}>${esc(u.name)}</label>`).join("") : '<p class="muted">공유할 승인 사용자가 없습니다.</p>'}</div>
  <p class="muted" style="margin:0 0 6px">공유하지 않으면 나만 볼 수 있습니다.</p>
  <div class="acts"><button type="button" class="btn ghost" data-a="close">취소</button><button class="btn" id="evsave">저장</button></div></form></div>`;
  ov.addEventListener("click", e => { if (e.target === ov) { S.sheet = null; drawSheet(); } });
  phone.appendChild(ov);
}
const addMin = (t, n) => { const [h, m] = t.split(":").map(Number), x = Math.min(h * 60 + m + n, 1439); return `${pad(Math.floor(x / 60))}:${pad(x % 60)}`; };
async function saveEvent(f) {
  if (!haveTok()) { toast("먼저 다시 연결해 주세요"); return; }
  const E = S.editId ? (S.events[mkey(S.sel)] || []).find(x => x.id === S.editId) : null;
  const title = f.querySelector("#et").value.trim(), date = f.querySelector("#ed").value || S.sel, allDay = f.querySelector("#ea").checked;
  let st = f.querySelector("#es1").value || "09:00", et = f.querySelector("#es2").value || addMin(st, 60); if (et <= st) et = addMin(st, 60);
  const calId = E ? E.calId : f.querySelector("#ec").value; if (!title || !calId) return;
  const guests = f.querySelector("#esh").checked ? [...f.querySelectorAll(".shu:checked")].map(x => x.value) : [];
  const body = { summary: title, start: allDay ? { date } : { dateTime: `${date}T${st}:00`, timeZone: TZ }, end: allDay ? { date: K(addDays(P(date), 1)) } : { dateTime: `${date}T${et}:00`, timeZone: TZ }, attendees: guests.map(email => ({ email })) };
  const btn = f.querySelector("#evsave"); btn.disabled = true; btn.textContent = "저장 중…";
  try {
    const base = `/calendars/${enc(calId)}/events`;
    if (E) await gcal(`${base}/${enc(E.id)}?sendUpdates=all`, { method: "PATCH", body: JSON.stringify(body) });
    else await gcal(`${base}?sendUpdates=all`, { method: "POST", body: JSON.stringify(body) });
    S.sheet = null; S.editId = null; S.sel = date; const d = P(date); S.ym = [d.getFullYear(), d.getMonth()];
    toast(`구글 캘린더에 ${E ? "수정" : "저장"} · ${guests.length ? `${guests.length}명 초대` : "나만 보기"}`); await loadMonth();
  } catch (e) { btn.disabled = false; btn.textContent = "저장"; toast(e.message === "NOTOKEN" ? "다시 연결해 주세요" : "저장 실패: " + e.message); render(); }
}
let delArm = null;
async function deleteEvent(id) {
  const E = (S.events[mkey(S.sel)] || []).find(x => x.id === id); if (!E) return;
  if (delArm !== id) { delArm = id; toast("한 번 더 누르면 삭제됩니다"); setTimeout(() => { if (delArm === id) delArm = null; }, 3000); return; }
  delArm = null;
  try { await gcal(`/calendars/${enc(E.calId)}/events/${enc(E.id)}?sendUpdates=all`, { method: "DELETE" }); toast("구글 캘린더에서 삭제했습니다"); await loadMonth(); }
  catch (e) { toast("삭제 실패: " + e.message); }
}

// ---------- 관리자: 승인 / 해제 ----------
async function approve(email, name) {
  const ap = enc(S.approvalId);
  await gcal(`/calendars/${ap}/acl?sendNotifications=false`, { method: "POST", body: JSON.stringify({ role: "reader", scope: { type: "user", value: email } }) });
  await gcal(`/calendars/${ap}/events`, { method: "POST", body: JSON.stringify({ summary: "회원: " + name, description: email, start: { date: "2000-01-01" }, end: { date: "2000-01-02" }, transparency: "transparent", extendedProperties: { shared: { member: email, name } } }) });
  await loadMembers();
}
async function revoke(email) {
  const ap = enc(S.approvalId);
  await gcal(`/calendars/${ap}/acl/${enc("user:" + email)}`, { method: "DELETE" }).catch(e => { if (e.status !== 404) throw e; });
  for (const m of S.members.filter(x => x.email === email)) await gcal(`/calendars/${ap}/events/${enc(m.id)}`, { method: "DELETE" }).catch(() => { });
  await loadMembers();
}
async function copy(text) { try { await navigator.clipboard.writeText(text); toast("복사했습니다"); } catch (e) { toast("복사가 안 되면 길게 눌러 선택해 주세요"); } }

// ---------- 동작 ----------
const shift = n => { const old = mkey(S.sel), d = addDays(P(S.sel), n); S.sel = K(d); S.ym = [d.getFullYear(), d.getMonth()]; if (mkey(S.sel) !== old) loadMonth(); };
const A = {
  login: () => goAuth("select_account"), reauth: () => goAuth(""), switch: () => { lss("email", null); lss("tok", null); goAuth("select_account"); },
  logout: () => { lss("tok", null); lss("email", null); token = null; S.view = "login"; S.authErr = null; },
  aclgrant: () => { lss("isAdmin", true); goAuth("consent"); },
  recheck: async () => { S.view = "loading"; render(); try { await start(); } catch (e) { S.view = "error"; S.err = e.message; } },
  copyme: () => copy(S.email), copyid: () => copy(S.newApproval || S.approvalId),
  mkapproval: async () => { try { const f = findApprovalCal(); if (f) { S.newApproval = f; S.approvalId = f; } else await createApprovalCal(); } catch (e) { toast("만들기 실패: " + e.message); } },
  goapp: async () => { await loadMembers().catch(() => { }); await ensureDiaryCal(); S.view = "app"; render(); loadMonth(); },
  close: () => { S.sheet = null; S.editId = null; },
  mprev: () => { let [y, m] = S.ym; if (--m < 0) { m = 11; y--; } S.ym = [y, m]; loadMonth(); },
  mnext: () => { let [y, m] = S.ym; if (++m > 11) { m = 0; y++; } S.ym = [y, m]; loadMonth(); },
  yprev: () => { S.ym = [S.ym[0] - 1, 0]; }, ynext: () => { S.ym = [S.ym[0] + 1, 0]; },
  dprev: () => shift(-1), dnext: () => shift(1), openday: () => { S.tab = "day"; },
  addev: () => { if (!haveTok()) { toast("먼저 다시 연결해 주세요"); return; } if (!S.cals.some(c => c.write)) { toast("쓰기 가능한 캘린더가 없습니다"); return; } S.editId = null; S.sheet = "ev"; },
  shtoggle: () => { S.showShared = !S.showShared; lss("showShared", S.showShared); },
  sync: async () => { await loadCalendars(); refreshDisplayCals(); if (S.isAdmin) await loadMembers().catch(() => { }); S.events = {}; await loadMonth(); toast("새로 불러왔습니다"); }
};
phone.addEventListener("click", async e => {
  const b = e.target.closest("button") || e.target.closest("[data-edit]"); if (!b || (b.type === "submit" && b.closest("form"))) return;
  if (["body", "note"].includes(document.activeElement?.id)) document.activeElement.blur();
  const ds = b.dataset;
  if (ds.a && A[ds.a]) await A[ds.a]();
  else if (ds.tab) { S.tab = ds.tab; if (ds.tab === "month") { const d = P(S.sel), ym = [d.getFullYear(), d.getMonth()]; if (ym.join() !== S.ym.join()) { S.ym = ym; loadMonth(); } } }
  else if (ds.edit) { S.editId = ds.edit; S.sheet = "ev"; }
  else if (ds.d) { if (S.sel === ds.d) S.tab = "day"; S.sel = ds.d; }
  else if (ds.m !== undefined) { S.ym = [S.ym[0], +ds.m]; S.tab = "month"; loadMonth(); }
  else if (ds.g) { const x = day(S.sel).goals.find(q => q.id === ds.g); if (x) { x.s = ds.s; saveDay(S.sel); } }
  else if (ds.delG) { const d = day(S.sel); d.goals = d.goals.filter(q => q.id !== ds.delG); saveDay(S.sel); }
  else if (ds.delEv) { await deleteEvent(ds.delEv); return; }
  else if (ds.cal) { S.calSel[ds.cal] = S.calSel[ds.cal] === false; lss("calSel", S.calSel); loadMonth(); }
  else if (ds.rv) { try { await revoke(ds.rv); toast("승인을 해제했습니다"); } catch (err) { toast("해제 실패: " + err.message); } }
  else return;
  render();
});
phone.addEventListener("submit", async e => {
  e.preventDefault(); const f = e.target;
  if (f.id === "gform") { const v = f.querySelector("#gtext").value.trim(); if (!v) return; day(S.sel).goals.push({ id: uid(), t: v, s: "prog" }); saveDay(S.sel); render(); document.getElementById("gtext")?.focus(); }
  if (f.id === "uform") {
    const em = f.querySelector("#uemail").value.trim().toLowerCase(), nm = f.querySelector("#uname").value.trim() || em.split("@")[0];
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { toast("이메일 형식을 확인해 주세요"); return; }
    if (S.members.some(m => m.email === em)) { toast("이미 승인된 사용자입니다"); return; }
    try { await approve(em, nm); toast(`${nm}님을 승인했습니다`); render(); }
    catch (err) { toast(err.status === 403 ? "캘린더 공유 권한 허용이 필요합니다" : "승인 실패: " + err.message); }
  }
  if (f.id === "evform") await saveEvent(f);
});
phone.addEventListener("input", e => {
  const id = e.target.id;
  if (id === "body" || id === "note") { day(S.sel)[id] = e.target.value; markSaved("저장 중…"); saveDay(S.sel, 1500); }
  if (id === "ea") document.getElementById("etw").style.display = e.target.checked ? "none" : "";
  if (id === "esh") document.getElementById("eshw").style.display = e.target.checked ? "" : "none";
});
addEventListener("online", () => { if (S.view === "app") flushAll(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && S.view === "app") render(); });
boot();
