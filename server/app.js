// Folio — 포트폴리오 아카이빙 서비스 API 서버
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import multer from "multer";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { pool, initDb } from "./db.js";
import { seedDemo } from "./seed.js";
import {
  awsStatus, putFile, deleteFile, fileUrl, thumbKey, localDir,
  recordView, viewStats, subscribeOwner, notifyOwner,
} from "./aws.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET || "dev-only-secret-change-me";
const INSTANCE_ID = process.env.INSTANCE_ID || os.hostname();
process.env.INSTANCE_ID = INSTANCE_ID;

const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN || "*" }));
app.use(express.json({ limit: "1mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /^image\/(png|jpe?g|gif|webp)$/.test(file.mimetype) || file.mimetype === "application/pdf";
    cb(ok ? null : new Error("이미지(png/jpg/gif/webp) 또는 PDF만 올릴 수 있어요"), ok);
  },
});

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

function auth(req, res, next) {
  const h = req.headers.authorization || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : null;
  if (!token) return res.status(401).json({ message: "로그인이 필요해요" });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ message: "로그인이 만료됐어요. 다시 로그인해 주세요" });
  }
}

const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s || "");
const isUsername = (s) => /^[a-z0-9_]{3,20}$/.test(s || "");

async function projectView(p) {
  const isImage = (p.file_type || "").startsWith("image/");
  return {
    id: p.id, title: p.title, description: p.description, tech: p.tech, period: p.period, kind: p.kind || "개인",
    fileType: p.file_type, createdAt: p.created_at,
    fileUrl: await fileUrl(p.file_key),
    thumbUrl: isImage ? await fileUrl(thumbKey(p.file_key)) : null,
  };
}

/* ---------- 상태 확인 (ALB 헬스체크, 로드밸런싱 시연) ---------- */
app.get("/health", (_req, res) => res.json({ ok: true }));
app.get("/api/whoami", (_req, res) => res.json({ instanceId: INSTANCE_ID, aws: awsStatus }));

/* ---------- 회원 ---------- */
app.post("/api/auth/signup", wrap(async (req, res) => {
  const { email, username, password, name } = req.body || {};
  if (!isEmail(email)) return res.status(400).json({ message: "이메일 형식을 확인해 주세요" });
  if (!isUsername(username)) return res.status(400).json({ message: "아이디는 영어 소문자·숫자·_ 3~20자예요" });
  if (!password || password.length < 6) return res.status(400).json({ message: "비밀번호는 6자 이상이에요" });
  if (!name) return res.status(400).json({ message: "이름을 입력해 주세요" });

  const hash = await bcrypt.hash(password, 10);
  try {
    const [r] = await pool.query(
      "INSERT INTO users (email, username, password_hash, name, bio) VALUES (?, ?, ?, ?, '')",
      [email.toLowerCase(), username, hash, name]
    );
    // SNS 구독 확인 메일이 주인에게 간다 (실패해도 가입은 진행)
    subscribeOwner(email.toLowerCase(), username).catch((e) => console.error("SNS 구독 실패:", e.message));
    const token = jwt.sign({ id: r.insertId, username, name }, JWT_SECRET, { expiresIn: "12h" });
    res.json({ token, username, name });
  } catch (e) {
    if (e.code === "ER_DUP_ENTRY") return res.status(409).json({ message: "이미 쓰는 이메일 또는 아이디예요" });
    throw e;
  }
}));

app.post("/api/auth/login", wrap(async (req, res) => {
  const { email, password } = req.body || {};
  const [rows] = await pool.query("SELECT * FROM users WHERE email = ?", [(email || "").toLowerCase()]);
  const u = rows[0];
  if (!u || !(await bcrypt.compare(password || "", u.password_hash))) {
    return res.status(401).json({ message: "이메일 또는 비밀번호가 맞지 않아요" });
  }
  const token = jwt.sign({ id: u.id, username: u.username, name: u.name }, JWT_SECRET, { expiresIn: "12h" });
  res.json({ token, username: u.username, name: u.name });
}));

/* ---------- 내 포트폴리오 관리 ---------- */
app.get("/api/me", auth, wrap(async (req, res) => {
  const [[u]] = await pool.query("SELECT id, email, username, name, headline, bio FROM users WHERE id = ?", [req.user.id]);
  if (!u) return res.status(404).json({ message: "계정을 찾을 수 없어요" });
  const [ps] = await pool.query("SELECT * FROM projects WHERE user_id = ? ORDER BY created_at DESC, id DESC", [u.id]);
  const [msgs] = await pool.query(
    "SELECT id, project_id, sender_name, sender_email, body, created_at FROM messages WHERE owner_id = ? ORDER BY id DESC LIMIT 50",
    [u.id]
  );
  res.json({
    user: u,
    projects: await Promise.all(ps.map(projectView)),
    messages: msgs,
    stats: await viewStats(u.username).catch((e) => { console.error("DynamoDB 조회 실패:", e.message); return null; }),
  });
}));

app.put("/api/me", auth, wrap(async (req, res) => {
  const { name, headline, bio } = req.body || {};
  if (!name) return res.status(400).json({ message: "이름을 입력해 주세요" });
  await pool.query("UPDATE users SET name = ?, headline = ?, bio = ? WHERE id = ?",
    [name.slice(0, 80), (headline || "").slice(0, 160), bio || "", req.user.id]);
  res.json({ ok: true });
}));

