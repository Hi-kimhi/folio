// S3 uploads/ 에 이미지가 올라오면 400px 썸네일을 thumbs/ 에 만든다
// 트리거: S3 버킷 이벤트 (모든 객체 생성, 접두사 uploads/)
import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { Jimp } from "jimp";

const s3 = new S3Client({});
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

export const handler = async (event) => {
  for (const rec of event.Records || []) {
    const bucket = rec.s3.bucket.name;
    const key = decodeURIComponent(rec.s3.object.key.replace(/\+/g, " "));
    if (!key.startsWith("uploads/") || !IMAGE.test(key)) {
      console.log("건너뜀:", key);
      continue;
    }
    const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const input = Buffer.from(await obj.Body.transformToByteArray());
    const img = await Jimp.read(input);
    img.scaleToFit({ w: 400, h: 400 });
    const out = await img.getBuffer("image/jpeg", { quality: 80 });
    const thumbKey = key.replace(/^uploads\//, "thumbs/").replace(/\.[^.]+$/, "") + ".jpg";
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: thumbKey, Body: out, ContentType: "image/jpeg" }));
    console.log(`썸네일 생성: ${key} (${input.length}B) → ${thumbKey} (${out.length}B)`);
  }
  return { ok: true };
};
