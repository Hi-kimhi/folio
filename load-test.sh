#!/bin/bash
# Auto Scaling 시연용 CPU 부하 (EC2에 접속해서 실행)
#   켜기:  bash load-test.sh start
#   끄기:  bash load-test.sh stop
# 또는 한 줄로:  for i in $(seq 1 $(nproc)); do yes > /dev/null & done   /   killall yes
case "$1" in
  start) for i in $(seq 1 "$(nproc)"); do yes > /dev/null & done; echo "CPU 부하 시작 (코어 $(nproc)개)";;
  stop)  killall yes 2>/dev/null; echo "CPU 부하 중지";;
  *)     echo "사용법: bash load-test.sh start|stop";;
esac
