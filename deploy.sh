#!/bin/bash
# Folio 전체 배포 스크립트 (AWS CloudShell, us-east-1)
# 여러 번 실행해도 됨: 이미 만든 것은 ~/folio-state.env 에 기록하고 건너뜀
set -uo pipefail
export AWS_DEFAULT_REGION=us-east-1 AWS_PAGER=""
cd "$(dirname "$0")"
SRC="$(pwd)"
STATE=~/folio-state.env
touch "$STATE"; source "$STATE"
save() { sed -i "/^$1=/d" "$STATE"; echo "$1='$2'" >> "$STATE"; eval "$1='$2'"; echo "  ✔ $1=$2"; }
step() { echo; echo "=== $* ==="; }
die() { echo "❌ $*"; exit 1; }

ACCT=$(aws sts get-caller-identity --query Account --output text) || die "AWS 자격 증명 확인 실패"
FILES_BUCKET="folio-files-$ACCT"; WEB_BUCKET="folio-web-$ACCT"
[ -n "${DB_PASS:-}" ] || save DB_PASS "$(openssl rand -hex 12)"
[ -n "${JWT_SECRET:-}" ] || save JWT_SECRET "$(openssl rand -hex 32)"

step "1. VPC · 서브넷 · 인터넷 게이트웨이"
if [ -z "${VPC:-}" ]; then
  save VPC "$(aws ec2 create-vpc --cidr-block 10.0.0.0/16 --tag-specifications 'ResourceType=vpc,Tags=[{Key=Name,Value=folio-vpc}]' --query Vpc.VpcId --output text)" || die vpc
  aws ec2 modify-vpc-attribute --vpc-id "$VPC" --enable-dns-hostnames '{"Value":true}'
fi
read -r AZ1 AZ2 _ <<< "$(aws ec2 describe-availability-zones --query 'AvailabilityZones[?State==`available`].ZoneName' --output text)"
mk_subnet() { # 변수명 cidr az 이름
  [ -n "${!1:-}" ] && return
  save "$1" "$(aws ec2 create-subnet --vpc-id "$VPC" --cidr-block "$2" --availability-zone "$3" --tag-specifications "ResourceType=subnet,Tags=[{Key=Name,Value=$4}]" --query Subnet.SubnetId --output text)" || die "subnet $4"
}
mk_subnet PUB_A 10.0.1.0/24 "$AZ1" folio-public-a
mk_subnet PUB_B 10.0.2.0/24 "$AZ2" folio-public-b
mk_subnet PRIV_A 10.0.11.0/24 "$AZ1" folio-private-a
mk_subnet PRIV_B 10.0.12.0/24 "$AZ2" folio-private-b
for s in "$PUB_A" "$PUB_B"; do aws ec2 modify-subnet-attribute --subnet-id "$s" --map-public-ip-on-launch; done
if [ -z "${IGW:-}" ]; then
  save IGW "$(aws ec2 create-internet-gateway --tag-specifications 'ResourceType=internet-gateway,Tags=[{Key=Name,Value=folio-igw}]' --query InternetGateway.InternetGatewayId --output text)"
  aws ec2 attach-internet-gateway --internet-gateway-id "$IGW" --vpc-id "$VPC"
fi
if [ -z "${RT_PUB:-}" ]; then
  save RT_PUB "$(aws ec2 create-route-table --vpc-id "$VPC" --tag-specifications 'ResourceType=route-table,Tags=[{Key=Name,Value=folio-public-rt}]' --query RouteTable.RouteTableId --output text)"
  aws ec2 create-route --route-table-id "$RT_PUB" --destination-cidr-block 0.0.0.0/0 --gateway-id "$IGW" > /dev/null
  aws ec2 associate-route-table --route-table-id "$RT_PUB" --subnet-id "$PUB_A" > /dev/null
  aws ec2 associate-route-table --route-table-id "$RT_PUB" --subnet-id "$PUB_B" > /dev/null
fi

