// S3 · DynamoDB · SNS 연결
// 환경변수가 비어 있으면 로컬 대체 동작을 한다 (개발·테스트용, 서버가 죽지 않게)
import fs from "node:fs/promises";
import path from "node:path";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { SNSClient, PublishCommand, SubscribeCommand } from "@aws-sdk/client-sns";

const REGION = process.env.AWS_REGION || "us-east-1";
const BUCKET = process.env.S3_BUCKET || "";
const VIEWS_TABLE = process.env.DDB_TABLE || "";
const TOPIC_ARN = process.env.SNS_TOPIC_ARN || "";
const LOCAL_DIR = path.resolve("uploads-local");
// true면 SNS·DynamoDB를 직접 부르지 않고 S3 events/ 에 기록 → Lambda(folio-events)가 처리
const VIA_S3 = process.env.EVENTS_VIA_S3 === "true" && !!BUCKET;

const s3 = new S3Client({ region: REGION });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
const sns = new SNSClient({ region: REGION });

export const awsStatus = { s3: !!BUCKET, dynamodb: !!VIEWS_TABLE, sns: !!TOPIC_ARN, eventsViaS3: VIA_S3 };

async function emit(type, data) {
  const key = `events/${type}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
  await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: JSON.stringify(data), ContentType: "application/json" }));
}

/* ---------------- S3: 작품 파일 ---------------- */
export async function putFile(key, buffer, contentType) {
  if (!BUCKET) {
    const p = path.join(LOCAL_DIR, key);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, buffer);
    return;
  }
  await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: buffer, ContentType: contentType }));
}

export async function deleteFile(key) {
  if (!key) return;
  if (!BUCKET) {
    await fs.rm(path.join(LOCAL_DIR, key), { force: true });
    return;
  }
  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
  // Lambda가 만든 썸네일도 같이 지움
  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: thumbKey(key) })).catch(() => {});
}

// Lambda가 uploads/... 를 받아 thumbs/....jpg 로 저장한다
export function thumbKey(key) {
  return key.replace(/^uploads\//, "thumbs/").replace(/\.[^.]+$/, "") + ".jpg";
}

// 버킷은 비공개로 두고, 1시간짜리 서명 URL로만 보여준다
export async function fileUrl(key) {
  if (!key) return null;
  if (!BUCKET) return `/local-files/${key}`;
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: key }), { expiresIn: 3600 });
}

export const localDir = LOCAL_DIR;

/* ---------------- DynamoDB: 방문 기록 ---------------- */
const memoryViews = [];

export async function recordView(owner, projectId) {
  const item = {
    owner,                                   // 파티션 키 (포트폴리오 주인 username)
    ts: `${new Date().toISOString()}#${Math.random().toString(36).slice(2, 8)}`, // 정렬 키
    projectId: projectId ? String(projectId) : "profile",
    instanceId: process.env.INSTANCE_ID || "",
  };
  if (VIA_S3) { await emit("view", item); return; }
  if (!VIEWS_TABLE) { memoryViews.push(item); return; }
  await ddb.send(new PutCommand({ TableName: VIEWS_TABLE, Item: item }));
}

// 최근 30일 방문 기록을 읽어 작품별로 센다
export async function viewStats(owner) {
  if (VIA_S3) {
    try {
      const obj = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: `stats/${owner}.json` }));
      return JSON.parse(await obj.Body.transformToString());
    } catch (e) {
      if (e.name === "NoSuchKey") return { total: 0, byProject: {}, recent: [] };
      throw e;
    }
  }
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  let items = [];
  if (!VIEWS_TABLE) {
    items = memoryViews.filter((v) => v.owner === owner && v.ts >= since);
  } else {
    let lastKey;
    do {
      const r = await ddb.send(new QueryCommand({
        TableName: VIEWS_TABLE,
        KeyConditionExpression: "#o = :o AND ts >= :s",
        ExpressionAttributeNames: { "#o": "owner" },
        ExpressionAttributeValues: { ":o": owner, ":s": since },
        ExclusiveStartKey: lastKey,
      }));
      items = items.concat(r.Items || []);
      lastKey = r.LastEvaluatedKey;
    } while (lastKey && items.length < 5000);
  }
  const byProject = {};
  for (const v of items) byProject[v.projectId] = (byProject[v.projectId] || 0) + 1;
  const recent = items.slice(-10).reverse().map((v) => ({ at: v.ts.split("#")[0], projectId: v.projectId }));
  return { total: items.length, byProject, recent };
}

/* ---------------- SNS: 연락 알림 메일 ---------------- */
// 가입할 때 주인 이메일을 토픽에 구독시키고, 필터 정책으로 "자기 앞으로 온 메시지만" 받게 한다
export async function subscribeOwner(email, username) {
  if (VIA_S3) { await emit("signup", { email, username }); return; }
  if (!TOPIC_ARN) { console.log(`[SNS 대체] ${email} 구독 (owner=${username})`); return; }
  await sns.send(new SubscribeCommand({
    TopicArn: TOPIC_ARN,
    Protocol: "email",
    Endpoint: email,
    Attributes: { FilterPolicy: JSON.stringify({ owner: [username] }) },
  }));
}

export async function notifyOwner(username, subject, text) {
  if (VIA_S3) { await emit("contact", { owner: username, subject, text }); return; }
  if (!TOPIC_ARN) { console.log(`[SNS 대체] to=${username} | ${subject}\n${text}`); return; }
  await sns.send(new PublishCommand({
    TopicArn: TOPIC_ARN,
    Subject: subject.slice(0, 99),
    Message: text,
    MessageAttributes: { owner: { DataType: "String", StringValue: username } },
  }));
}
