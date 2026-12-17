// 시연용 예시 사용자·작품 (가상 인물). 서버가 켜질 때 한 번만 넣는다.
// 끄려면 환경변수 SEED_DEMO=false
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import { pool } from "./db.js";
import { putFile } from "./aws.js";

const SEED_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "seed");

const DEMO = [
  {
    username: "seoyeon_ux", name: "이서연", headline: "사용자 경험을 그리는 시각디자인과 3학년",
    bio: "불편함을 발견하면 메모부터 하는 습관이 있어요. 학교 생활에서 마주치는 작은 문제를 디자인으로 풀고 있습니다.",
    projects: [
      { title: "캠퍼스 식단 앱 리디자인", kind: "개인", period: "2026.03 – 2026.06", tech: "Figma, 사용자 인터뷰, 프로토타이핑", file: "cover-meal.jpg",
        description: "학생 30명 인터뷰로 '오늘 뭐 먹지'를 3초 안에 결정하게 하는 것을 목표로 학식 앱을 다시 설계했어요.\n메뉴 카드, 혼잡도 표시, 알레르기 필터를 추가했습니다." },
      { title: "전시 포스터 시리즈", kind: "개인", period: "2026.09 – 2026.10", tech: "Illustrator, 타이포그래피", file: "cover-poster.jpg",
        description: "과 졸업 전시를 위한 포스터 3종. 원과 사각형만으로 '시작과 확장'을 표현했어요." },
    ],
  },
  {
    username: "junho_backend", name: "박준호", headline: "서버와 자동화를 좋아하는 컴퓨터공학과 4학년",
    bio: "반복되는 일은 코드로 바꿉니다. 공공데이터로 생활에 쓸모 있는 서비스를 만드는 중이에요.",
    projects: [
      { title: "실시간 버스 도착 알림 봇", kind: "개인", period: "2026.04 – 2026.05", tech: "Python, 공공데이터 API, Telegram", file: "cover-bus.jpg",
        description: "정류장 번호만 보내면 도착 예정 시간과 막차 정보를 알려주는 텔레그램 봇입니다. 현재 사용자 120명." },
      { title: "동아리 출석 관리 시스템", kind: "팀", period: "2025.09 – 2025.12", tech: "Spring Boot, MySQL, React", file: "cover-club.jpg",
        description: "4명이 함께 만든 동아리 출석·회비 관리 웹. 백엔드 API와 DB 설계를 맡았어요." },
    ],
  },
  {
    username: "minji_data", name: "최민지", headline: "숫자로 이야기하는 통계학과 3학년",
    bio: "데이터에서 사람들의 행동을 읽어내는 게 재밌어요.",
    projects: [
      { title: "따릉이 대여 수요 예측", kind: "팀", period: "2026.03 – 2026.06", tech: "Python, pandas, LightGBM", file: "cover-bike.jpg",
        description: "날씨·요일·시간대로 대여소별 수요를 예측해 재배치 시점을 제안했습니다. 팀 3명 중 모델링 담당." },
      { title: "학식 리뷰 감성 분석", kind: "개인", period: "2026.10 – 2026.11", tech: "Python, KoBERT, 크롤링", file: "cover-review.jpg",
        description: "학식 리뷰 2,400건을 긍정·부정으로 분류해 메뉴별 만족도를 비교했어요." },
    ],
  },
  {
    username: "woojin_games", name: "정우진", headline: "작은 게임을 끝까지 만드는 게임공학과 2학년",
    bio: "완성한 게임 개수를 늘리는 게 올해 목표입니다.",
    projects: [
      { title: "2D 플랫포머 게임 〈Lumen〉", kind: "팀", period: "2026.07 – 2026.08", tech: "Unity, C#", file: "cover-game.jpg",
        description: "빛을 모아 길을 여는 2D 플랫포머. 여름방학 게임잼에서 팀 3명이 만들었고, 레벨 디자인을 맡았어요." },
    ],
  },
];

export async function seedDemo() {
  if (process.env.SEED_DEMO === "false") return;
  // 사용자가 직접 올린 ASTRA 캡스톤은 팀 프로젝트로 표시
  await pool.query("UPDATE projects SET kind = '팀' WHERE title LIKE 'ASTRA%' AND kind <> '팀'");

  for (const u of DEMO) {
    const email = `${u.username}@demo.folio.example`;
    const hash = await bcrypt.hash(crypto.randomBytes(16).toString("hex"), 10); // 로그인 불가한 임의 비밀번호
    // 서버가 여러 대 동시에 켜져도 한 번만 들어가도록 INSERT IGNORE
    const [r] = await pool.query(
      "INSERT IGNORE INTO users (email, username, password_hash, name, headline, bio) VALUES (?, ?, ?, ?, ?, ?)",
      [email, u.username, hash, u.name, u.headline, u.bio]
    );
    if (!r.affectedRows) continue; // 이미 있음
    for (const p of u.projects) {
      const key = `uploads/${r.insertId}/${crypto.randomUUID()}.jpg`;
      await putFile(key, await fs.readFile(path.join(SEED_DIR, p.file)), "image/jpeg"); // S3 → Lambda 썸네일
      await pool.query(
        "INSERT INTO projects (user_id, title, description, tech, period, file_key, file_type, kind) VALUES (?, ?, ?, ?, ?, ?, 'image/jpeg', ?)",
        [r.insertId, p.title, p.description, p.tech, p.period, key, p.kind]
      );
    }
    console.log(`예시 사용자 추가: ${u.username}`);
  }
}