step "2. 보안 그룹"
mk_sg() { [ -n "${!1:-}" ] && return; save "$1" "$(aws ec2 create-security-group --group-name "$2" --description "$3" --vpc-id "$VPC" --query GroupId --output text)" || die "sg $2"; }
mk_sg ALB_SG alb-sg "Folio ALB: HTTP from internet"
mk_sg WEB_SG web-sg "Folio EC2: HTTP from ALB, SSH from EC2 Instance Connect"
mk_sg DB_SG db-sg "Folio RDS: MySQL from web servers"
aws ec2 authorize-security-group-ingress --group-id "$ALB_SG" --protocol tcp --port 80 --cidr 0.0.0.0/0 > /dev/null 2>&1
aws ec2 authorize-security-group-ingress --group-id "$WEB_SG" --protocol tcp --port 80 --source-group "$ALB_SG" > /dev/null 2>&1
aws ec2 authorize-security-group-ingress --group-id "$WEB_SG" --protocol tcp --port 22 --cidr 18.206.107.24/29 > /dev/null 2>&1
aws ec2 authorize-security-group-ingress --group-id "$DB_SG" --protocol tcp --port 3306 --source-group "$WEB_SG" > /dev/null 2>&1
echo "  ✔ alb-sg(80←인터넷) → web-sg(80←ALB, 22←Instance Connect) → db-sg(3306←웹서버)"

step "3. RDS MySQL 생성 시작 (약 10분, 기다리는 동안 다음 단계 진행)"
if [ -z "${DB_STARTED:-}" ]; then
  aws rds create-db-subnet-group --db-subnet-group-name folio-db-subnets --db-subnet-group-description "Folio private subnets" --subnet-ids "$PRIV_A" "$PRIV_B" > /dev/null 2>&1
  aws rds create-db-instance --db-instance-identifier folio-db --engine mysql --db-instance-class db.t3.micro \
    --allocated-storage 20 --storage-type gp2 --master-username admin --master-user-password "$DB_PASS" \
    --vpc-security-group-ids "$DB_SG" --db-subnet-group-name folio-db-subnets --no-publicly-accessible \
    --backup-retention-period 0 --no-multi-az --availability-zone "$AZ1" > /dev/null || die "RDS 생성 실패"
  save DB_STARTED yes
fi

step "4. S3 파일 버킷 + 앱 업로드"
aws s3api head-bucket --bucket "$FILES_BUCKET" 2>/dev/null || aws s3api create-bucket --bucket "$FILES_BUCKET" > /dev/null || die "버킷 생성 실패"
echo "  ✔ s3://$FILES_BUCKET (비공개)"
aws s3 cp "$SRC/dist/folio-app.zip" "s3://$FILES_BUCKET/deploy/folio-app.zip" --quiet && echo "  ✔ deploy/folio-app.zip 업로드"

step "5. DynamoDB · SNS"
aws dynamodb describe-table --table-name folio-views > /dev/null 2>&1 || aws dynamodb create-table --table-name folio-views \
  --attribute-definitions AttributeName=owner,AttributeType=S AttributeName=ts,AttributeType=S \
  --key-schema AttributeName=owner,KeyType=HASH AttributeName=ts,KeyType=RANGE --billing-mode PAY_PER_REQUEST > /dev/null
echo "  ✔ DynamoDB folio-views"
save TOPIC_ARN "$(aws sns create-topic --name folio-contact --query TopicArn --output text)"

step "6. Lambda 썸네일 + S3 트리거"
# 이 계정에서 Lambda에 붙일 수 있는 역할을 찾아서 차례로 시도
LAMBDA_ROLES=$(aws iam list-roles --query 'Roles[?contains(to_string(AssumeRolePolicyDocument),`lambda.amazonaws.com`)].Arn' --output text 2>/dev/null)
LAMBDA_ROLES="$LAMBDA_ROLES arn:aws:iam::$ACCT:role/LabRole"
if ! aws lambda get-function --function-name folio-thumbnail > /dev/null 2>&1; then
  for R in $LAMBDA_ROLES; do
    echo "  역할 시도: $R"
    if aws lambda create-function --function-name folio-thumbnail --runtime nodejs20.x --role "$R" \
      --handler index.handler --zip-file "fileb://$SRC/dist/folio-thumbnail-lambda.zip" --timeout 30 --memory-size 512 > /dev/null 2>/tmp/lambda.err; then
      echo "  ✔ Lambda 역할: $R"; break
    fi
    grep -o 'not authorized[^.]*\|InvalidParameterValue[^.]*' /tmp/lambda.err | head -1
  done
