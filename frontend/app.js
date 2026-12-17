// Folio 화면 (해시 라우팅 SPA)
const API = (window.API_BASE || "").replace(/\/+$/, "");
const $app = document.getElementById("app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const session = {
  get token() { try { return localStorage.getItem("folio_token"); } catch { return null; } },
  get username() { try { return localStorage.getItem("folio_user"); } catch { return null; } },
  save(t, u) { try { localStorage.setItem("folio_token", t); localStorage.setItem("folio_user", u); } catch {} },
  clear() { try { localStorage.removeItem("folio_token"); localStorage.removeItem("folio_user"); } catch {} },
};

async function api(path, opts = {}) {
  const headers = opts.body instanceof FormData ? {} : { "Content-Type": "application/json" };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  const res = await fetch(API + path, { ...opts, headers: { ...headers, ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session.token) { session.clear(); renderNav(); }
  if (!res.ok) throw new Error(data.message || `요청 실패 (${res.status})`);
  return data;
}

function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 2600);
}

function renderNav() {
  const nav = document.getElementById("nav");
  nav.innerHTML = session.token
    ? `<a class="btn ghost small" href="#/u/${esc(session.username)}">내 페이지</a>
       <a class="btn small" href="#/dashboard">관리</a>
       <button class="btn ghost small" id="logout">로그아웃</button>`
    : `<a class="btn ghost small" href="#/login">로그인</a><a class="btn small" href="#/signup">시작하기</a>`;
  const lo = document.getElementById("logout");
  if (lo) lo.onclick = () => { session.clear(); renderNav(); location.hash = "#/"; };
}

function initial(name) { return esc((name || "?").trim().charAt(0).toUpperCase()); }

function kindTag(kind) {
  return kind === "팀" ? `<span class="tag kind team">팀 프로젝트</span>` : `<span class="tag kind">개인 프로젝트</span>`;
}

function projectCard(p, username) {
  const media = p.thumbUrl
    ? `<img src="${esc(p.thumbUrl)}" data-full="${esc(p.fileUrl)}" alt="" loading="lazy" onerror="if(this.dataset.full&&this.src!==this.dataset.full){this.src=this.dataset.full}else{this.replaceWith(Object.assign(document.createElement('span'),{className:'ph',textContent:'IMAGE'}))}">`
    : `<span class="ph">${p.fileType === "application/pdf" ? "PDF" : "PROJECT"}</span>`;
  const tags = (p.tech || "").split(",").map((t) => t.trim()).filter(Boolean).slice(0, 4);
  return `<a class="card" href="#/u/${esc(username)}/p/${p.id}">
    <div class="thumb">${media}</div>
    <div class="body"><h3>${esc(p.title)}</h3>
      <div class="muted" style="font-size:13px">${esc(p.period)}</div>
      <div class="tags">${kindTag(p.kind)}${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>
    </div></a>`;
}

/* ---------- 페이지들 ---------- */
async function pageHome() {
  const users = await api("/api/users").catch(() => []);
  $app.innerHTML = `
    <section class="hero">
      <h1>작업은 쌓이고, 기회는 찾아오게.</h1>
      <p>프로젝트·과제·작품을 한곳에 아카이빙하고, 링크 하나로 공유하세요. 누군가 연락을 남기면 바로 메일로 알려드려요.</p>
      <a class="btn" href="#/${session.token ? "dashboard" : "signup"}">내 포트폴리오 만들기</a>
    </section>
    <h2>최근 포트폴리오</h2>
    ${users.length ? `<div class="grid">${users.map((u) => `
      <a class="card" href="#/u/${esc(u.username)}"><div class="body">
        <div class="profile" style="padding:4px 0 8px"><div class="avatar" style="width:44px;height:44px;font-size:18px">${initial(u.name)}</div>
        <div><h3>${esc(u.name)}</h3><div class="muted" style="font-size:13px">@${esc(u.username)}</div></div></div>
        <div class="muted" style="font-size:14px">${esc(u.headline || "")}</div>
        <div class="tags"><span class="tag">작품 ${u.projectCount}개</span></div>
      </div></a>`).join("")}</div>` : `<p class="muted">아직 포트폴리오가 없어요. 첫 번째로 만들어 보세요.</p>`}`;
}

