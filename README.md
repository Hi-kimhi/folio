# Folio — AWS 포트폴리오 아카이빙 서비스

클라우드 컴퓨팅 개인 프로젝트. 작품(이미지·PDF)을 올리고 링크로 공유하는 포트폴리오 사이트를 AWS 12개 서비스로 배포합니다.

- `server/` Node.js(Express) API — RDS MySQL, S3, DynamoDB, SNS
- `frontend/` 정적 화면 (S3 웹호스팅)
- `lambda/` S3 업로드 시 썸네일 생성 Lambda
- `deploy.sh` AWS CLI로 VPC·RDS·S3·DynamoDB·SNS·Lambda·ALB·Auto Scaling 전체 배포 (us-east-1)
- `dist/` 의존성까지 묶은 배포용 zip

## 배포
```bash
curl -sL https://github.com/Hi-kimhi/folio/archive/refs/heads/main.tar.gz | tar xz && bash folio-main/deploy.sh
```