app.post("/api/projects", auth, upload.single("file"), wrap(async (req, res) => {
  const { title, description, tech, period } = req.body || {};
  const kind = req.body?.kind === "팀" ? "팀" : "개인";
  if (!title) return res.status(400).json({ message: "작품 제목을 입력해 주세요" });
  let key = null, type = null;
  if (req.file) {
    const ext = path.extname(req.file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, "") || "";
    key = `uploads/${req.user.id}/${crypto.randomUUID()}${ext}`;
    type = req.file.mimetype;
    await putFile(key, req.file.buffer, type);   // S3에 올리면 Lambda가 썸네일을 만든다
  }
  const [r] = await pool.query(
    "INSERT INTO projects (user_id, title, description, tech, period, file_key, file_type, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [req.user.id, title.slice(0, 160), description || "", (tech || "").slice(0, 255), (period || "").slice(0, 80), key, type, kind]
  );
  res.json({ id: r.insertId });
}));

app.delete("/api/projects/:id", auth, wrap(async (req, res) => {
  const [[p]] = await pool.query("SELECT * FROM projects WHERE id = ? AND user_id = ?", [req.params.id, req.user.id]);
  if (!p) return res.status(404).json({ message: "작품을 찾을 수 없어요" });
  await deleteFile(p.file_key).catch((e) => console.error("S3 삭제 실패:", e.message));
  await pool.query("DELETE FROM projects WHERE id = ?", [p.id]);
  res.json({ ok: true });
}));

/* ---------- 공개 포트폴리오 ---------- */
app.get("/api/users", wrap(async (_req, res) => {
  const [rows] = await pool.query(
    `SELECT u.username, u.name, u.headline, COUNT(p.id) AS projectCount
     FROM users u LEFT JOIN projects p ON p.user_id = u.id
     GROUP BY u.id ORDER BY u.id DESC LIMIT 30`
  );
  res.json(rows);
}));

app.get("/api/u/:username", wrap(async (req, res) => {
  const [[u]] = await pool.query("SELECT id, username, name, headline, bio FROM users WHERE username = ?", [req.params.username]);
  if (!u) return res.status(404).json({ message: "포트폴리오를 찾을 수 없어요" });
  const [ps] = await pool.query("SELECT * FROM projects WHERE user_id = ? ORDER BY created_at DESC, id DESC", [u.id]);
  recordView(u.username, req.query.project).catch((e) => console.error("DynamoDB 기록 실패:", e.message));
  res.json({
    user: { username: u.username, name: u.name, headline: u.headline, bio: u.bio },
    projects: await Promise.all(ps.map(projectView)),
    servedBy: INSTANCE_ID,
  });
}));

app.post("/api/u/:username/contact", wrap(async (req, res) => {
  const { name, email, body, projectId } = req.body || {};
  if (!name || !isEmail(email) || !body) return res.status(400).json({ message: "이름, 이메일, 내용을 모두 입력해 주세요" });
  const [[u]] = await pool.query("SELECT id, username FROM users WHERE username = ?", [req.params.username]);
  if (!u) return res.status(404).json({ message: "포트폴리오를 찾을 수 없어요" });
  let projectTitle = "";
  if (projectId) {
    const [[p]] = await pool.query("SELECT title FROM projects WHERE id = ? AND user_id = ?", [projectId, u.id]);
    projectTitle = p ? p.title : "";
  }
  await pool.query(
    "INSERT INTO messages (owner_id, project_id, sender_name, sender_email, body) VALUES (?, ?, ?, ?, ?)",
    [u.id, projectTitle ? Number(projectId) : null, name.slice(0, 80), email.slice(0, 255), body.slice(0, 2000)]
  );
  await notifyOwner(
    u.username,
    `[Folio] ${name.slice(0, 30)}님이 연락을 남겼어요`,
    [
      `${name} (${email}) 님이 포트폴리오를 보고 메시지를 남겼어요.`,
      projectTitle ? `관련 작품: ${projectTitle}` : "",
      "",
      body.slice(0, 2000),
      "",
      `— Folio (처리 서버: ${INSTANCE_ID})`,
    ].filter((l) => l !== null).join("\n")
  ).catch((e) => console.error("SNS 발송 실패:", e.message));
  res.json({ ok: true });
}));

/* ---------- 화면 파일 (S3 웹호스팅이 안 될 때를 대비해 서버도 같이 제공) ---------- */
app.use("/local-files", express.static(localDir));
app.use(express.static(path.join(__dirname, "..", "frontend")));

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError || /올릴 수 있어요/.test(err.message)) {
    return res.status(400).json({ message: err.code === "LIMIT_FILE_SIZE" ? "파일은 10MB까지예요" : err.message });
  }
  console.error(err);
  res.status(500).json({ message: "서버 오류가 났어요" });
});

async function start() {
  // RDS가 아직 준비 중일 수 있어서 몇 번 다시 시도
  for (let i = 1; ; i++) {
    try { await initDb(); await seedDemo().catch((e) => console.error("예시 데이터 실패:", e.message)); break; } catch (e) {
      console.error(`DB 연결 실패 (${i}회):`, e.message);
      if (i >= 30) process.exit(1);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  app.listen(PORT, () => console.log(`Folio 서버 실행: port ${PORT}, instance ${INSTANCE_ID}, aws=${JSON.stringify(awsStatus)}`));
}
start();
