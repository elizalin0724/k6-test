#!/bin/bash
# test-apis.sh
# 測試 stage 環境五隻 API，回應裡的 "code" 顯示粗體紅色，超過 500 字的回應會省略

BASE_URL="https://yds-dev.beseye.com"
AUTH="Authorization: eyJhbGciOiJIUzI1NiJ9.eyJzZWxsZXJJZCI6NDUsInVzZXJOYW1lIjoiYWRtaW4iLCJ0eXBlIjoid2ViIiwiZXhwIjoxNzU5NDYwODIzLCJ1c2VySWQiOi0xLCJhY2NvdW50IjoiYWRtaW4ifQ.U-GFiVnTrqvSgHHuUGmCYlCbG9JPfmoHQTWyXoMteiY"

BOLD_RED=$'\033[1;31m'
BOLD_GREEN=$'\033[1;32m'
BOLD_YELLOW=$'\033[1;33m'
RESET=$'\033[0m'

# 將 stdin 的 JSON 做簡易著色與截斷
pretty_response() {
  # 1) 高亮 "code"
  # 2) 高亮 "status" 的幾個常見值（給 reportJob 顯示用）
  response=$(sed \
    -e "s/\"code\"/${BOLD_RED}\"code\"${RESET}/g" \
    -e "s/\"status\":\"SUCCEEDED\"/\"status\":\"${BOLD_GREEN}SUCCEEDED${RESET}\"/g" \
    -e "s/\"status\":\"RUNNING\"/\"status\":\"${BOLD_YELLOW}RUNNING${RESET}\"/g" \
    -e "s/\"status\":\"PENDING\"/\"status\":\"${BOLD_YELLOW}PENDING${RESET}\"/g" \
    -e "s/\"status\":\"FAILED\"/\"status\":\"${BOLD_RED}FAILED${RESET}\"/g" \
  )

  # 如果字數超過 500 就截斷
  if [ ${#response} -gt 500 ]; then
    echo "${response:0:500}... (省略)"
  else
    echo "$response"
  fi
}

# 小工具：取 JSON 欄位（優先用 jq，否則用 sed 很陽春地抓）
get_json_field() {
  local key="$1"
  if command -v jq >/dev/null 2>&1; then
    jq -r --arg k "$key" '.[$k] // empty'
  else
    # 簡單抓 "key":"xxx" 的值（不支援巢狀），只夠我們取 jobId/status 用
    sed -n "s/.*\"$key\":\"\\([^\"]*\\)\".*/\\1/p"
  fi
}

echo "===> 測試 getStations"
curl -s -w "\nHTTP ${BOLD_RED}code${RESET} %{http_code}\n\n" -X POST "$BASE_URL/api/operation-service/monitor/getStations" \
  -H "Content-Type: application/json" \
  -H "$AUTH" \
  -H "Accept: application/json" \
  -H "Accept-Language: zh-TW" \
  -d '{"areaIds":[],"keyword":"","sellerId":73,"current":1,"pageSize":10}' | pretty_response
echo

echo "===> 測試 getStationPage"
curl -s -w "\nHTTP ${BOLD_RED}code${RESET} %{http_code}\n\n" -X POST "$BASE_URL/api/api-service/api/stationPage/getStationPage" \
  -H "Content-Type: application/json" \
  -H "$AUTH" \
  -H "Accept: application/json" \
  -H "Accept-Language: zh-TW" \
  -d '{"sellerNo":"SC","areaId":331,"latitude":25.105870870527987,"longitude":121.52376976426561,"keyword":"","pageSize":10,"current":1,"sortMode":0}' | pretty_response
echo

echo "===> 測試 getSellerUtilization"
curl -s -w "\nHTTP ${BOLD_RED}code${RESET} %{http_code}\n\n" -X POST "$BASE_URL/api/statistics-service/operationView/getSellerUtilization" \
  -H "Content-Type: application/json" \
  -H "$AUTH" \
  -H "Accept: application/json" \
  -H "Accept-Language: zh-TW" \
  -d '{"sellerId":73,"timeSharing":"TODAY"}' | pretty_response
echo

echo "===> 測試 getSellerEquipmentServiceStatusRate"
curl -s -w "\nHTTP ${BOLD_RED}code${RESET} %{http_code}\n\n" -X POST "$BASE_URL/api/statistics-service/operationView/getSellerEquipmentServiceStatusRate" \
  -H "Content-Type: application/json" \
  -H "$AUTH" \
  -H "Accept: application/json" \
  -H "Accept-Language: zh-TW" \
  -d '{"sellerId":73,"timeSharing":"TODAY"}' | pretty_response
echo

echo "===> 測試 submitReportJob"
SUBMIT_BODY='{
  "type": "FINANCIAL_STATEMENT",
  "requestParams": {
    "reconciliationStatusList": null,
    "invoiceModificationNotificationStatusList": null
  },
  "force": false
}'

# 我們這裡需要抓 jobId，改用 -w 合併 http_code 再拆開
_submit=$(curl -s -w "\n%{http_code}" -X POST "$BASE_URL/api/report-service/financialReconciliation/submitReportJob" \
  -H "Content-Type: application/json" \
  -H "$AUTH" \
  -H "Accept: application/json" \
  -H "Accept-Language: zh-TW" \
  -d "$SUBMIT_BODY")

SUBMIT_CODE="${_submit##*$'\n'}"
SUBMIT_JSON="${_submit%$'\n'*}"

echo "$SUBMIT_JSON" | pretty_response
echo -e "HTTP ${BOLD_RED}code${RESET} $SUBMIT_CODE\n"

JOB_ID="$(echo "$SUBMIT_JSON" | get_json_field jobId)"
if [ -n "$JOB_ID" ]; then
  echo "取得 jobId：$JOB_ID"
else
  echo "未取得 jobId（可手動設 JOB_ID 環境變數後重試 getReportJob）"
fi
echo

# ===== 新增：getReportJob（用上一段取得的 jobId；若沒有就略過）=====
if [ -n "$JOB_ID" ]; then
  echo "===> 測試 getReportJob (jobId=$JOB_ID)"
  _get=$(curl -s -w "\n%{http_code}" -X GET "$BASE_URL/api/report-service/financialReconciliation/reportJobs/$JOB_ID" \
    -H "Accept: application/json" \
    -H "$AUTH" \
    -H "Accept-Language: zh-TW")

  GET_CODE="${_get##*$'\n'}"
  GET_JSON="${_get%$'\n'*}"

  echo "$GET_JSON" | pretty_response
  echo -e "HTTP ${BOLD_RED}code${RESET} $GET_CODE\n"
  echo
else
  echo "略過 getReportJob：沒有可用的 jobId"
  echo
fi