function pageAuth(mode) {
  const signup = mode === "signup";
  $app.innerHTML = `
    <section class="hero"><h1>${signup ? "포트폴리오 시작하기" : "로그인"}</h1></section>
    <form class="form panel" id="f">
      ${signup ? `<label>이름<input name="name" required></label>
      <label>아이디 (주소에 쓰여요: #/u/아이디)<input name="username" pattern="[a-z0-9_]{3,20}" placeholder="영어 소문자·숫자·_" required></label>` : ""}
      <label>이메일<input name="email" type="email" required></label>
      <label>비밀번호<input name="password" type="password" minlength="6" required></label>
      ${signup ? `<p class="muted" style="font-size:13px;margin:0">가입하면 이 이메일로 <b>AWS 알림 구독 확인 메일</b>이 가요. 확인을 눌러야 연락 알림을 받을 수 있어요.</p>` : ""}
      <button class="btn">${signup ? "가입하기" : "로그인"}</button>
      <a class="muted" style="font-size:13px" href="#/${signup ? "login" : "signup"}">${signup ? "이미 계정이 있어요" : "처음이에요"}</a>
    </form>`;
  const f = document.getElementById("f");
  f.onsubmit = async (e) => {
    e.preventDefault();
    const btn = f.querySelector("button"); btn.disabled = true;
    try {
      const d = await api(`/api/auth/${mode}`, { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(f))) });
      session.save(d.token, d.username); renderNav();
      toast(signup ? "가입 완료! 메일함에서 구독 확인을 눌러주세요" : `${d.name}님 반가워요`);
      location.hash = "#/dashboard";
    } catch (err) { toast(err.message); btn.disabled = false; }
  };
}

async function pageDashboard() {
  if (!session.token) { location.hash = "#/login"; return; }
  const d = await api("/api/me");
  const s = d.stats;
  const titleOf = (id) => (d.projects.find((p) => String(p.id) === String(id)) || {}).title || (id === "profile" ? "프로필" : "삭제된 작품");
  $app.innerHTML = `
    <section class="hero" style="padding-bottom:8px">
      <h1>${esc(d.user.name)}님의 아카이브</h1>
      <p>공개 주소: <a href="#/u/${esc(d.user.username)}">#/u/${esc(d.user.username)}</a></p>
    </section>
    <div class="split">
      <div>
        <h2>새 작품 올리기</h2>
        <form class="form wide panel" id="pf">
          <label>제목<input name="title" required></label>
          <label>구분<select name="kind"><option value="개인">개인 프로젝트</option><option value="팀">팀 프로젝트</option></select></label>
          <div class="row"><label>기간<input name="period" placeholder="2026.09 – 2026.12"></label>
          <label>사용 기술 (쉼표로 구분)<input name="tech" placeholder="React, AWS, MySQL"></label></div>
          <label>설명<textarea name="description"></textarea></label>
          <label>대표 이미지 또는 PDF (10MB까지)<input name="file" type="file" accept="image/png,image/jpeg,image/gif,image/webp,application/pdf"></label>
          <button class="btn">올리기</button>
        </form>
        <h2>내 작품 ${d.projects.length}개</h2>
        ${d.projects.length ? `<div class="grid">${d.projects.map((p) => `
          <div class="card">${projectCard(p, d.user.username).replace(/^<a class="card"[^>]*>|<\/a>$/g, "")}
          <div class="body" style="padding-top:0"><button class="btn danger small" data-del="${p.id}">삭제</button></div></div>`).join("")}</div>`
          : `<p class="muted">첫 작품을 올려보세요.</p>`}
      </div>
      <div>
        <h2>최근 30일 방문</h2>
        <div class="panel">
          ${s ? `<div class="stat"><div><b>${s.total}</b><span class="muted">전체 조회</span></div>
            <div><b>${s.byProject.profile || 0}</b><span class="muted">프로필 조회</span></div></div>
            <ul class="list" style="margin-top:14px">${Object.entries(s.byProject).filter(([k]) => k !== "profile")
              .map(([k, v]) => `<li>${esc(titleOf(k))} <b style="float:right">${v}</b></li>`).join("") || `<li class="muted">아직 작품 조회가 없어요</li>`}</ul>`
            : `<p class="muted">방문 기록을 불러오지 못했어요.</p>`}
        </div>
        <h2>받은 연락 ${d.messages.length}건</h2>
        <div class="panel"><ul class="list">${d.messages.map((m) => `
          <li><b>${esc(m.sender_name)}</b> <span class="muted">${esc(m.sender_email)}</span><br>${esc(m.body)}
          <div class="muted" style="font-size:12px">${esc(new Date(m.created_at).toLocaleString("ko-KR"))}</div></li>`).join("") || `<li class="muted">아직 받은 연락이 없어요</li>`}</ul></div>
        <h2>프로필</h2>
        <form class="form wide panel" id="mf">
          <label>이름<input name="name" value="${esc(d.user.name)}" required></label>
          <label>한 줄 소개<input name="headline" value="${esc(d.user.headline)}" placeholder="클라우드에 관심 있는 SW 전공생"></label>
          <label>자기소개<textarea name="bio">${esc(d.user.bio)}</textarea></label>
          <button class="btn ghost">저장</button>
        </form>
      </div>
    </div>`;

  const pf = document.getElementById("pf");
  pf.onsubmit = async (e) => {
    e.preventDefault();
    const btn = pf.querySelector("button"); btn.disabled = true; btn.textContent = "올리는 중…";
    try {
      const fd = new FormData(pf);
      if (!fd.get("file") || !fd.get("file").size) fd.delete("file");
      await api("/api/projects", { method: "POST", body: fd });
      toast("작품을 올렸어요. 썸네일은 몇 초 뒤에 생겨요");
      setTimeout(route, 1500);
    } catch (err) { toast(err.message); btn.disabled = false; btn.textContent = "올리기"; }
  };
  document.getElementById("mf").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("/api/me", { method: "PUT", body: JSON.stringify(Object.fromEntries(new FormData(e.target))) }); toast("저장했어요"); }
    catch (err) { toast(err.message); }
  };
  $app.querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => {
    if (!confirm("이 작품을 삭제할까요?")) return;
    try { await api(`/api/projects/${b.dataset.del}`, { method: "DELETE" }); toast("삭제했어요"); route(); }
    catch (err) { toast(err.message); }
  });
}

function contactForm(username, projectId) {
  return `<form class="form wide panel" id="cf">
    <label>이름<input name="name" required></label>
    <label>이메일<input name="email" type="email" required></label>
    <label>메시지<textarea name="body" required placeholder="함께 일하고 싶어요!"></textarea></label>
    ${projectId ? `<input type="hidden" name="projectId" value="${projectId}">` : ""}
    <button class="btn">연락 남기기</button>
  </form>`;
}
function bindContact(username) {
  const cf = document.getElementById("cf");
  cf.onsubmit = async (e) => {
    e.preventDefault();
    const btn = cf.querySelector("button"); btn.disabled = true;
    try {
      await api(`/api/u/${encodeURIComponent(username)}/contact`, { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(cf))) });
      cf.reset(); toast("전달했어요. 주인에게 메일 알림이 갔어요");
    } catch (err) { toast(err.message); }
    btn.disabled = false;
  };
}

async function pageUser(username, projectId) {
  const d = await api(`/api/u/${encodeURIComponent(username)}${projectId ? `?project=${encodeURIComponent(projectId)}` : ""}`);
  document.getElementById("served").textContent = `처리 서버: ${d.servedBy}`;
  if (projectId) {
    const p = d.projects.find((x) => String(x.id) === String(projectId));
    if (!p) { $app.innerHTML = `<p class="muted">작품을 찾을 수 없어요.</p>`; return; }
    const tags = (p.tech || "").split(",").map((t) => t.trim()).filter(Boolean);
    const media = !p.fileUrl ? "" : p.fileType === "application/pdf"
      ? `<iframe src="${esc(p.fileUrl)}"></iframe><p><a class="btn ghost small" href="${esc(p.fileUrl)}" target="_blank" rel="noopener">PDF 새 창으로 열기</a></p>`
      : `<img src="${esc(p.fileUrl)}" alt="">`;
    $app.innerHTML = `
      <p><a class="muted" href="#/u/${esc(username)}">← ${esc(d.user.name)}님의 포트폴리오</a></p>
      <div class="split detail">
        <div>${media || `<div class="panel muted">첨부 파일이 없어요</div>`}</div>
        <div>
          <h1>${esc(p.title)}</h1><div class="muted">${esc(p.period)}</div>
          <div class="tags">${kindTag(p.kind)}${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>
          <p style="white-space:pre-wrap">${esc(p.description)}</p>
          <h2>이 작품에 대해 연락하기</h2>${contactForm(username, p.id)}
        </div>
      </div>`;
  } else {
    $app.innerHTML = `
      <div class="profile"><div class="avatar">${initial(d.user.name)}</div>
        <div><h1 style="margin:0">${esc(d.user.name)}</h1><div class="muted">@${esc(d.user.username)} · ${esc(d.user.headline)}</div></div></div>
      ${d.user.bio ? `<p style="white-space:pre-wrap;max-width:720px">${esc(d.user.bio)}</p>` : ""}
      <h2>작품 ${d.projects.length}개</h2>
      ${d.projects.length ? `<div class="grid">${d.projects.map((p) => projectCard(p, username)).join("")}</div>` : `<p class="muted">아직 올린 작품이 없어요.</p>`}
      <h2>연락하기</h2><div style="max-width:520px">${contactForm(username)}</div>`;
  }
  bindContact(username);
}

/* ---------- 라우터 ---------- */
async function route() {
  const h = location.hash.replace(/^#\/?/, "");
  const parts = h.split("/").map(decodeURIComponent);
  document.getElementById("served").textContent = "";
  window.scrollTo(0, 0);
  try {
    if (!h) await pageHome();
    else if (parts[0] === "login" || parts[0] === "signup") pageAuth(parts[0]);
    else if (parts[0] === "dashboard") await pageDashboard();
    else if (parts[0] === "u" && parts[1]) await pageUser(parts[1], parts[2] === "p" ? parts[3] : null);
    else $app.innerHTML = `<p class="muted">페이지를 찾을 수 없어요.</p>`;
  } catch (err) {
    $app.innerHTML = `<div class="panel"><b>불러오지 못했어요</b><p class="muted">${esc(err.message)}</p></div>`;
  }
  if (!document.getElementById("served").textContent) {
    api("/api/whoami").then((w) => { document.getElementById("served").textContent = `처리 서버: ${w.instanceId}`; }).catch(() => {});
  }
}
window.addEventListener("hashchange", route);
renderNav();
route();
