// RDS(MySQL) 연결과 테이블 자동 생성
import mysql from "mysql2/promise";

// RDS MySQL 8.4는 암호화 연결만 허용 → SSL 사용 (DB_SSL=false 로 끌 수 있음)
const ssl = process.env.DB_SSL === "false" ? undefined : { rejectUnauthorized: false };

export const pool = mysql.createPool({
  ssl,
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "admin",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "folio",
  waitForConnections: true,
  connectionLimit: 10,
  charset: "utf8mb4",
});

// 서버가 켜질 때 DB와 테이블이 없으면 만든다 (여러 EC2가 동시에 실행해도 안전)
export async function initDb() {
  const name = process.env.DB_NAME || "folio";
  const boot = await mysql.createConnection({
    ssl,
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "admin",
    password: process.env.DB_PASSWORD || "",
  });
  await boot.query(
    `CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  await boot.end();

  await pool.query(`CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) NOT NULL UNIQUE,
    username VARCHAR(40) NOT NULL UNIQUE,
    password_hash VARCHAR(100) NOT NULL,
    name VARCHAR(80) NOT NULL,
    headline VARCHAR(160) DEFAULT '',
    bio TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS projects (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    title VARCHAR(160) NOT NULL,
    description TEXT,
    tech VARCHAR(255) DEFAULT '',
    period VARCHAR(80) DEFAULT '',
    file_key VARCHAR(255),
    file_type VARCHAR(100),
    kind VARCHAR(10) DEFAULT '개인',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  // 예전 테이블에 kind(개인/팀) 컬럼이 없으면 추가
  try { await pool.query("ALTER TABLE projects ADD COLUMN kind VARCHAR(10) DEFAULT '개인'"); }
  catch (e) { if (e.code !== "ER_DUP_FIELDNAME") throw e; }
  await pool.query(`CREATE TABLE IF NOT EXISTS messages (
    id INT AUTO_INCREMENT PRIMARY KEY,
    owner_id INT NOT NULL,
    project_id INT NULL,
    sender_name VARCHAR(80) NOT NULL,
    sender_email VARCHAR(255) NOT NULL,
    body TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
}