fi
if aws lambda get-function --function-name folio-thumbnail > /dev/null 2>&1; then
  aws lambda wait function-active-v2 --function-name folio-thumbnail
  aws lambda add-permission --function-name folio-thumbnail --statement-id s3-invoke --action lambda:InvokeFunction \
    --principal s3.amazonaws.com --source-arn "arn:aws:s3:::$FILES_BUCKET" --source-account "$ACCT" > /dev/null 2>&1
  FN_ARN=$(aws lambda get-function --function-name folio-thumbnail --query Configuration.FunctionArn --output text)
  FN_ROLE=$(aws lambda get-function --function-name folio-thumbnail --query Configuration.Role --output text)
  echo "  Lambda 역할 권한: $(aws iam list-role-policies --role-name "${FN_ROLE##*/}" --query PolicyNames --output text 2>/dev/null)"
  if ! aws lambda get-function --function-name folio-events > /dev/null 2>&1; then
    aws lambda create-function --function-name folio-events --runtime nodejs20.x --role "$FN_ROLE" \
      --handler index.handler --zip-file "fileb://$SRC/dist/folio-events-lambda.zip" --timeout 30 --memory-size 256 \
      --environment "Variables={SNS_TOPIC_ARN=$TOPIC_ARN,DDB_TABLE=folio-views}" > /dev/null || die "folio-events 생성 실패"
    aws lambda wait function-active-v2 --function-name folio-events
  else
    aws lambda update-function-code --function-name folio-events --zip-file "fileb://$SRC/dist/folio-events-lambda.zip" > /dev/null
  fi
  aws lambda add-permission --function-name folio-events --statement-id s3-invoke --action lambda:InvokeFunction \
    --principal s3.amazonaws.com --source-arn "arn:aws:s3:::$FILES_BUCKET" --source-account "$ACCT" > /dev/null 2>&1
  # 샌드박스 역할에 권한을 못 붙이므로, 테이블·토픽 쪽 리소스 정책으로 이 Lambda만 허용 (최소 권한)
  T_ARN="arn:aws:dynamodb:us-east-1:$ACCT:table/folio-views"
  aws dynamodb put-resource-policy --resource-arn "$T_ARN" --policy "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":{\"AWS\":\"$FN_ROLE\"},\"Action\":[\"dynamodb:PutItem\",\"dynamodb:Query\"],\"Resource\":\"$T_ARN\"}]}" > /dev/null && echo "  ✔ DynamoDB 리소스 정책"
  aws sns set-topic-attributes --topic-arn "$TOPIC_ARN" --attribute-name Policy --attribute-value "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":{\"AWS\":\"$FN_ROLE\"},\"Action\":[\"SNS:Publish\",\"SNS:Subscribe\"],\"Resource\":\"$TOPIC_ARN\"}]}" && echo "  ✔ SNS 토픽 정책"
  EV_ARN=$(aws lambda get-function --function-name folio-events --query Configuration.FunctionArn --output text)
  aws s3api put-bucket-notification-configuration --bucket "$FILES_BUCKET" --notification-configuration \
    "{\"LambdaFunctionConfigurations\":[{\"LambdaFunctionArn\":\"$FN_ARN\",\"Events\":[\"s3:ObjectCreated:*\"],\"Filter\":{\"Key\":{\"FilterRules\":[{\"Name\":\"prefix\",\"Value\":\"uploads/\"}]}}},{\"LambdaFunctionArn\":\"$EV_ARN\",\"Events\":[\"s3:ObjectCreated:*\"],\"Filter\":{\"Key\":{\"FilterRules\":[{\"Name\":\"prefix\",\"Value\":\"events/\"}]}}}]}" \
    && echo "  ✔ S3 uploads/ → folio-thumbnail, events/ → folio-events"
else
  echo "  ⚠ 이 샌드박스에서는 Lambda에 붙일 역할이 없어 건너뜀 (나머지는 계속 진행)"
fi

step "7. 대상 그룹 + ALB"
[ -n "${TG_ARN:-}" ] || save TG_ARN "$(aws elbv2 create-target-group --name folio-tg --protocol HTTP --port 80 --vpc-id "$VPC" --target-type instance \
  --health-check-path /health --health-check-interval-seconds 15 --healthy-threshold-count 2 --query 'TargetGroups[0].TargetGroupArn' --output text)"
if [ -z "${ALB_ARN:-}" ]; then
  save ALB_ARN "$(aws elbv2 create-load-balancer --name folio-alb --subnets "$PUB_A" "$PUB_B" --security-groups "$ALB_SG" --query 'LoadBalancers[0].LoadBalancerArn' --output text)" || die ALB
  aws elbv2 create-listener --load-balancer-arn "$ALB_ARN" --protocol HTTP --port 80 --default-actions "Type=forward,TargetGroupArn=$TG_ARN" > /dev/null
fi
save ALB_DNS "$(aws elbv2 describe-load-balancers --load-balancer-arns "$ALB_ARN" --query 'LoadBalancers[0].DNSName' --output text)"

step "8. S3 정적 웹사이트 (화면)"
aws s3api head-bucket --bucket "$WEB_BUCKET" 2>/dev/null || aws s3api create-bucket --bucket "$WEB_BUCKET" > /dev/null
aws s3api put-public-access-block --bucket "$WEB_BUCKET" --public-access-block-configuration BlockPublicAcls=false,IgnorePublicAcls=false,BlockPublicPolicy=false,RestrictPublicBuckets=false
aws s3api put-bucket-website --bucket "$WEB_BUCKET" --website-configuration '{"IndexDocument":{"Suffix":"index.html"}}'
aws s3api put-bucket-policy --bucket "$WEB_BUCKET" --policy "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":\"*\",\"Action\":\"s3:GetObject\",\"Resource\":\"arn:aws:s3:::$WEB_BUCKET/*\"}]}" \
  || echo "  ⚠ 공개 정책이 막혔어요. 화면은 ALB 주소로도 열려요"
mkdir -p "$SRC/web" && cp "$SRC/frontend/"* "$SRC/web/"
echo "window.API_BASE = \"http://$ALB_DNS\";" > "$SRC/web/config.js"
aws s3 sync "$SRC/web" "s3://$WEB_BUCKET" --quiet --cache-control "no-cache" && echo "  ✔ 화면 업로드"
save WEB_URL "http://$WEB_BUCKET.s3-website-us-east-1.amazonaws.com"

step "9. RDS 준비 기다리기"
echo "  (RDS는 보통 5~10분 걸려요)"
aws rds wait db-instance-available --db-instance-identifier folio-db || aws rds wait db-instance-available --db-instance-identifier folio-db || die "RDS 대기 시간 초과: 이 스크립트를 다시 실행하세요"
save DB_HOST "$(aws rds describe-db-instances --db-instance-identifier folio-db --query 'DBInstances[0].Endpoint.Address' --output text)"

step "10. 시작 템플릿 (User Data 자동 설치)"
AMI=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64 --query Parameter.Value --output text 2>/dev/null)
[ -n "$AMI" ] || AMI=$(aws ec2 describe-images --owners amazon --filters 'Name=name,Values=al2023-ami-2023*-x86_64' 'Name=state,Values=available' --query 'sort_by(Images,&CreationDate)[-1].ImageId' --output text)
echo "  AMI: $AMI"
cat > "$SRC/user-data.sh" <<EOF
#!/bin/bash
exec > >(tee /var/log/folio-userdata.log > /dev/console) 2>&1
set -x
dnf install -y unzip
dnf install -y nodejs20 || dnf install -y nodejs
NODE_BIN="\$(command -v node-20 || command -v node)"
TOKEN=\$(curl -sX PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 300")
INSTANCE_ID=\$(curl -s -H "X-aws-ec2-metadata-token: \$TOKEN" http://169.254.169.254/latest/meta-data/instance-id)
mkdir -p /opt/folio && cd /opt/folio
aws s3 cp s3://$FILES_BUCKET/deploy/folio-app.zip /tmp/folio-app.zip --region us-east-1 || curl -sL -o /tmp/folio-app.zip https://github.com/Hi-kimhi/folio/raw/main/dist/folio-app.zip
unzip -q -o /tmp/folio-app.zip -d /opt/folio
cat > /etc/folio.env <<ENV
PORT=80
AWS_REGION=us-east-1
INSTANCE_ID=\$INSTANCE_ID
DB_HOST=$DB_HOST
DB_USER=admin
DB_PASSWORD=$DB_PASS
DB_NAME=folio
S3_BUCKET=$FILES_BUCKET
DDB_TABLE=folio-views
SNS_TOPIC_ARN=$TOPIC_ARN
JWT_SECRET=$JWT_SECRET
EVENTS_VIA_S3=true
ENV
chmod 600 /etc/folio.env
cat > /etc/systemd/system/folio.service <<UNIT
[Unit]
Description=Folio portfolio server
After=network-online.target
Wants=network-online.target
[Service]
EnvironmentFile=/etc/folio.env
WorkingDirectory=/opt/folio/server
ExecStart=\$NODE_BIN app.js
Restart=always
RestartSec=3
StandardOutput=journal+console
StandardError=journal+console
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now folio
EOF
TRY_TYPES="${INSTANCE_TYPE:-t3.small} t3.micro t2.micro t2.small"
PROFILES="LabInstanceProfile $(aws iam list-instance-profiles --query 'InstanceProfiles[].InstanceProfileName' --output text 2>/dev/null)"
dry() { local out; out=$(aws ec2 run-instances --dry-run --image-id "$AMI" --instance-type "$1" --subnet-id "$PUB_A" ${2:+--iam-instance-profile Name=$2} 2>&1); [[ "$out" == *DryRunOperation* ]]; }
PICK_TYPE=""; for T in $TRY_TYPES; do dry "$T" && { PICK_TYPE=$T; break; }; done
[ -n "$PICK_TYPE" ] || die "이 샌드박스에서 실행 가능한 EC2 유형을 찾지 못함"
PICK_PROFILE=""; for P in $PROFILES; do dry "$PICK_TYPE" "$P" && { PICK_PROFILE=$P; break; }; done
echo "  사용 가능한 프로파일 후보: $PROFILES"
echo "  EC2 유형: $PICK_TYPE / 인스턴스 프로파일: ${PICK_PROFILE:-없음}"
[ -n "$PICK_PROFILE" ] && PROFILE_JSON="\"IamInstanceProfile\":{\"Name\":\"$PICK_PROFILE\"}," || PROFILE_JSON=""
KEY_JSON=""
aws ec2 describe-key-pairs --key-names vockey > /dev/null 2>&1 && KEY_JSON='"KeyName":"vockey",'
UD=$(base64 -w0 "$SRC/user-data.sh")
LT_DATA="{\"ImageId\":\"$AMI\",\"InstanceType\":\"$PICK_TYPE\",$KEY_JSON$PROFILE_JSON\"SecurityGroupIds\":[\"$WEB_SG\"],\"UserData\":\"$UD\",\"TagSpecifications\":[{\"ResourceType\":\"instance\",\"Tags\":[{\"Key\":\"Name\",\"Value\":\"folio-web\"}]}]}"
if aws ec2 describe-launch-templates --launch-template-names folio-lt > /dev/null 2>&1; then
  aws ec2 create-launch-template-version --launch-template-name folio-lt --launch-template-data "$LT_DATA" > /dev/null || die "시작 템플릿 버전 생성 실패"
else
  aws ec2 create-launch-template --launch-template-name folio-lt --launch-template-data "$LT_DATA" > /dev/null || die "시작 템플릿 생성 실패"
fi
echo "  ✔ folio-lt ($PICK_TYPE, ${PICK_PROFILE:-프로파일 없음})"

step "11. Auto Scaling 그룹 + CPU 40% 대상 추적"
if ! aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names folio-asg --query 'AutoScalingGroups[0].AutoScalingGroupName' --output text | grep -q folio-asg; then
  aws autoscaling create-auto-scaling-group --auto-scaling-group-name folio-asg \
    --launch-template 'LaunchTemplateName=folio-lt,Version=$Latest' --min-size 2 --max-size 4 --desired-capacity 2 \
    --vpc-zone-identifier "$PUB_A,$PUB_B" --target-group-arns "$TG_ARN" --health-check-type ELB --health-check-grace-period 300 \
    --tags Key=Name,Value=folio-web,PropagateAtLaunch=true || die "ASG 생성 실패"
else
  # 샌드박스는 Instance Refresh가 막혀 있어서, 기존 서버를 종료해 새 시작 템플릿으로 다시 띄움
  OLD=$(aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names folio-asg --query 'AutoScalingGroups[0].Instances[].InstanceId' --output text)
  [ -n "$OLD" ] && aws ec2 terminate-instances --instance-ids $OLD > /dev/null && echo "  ✔ 기존 서버 종료 → 새 버전으로 자동 교체 ($OLD)"
fi
aws autoscaling put-scaling-policy --auto-scaling-group-name folio-asg --policy-name folio-cpu40 --policy-type TargetTrackingScaling \
  --estimated-instance-warmup 60 \
  --target-tracking-configuration '{"PredefinedMetricSpecification":{"PredefinedMetricType":"ASGAverageCPUUtilization"},"TargetValue":40.0}' > /dev/null && echo "  ✔ folio-asg 2~4대, CPU 40%"

echo
echo "=========================================="
echo " 배포 완료! EC2가 켜지고 앱이 뜰 때까지 3~5분 기다리세요"
echo " 사이트(S3):  $WEB_URL"
echo " ALB:        http://$ALB_DNS"
echo " whoami:     http://$ALB_DNS/api/whoami"
echo "=========================================="
