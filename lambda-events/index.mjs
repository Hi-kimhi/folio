// S3 events/ 에 쌓인 이벤트를 받아 SNS · DynamoDB 로 전달하는 Lambda
//   events/signup/*.json  → SNS 구독 (주인 이메일, owner 필터 정책)
//   events/contact/*.json → SNS 발행 (주인에게 메일)
//   events/view/*.json    → DynamoDB 방문 기록 저장 + stats/<owner>.json 집계
import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { SNSClient, PublishCommand, SubscribeCommand } from "@aws-sdk/client-sns";

const s3 = new S3Client({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sns = new SNSClient({});
const TOPIC = process.env.SNS_TOPIC_ARN;
const TABLE = process.env.DDB_TABLE || "folio-views";

async function readJson(bucket, key) {
  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return JSON.parse(await obj.Body.transformToString());
}

async function refreshStats(bucket, owner) {
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  let items = [], lastKey;
  do {
    const r = await ddb.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "#o = :o AND ts >= :s",
      ExpressionAttributeNames: { "#o": "owner" },
      ExpressionAttributeValues: { ":o": owner, ":s": since },
      ExclusiveStartKey: lastKey,
    }));
    items = items.concat(r.Items || []);
    lastKey = r.LastEvaluatedKey;
  } while (lastKey && items.length < 5000);
  const byProject = {};
  for (const v of items) byProject[v.projectId] = (byProject[v.projectId] || 0) + 1;
  const recent = items.slice(-10).reverse().map((v) => ({ at: v.ts.split("#")[0], projectId: v.projectId }));
  await s3.send(new PutObjectCommand({
    Bucket: bucket, Key: `stats/${owner}.json`, ContentType: "application/json",
    Body: JSON.stringify({ total: items.length, byProject, recent, updatedAt: new Date().toISOString() }),
  }));
}

export const handler = async (event) => {
  for (const rec of event.Records || []) {
    const bucket = rec.s3.bucket.name;
    const key = decodeURIComponent(rec.s3.object.key.replace(/\+/g, " "));
    const type = key.split("/")[1];
    try {
      const e = await readJson(bucket, key);
      if (type === "signup") {
        await sns.send(new SubscribeCommand({
          TopicArn: TOPIC, Protocol: "email", Endpoint: e.email,
          Attributes: { FilterPolicy: JSON.stringify({ owner: [e.username] }) },
        }));
        console.log(`SNS 구독 요청: owner=${e.username}`);
      } else if (type === "contact") {
        await sns.send(new PublishCommand({
          TopicArn: TOPIC, Subject: String(e.subject).slice(0, 99), Message: e.text,
          MessageAttributes: { owner: { DataType: "String", StringValue: e.owner } },
        }));
        console.log(`SNS 발행: owner=${e.owner}`);
      } else if (type === "view") {
        await ddb.send(new PutCommand({ TableName: TABLE, Item: e }));
        await refreshStats(bucket, e.owner);
        console.log(`방문 기록: owner=${e.owner} project=${e.projectId}`);
      } else {
        console.log("알 수 없는 이벤트:", key);
      }
      // 처리한 이벤트 파일은 지움 (개인정보가 버킷에 남지 않게)
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(() => {});
    } catch (err) {
      console.error(`처리 실패 ${key}:`, err.name, err.message);
    }
  }
  return { ok: true };
};
