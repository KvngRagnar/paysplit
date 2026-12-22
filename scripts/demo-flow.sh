#!/usr/bin/env bash
set -euo pipefail
set +x

BASE_URL=${BASE_URL:-http://localhost:3000}
EMAIL=${1:-demo3@example.com}
RUN_ID=${2:-$(date +%Y%m%d%H%M%S)}

if [[ -z ${DEMO_PASSWORD:-} ]]; then
  printf '%s\n' 'DEMO_PASSWORD is unset; set a throwaway password in this process environment.' >&2
  exit 1
fi

HTTP_STATUS=''
HTTP_BODY=''
ACCESS_TOKEN=''

json_string() {
  local value=${1//\\/\\\\}
  value=${value//\"/\\\"}
  value=${value//$'\n'/\\n}
  value=${value//$'\r'/\\r}
  value=${value//$'\t'/\\t}
  printf '%s' "$value"
}

request() {
  local name=$1
  local method=$2
  local path=$3
  local body=${4:-}
  local idempotency_key=${5:-}
  local raw
  local -a args

  args=(--silent --show-error --request "$method" "${BASE_URL%/}$path" --write-out $'\n%{http_code}')
  if [[ -n $ACCESS_TOKEN ]]; then
    args+=(--header "Authorization: Bearer $ACCESS_TOKEN")
  fi
  if [[ -n $body ]]; then
    args+=(--header 'Content-Type: application/json' --data-binary "$body")
  fi
  if [[ -n $idempotency_key ]]; then
    args+=(--header "Idempotency-Key: $idempotency_key")
  fi
  if ! raw=$(curl "${args[@]}" 2>/dev/null); then
    printf '%s: request failed (curl error)\n' "$name" >&2
    exit 1
  fi

  HTTP_STATUS=${raw##*$'\n'}
  HTTP_BODY=${raw%$'\n'*}
  printf '%s: HTTP %s\n' "$name" "$HTTP_STATUS"
}

require_status() {
  local expected=$1
  if [[ $HTTP_STATUS != "$expected" ]]; then
    printf '%s\n' 'Demo step failed; response body withheld.' >&2
    exit 1
  fi
}

extract_json_string() {
  local key=$1
  sed -n "s/.*\"${key}\":\"\([^\"]*\)\".*/\1/p" <<<"$HTTP_BODY"
}

password_json=$(json_string "$DEMO_PASSWORD")
email_json=$(json_string "$EMAIL")
request 'signup' POST /auth/signup "{\"email\":\"$email_json\",\"password\":\"$password_json\"}"
if [[ $HTTP_STATUS == 201 ]]; then
  ACCESS_TOKEN=$(extract_json_string accessToken)
elif [[ $HTTP_STATUS == 409 ]]; then
  request 'signin' POST /auth/signin "{\"email\":\"$email_json\",\"password\":\"$password_json\"}"
  require_status 200
  ACCESS_TOKEN=$(extract_json_string accessToken)
else
  printf '%s\n' 'Signup failed; response body withheld.' >&2
  exit 1
fi
if [[ -z $ACCESS_TOKEN ]]; then
  printf '%s\n' 'Authentication response did not contain an access token.' >&2
  exit 1
fi
unset password_json

request 'KYC NIN' POST /kyc/nin '{"nin":"12345678901"}'
require_status 200

FACE_IMAGE='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lV8AAAAASUVORK5CYII='
request 'KYC face' POST /kyc/face "{\"image\":\"$FACE_IMAGE\"}"
require_status 200
unset FACE_IMAGE

request 'create Mother beneficiary' POST /beneficiaries '{"name":"Mother","bankCode":"001","accountNumber":"0000000000"}'
require_status 201
MOTHER_ID=$(sed -n 's/.*"beneficiary":{"id":"\([^"]*\)".*/\1/p' <<<"$HTTP_BODY")
if [[ -z $MOTHER_ID ]]; then printf '%s\n' 'Mother beneficiary id missing; response body withheld.' >&2; exit 1; fi

request 'create Brother beneficiary' POST /beneficiaries '{"name":"Brother","bankCode":"001","accountNumber":"0000000000"}'
require_status 201
BROTHER_ID=$(sed -n 's/.*"beneficiary":{"id":"\([^"]*\)".*/\1/p' <<<"$HTTP_BODY")
if [[ -z $BROTHER_ID ]]; then printf '%s\n' 'Brother beneficiary id missing; response body withheld.' >&2; exit 1; fi

request 'create Mother fixed rule' POST /split-rules "{\"destinationType\":\"BENEFICIARY\",\"beneficiaryId\":\"$MOTHER_ID\",\"kind\":\"FIXED\",\"amount\":10000000,\"priority\":1,\"active\":true}"
require_status 201
request 'create Brother fixed rule' POST /split-rules "{\"destinationType\":\"BENEFICIARY\",\"beneficiaryId\":\"$BROTHER_ID\",\"kind\":\"FIXED\",\"amount\":5000000,\"priority\":2,\"active\":true}"
require_status 201
request 'create savings fixed rule' POST /split-rules '{"destinationType":"SAVINGS","kind":"FIXED","amount":20000000,"priority":3,"active":true}'
require_status 201
request 'create Mother percentage rule' POST /split-rules "{\"destinationType\":\"BENEFICIARY\",\"beneficiaryId\":\"$MOTHER_ID\",\"kind\":\"PERCENTAGE\",\"amount\":1000,\"priority\":4,\"active\":true}"
require_status 201

request 'provision collection account' POST /collection-account '{}'
require_status 201

PAYIN_REFERENCE="demo-payin-$RUN_ID"
request 'sandbox pay-in' POST /sandbox/pay-in "{\"amountKobo\":60000000,\"reference\":\"$PAYIN_REFERENCE\"}" "$PAYIN_REFERENCE"
if [[ $HTTP_STATUS != 202 ]]; then
  printf '%s\n' 'Sandbox pay-in failed; response body withheld.' >&2
  exit 1
fi

request 'wallet balances' GET /wallets
require_status 200
printf 'Wallets: %s\n' "$HTTP_BODY"
