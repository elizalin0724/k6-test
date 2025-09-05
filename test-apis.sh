#!/bin/bash
# test-apis.sh
# 測試 stage 環境五隻 API，回應裡的 "code" 顯示粗體紅色，超過 500 字的回應會省略

BASE_URL="https://yds-stage.beseye.com"
AUTH="Authorization: eyJhbGciOiJIUzI1NiJ9.eyJzZWxsZXJJZCI6NzMsInVzZXJOYW1lIjoiYWRtaW4iLCJ0eXBlIjoid2ViIiwiZXhwIjoxNzU4MzMzNDgwLCJ1c2VySWQiOi0xLCJhY2NvdW50IjoiYWRtaW4ifQ.1lFARTkDLUUCXUcB3xjGmw4jOiNmRE1TydJPV0cC0_c"

BOLD_RED=$'\033[1;31m'
RESET=$'\033[0m'

pretty_response() {
  # 把 "code" 變成粗體紅色
  response=$(sed "s/\"code\"/${BOLD_RED}\"code\"${RESET}/g")
  # 如果字數超過 500 就截斷
  if [ ${#response} -gt 500 ]; then
    echo "${response:0:500}... (省略)"
  else
    echo "$response"
  fi
}

echo "===> 測試 getStations"
curl -s -w "\nHTTP ${BOLD_RED}code${RESET} %{http_code}\n\n" -X POST "$BASE_URL/api/operation-service/monitor/getStations" \
  -H "Content-Type: application/json" \
  -H "$AUTH" \
  -d '{"areaIds":[],"keyword":"","sellerId":73,"current":1,"pageSize":10}' | pretty_response

echo "===> 測試 getStationPage"
curl -s -w "\nHTTP ${BOLD_RED}code${RESET} %{http_code}\n\n" -X POST "$BASE_URL/api/api-service/api/stationPage/getStationPage" \
  -H "Content-Type: application/json" \
  -H "$AUTH" \
  -d '{"sellerNo":"SC","areaId":331,"latitude":25.105870870527987,"longitude":121.52376976426561,"keyword":"","pageSize":10,"current":1,"sortMode":0}' | pretty_response

echo "===> 測試 exportFinancialStatement"
curl -s -w "\nHTTP ${BOLD_RED}code${RESET} %{http_code}\n\n" -X POST "$BASE_URL/api/report-service/financialReconciliation/exportFinancialStatement" \
  -H "Content-Type: application/json" \
  -H "$AUTH" \
  -d '{"reconciliationStatusList":null,"invoiceModificationNotificationStatusList":null,"timeS":1748707200000,"timeE":1753977599999}' | pretty_response

echo "===> 測試 getSellerUtilization"
curl -s -w "\nHTTP ${BOLD_RED}code${RESET} %{http_code}\n\n" -X POST "$BASE_URL/api/statistics-service/operationView/getSellerUtilization" \
  -H "Content-Type: application/json" \
  -H "$AUTH" \
  -d '{"sellerId":73,"timeSharing":"TODAY"}' | pretty_response

echo "===> 測試 getSellerEquipmentServiceStatusRate"
curl -s -w "\nHTTP ${BOLD_RED}code${RESET} %{http_code}\n\n" -X POST "$BASE_URL/api/statistics-service/operationView/getSellerEquipmentServiceStatusRate" \
  -H "Content-Type: application/json" \
  -H "$AUTH" \
  -d '{"sellerId":73,"timeSharing":"TODAY"}' | pretty_response
