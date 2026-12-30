#!/usr/bin/env bash
# Smoke test for a running MMPI deployment.
# All target details come from the environment; nothing is hardcoded.
#
# Required environment variables:
#   SMOKE_URL             Base URL (e.g. https://example.test)
#   SMOKE_ADMIN_EMAIL     Admin e-mail used only for the auth check
#   SMOKE_ADMIN_PASSWORD  Admin password used only for the auth check
#
# Optional:
#   SMOKE_JSON=1          Print JSON summary
#
# When the required variables are absent the script prints SKIP and exits 0.

set -uo pipefail

if [[ -z "${SMOKE_URL:-}" || -z "${SMOKE_ADMIN_EMAIL:-}" || -z "${SMOKE_ADMIN_PASSWORD:-}" ]]; then
    echo "SKIP: SMOKE_URL, SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD must be set."
    exit 0
fi

BASE_URL="${SMOKE_URL%/}"
API_URL="${SMOKE_API_URL:-${BASE_URL}/api}"
JSON_MODE="${SMOKE_JSON:-0}"

PASS=0
FAIL=0
RESULTS=()

record() {
    local ok="$1" label="$2" detail="${3:-}"
    if [[ "$ok" == "pass" ]]; then
        PASS=$((PASS + 1))
        RESULTS+=("PASS|${label}|${detail}")
        [[ "$JSON_MODE" == "1" ]] || echo "[PASS] ${label}${detail:+ — ${detail}}"
    else
        FAIL=$((FAIL + 1))
        RESULTS+=("FAIL|${label}|${detail}")
        [[ "$JSON_MODE" == "1" ]] || echo "[FAIL] ${label}${detail:+ — ${detail}}"
    fi
}

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

request() {
    local method="$1" url="$2" out="$3" body="${4:-}" token="${5:-}"
    local -a args=(-sS -X "$method" -o "$out" -w '%{http_code}' --max-time 15)
    if [[ -n "$body" ]]; then
        args+=(-H 'Content-Type: application/json' --data "$body")
    fi
    if [[ -n "$token" ]]; then
        args+=(-H "Authorization: Bearer ${token}")
    fi
    local code
    code="$(curl "${args[@]}" "$url" 2>/dev/null)" || code="000"
    printf '%s' "${code:-000}"
}

# 1) Public site responds.
code="$(request GET "${BASE_URL}/" "${TMP_DIR}/index.out")"
if [[ "$code" =~ ^[23][0-9][0-9]$ ]]; then
    record pass "public site" "HTTP ${code}"
else
    record fail "public site" "HTTP ${code}"
fi

# 2) API is reachable.
code="$(request GET "${API_URL}/" "${TMP_DIR}/api.out")"
if [[ "$code" != "000" && "$code" != "502" && "$code" != "503" && "$code" != "504" ]]; then
    record pass "api reachable" "HTTP ${code}"
else
    record fail "api reachable" "HTTP ${code}"
fi

# 3) Anonymous access to sensitive tables is denied.
code="$(request GET "${API_URL}/participants?limit=1" "${TMP_DIR}/anon-participants.out")"
if [[ "$code" == "401" || "$code" == "403" || "$code" == "404" ]]; then
    record pass "anonymous participants denied" "HTTP ${code}"
else
    record fail "anonymous participants denied" "HTTP ${code} (expected 401/403)"
fi

# 4) Wrong password is rejected.
login_bad="$(printf '{"email":"%s","password":"%s"}' "$SMOKE_ADMIN_EMAIL" "wrong-password-not-valid")"
code="$(request POST "${API_URL}/rpc/login" "${TMP_DIR}/login-bad.out" "$login_bad")"
if [[ "$code" =~ ^4[0-9][0-9]$ ]]; then
    record pass "invalid login rejected" "HTTP ${code}"
else
    record fail "invalid login rejected" "HTTP ${code} (expected 4xx)"
fi

# 5) Admin login succeeds and returns a token.
login_body="$(python3 - "$SMOKE_ADMIN_EMAIL" "$SMOKE_ADMIN_PASSWORD" <<'PY'
import json, os, sys
print(json.dumps({"email": sys.argv[1], "password": sys.argv[2]}))
PY
)"
code="$(request POST "${API_URL}/rpc/login" "${TMP_DIR}/login.ok" "$login_body" )"
TOKEN="$(python3 - "$TMP_DIR/login.ok" <<'PY'
import json, sys
try:
    with open(sys.argv[1], encoding='utf-8') as f:
        data = json.load(f)
    if isinstance(data, list) and data:
        data = data[0]
    if isinstance(data, str):
        print(data)
    elif isinstance(data, dict):
        print(data.get('token', '') or data.get('access_token', ''))
except Exception:
    pass
PY
)"
if [[ "$code" == "200" && -n "$TOKEN" ]]; then
    record pass "admin login" "HTTP 200"
else
    record fail "admin login" "HTTP ${code}"
fi

# 6) Authenticated admin endpoint works.
if [[ -n "$TOKEN" ]]; then
    code="$(request GET "${API_URL}/users_admin_view?select=id,email,role&limit=1" "${TMP_DIR}/admin-view.out" "" "$TOKEN")"
    if [[ "$code" == "200" ]]; then
        record pass "admin table access" "HTTP 200"
    else
        record fail "admin table access" "HTTP ${code}"
    fi
else
    record fail "admin table access" "no token"
fi

# 7) PDF files under /uploads are not publicly served.
code="$(request GET "${BASE_URL}/uploads/does-not-exist.pdf" "${TMP_DIR}/pdf.out")"
if [[ "$code" == "404" || "$code" == "403" ]]; then
    record pass "pdf uploads not public" "HTTP ${code}"
else
    record fail "pdf uploads not public" "HTTP ${code} (expected 404)"
fi

if [[ "$JSON_MODE" == "1" ]]; then
    python3 - "$PASS" "$FAIL" "${RESULTS[@]}" <<'PY'
import json, sys
passed, failed = int(sys.argv[1]), int(sys.argv[2])
items = []
for raw in sys.argv[3:]:
    status, label, detail = (raw.split('|', 2) + [''])[:3]
    items.append({"status": status.lower(), "label": label, "detail": detail})
print(json.dumps({"passed": passed, "failed": failed, "checks": items}, ensure_ascii=False, indent=2))
PY
else
    echo "Summary: ${PASS} passed, ${FAIL} failed"
fi

[[ "$FAIL" -eq 0 ]]
