#!/usr/bin/env bash
# Only run local images. No host mounts, external networks or forwarded credentials.
set -euo pipefail
opts=(--rm --pull=never --platform linux/amd64 --network none --read-only --tmpfs /tmp:rw,nosuid,size=64m)
api_image=sales-manager-api:day23
if [[ $# == 1 && $1 == --api-fix ]]; then
  api_image=sales-manager-api:day23-fix
elif [[ $# != 0 ]]; then
  echo 'Usage: bash scripts/verify_day23_images.sh [--api-fix]' >&2
  exit 2
fi
source_digest=$(python3 - <<'PY'
import hashlib
from pathlib import Path
root = Path("apps/api/src/sales_manager_api")
print(hashlib.sha256(b"".join(p.read_bytes() for p in sorted(root.glob("*.py")))).hexdigest())
PY
)
docker run "${opts[@]}" -i --entrypoint /var/lang/bin/python3.14 "$api_image" - "$source_digest" <<'PY'
import hashlib
import os
import sys
from pathlib import Path
from sales_manager_api.lambda_handler import Mangum, create_app, handler
from sales_manager_api.settings import Settings
root = Path("/var/task/sales_manager_api")
assert hashlib.sha256(b"".join(p.read_bytes() for p in sorted(root.glob("*.py")))).hexdigest() == sys.argv[1], "API source mismatch"
settings = Settings(APP_ENV="aws", AWS_REGION="ap-northeast-1")
assert not create_app(settings).state.auth.runtime_ready
assert create_app(settings, signing_key=b"x"*64).state.auth.runtime_ready
event = {"version":"2.0","requestContext":{"http":{"sourceIp":"127.0.0.1","method":"GET","path":"/health"}}}
assert not os.path.exists("/var/task/.env")
assert handler(event, None)["statusCode"] == 503
assert Mangum(create_app(Settings(APP_ENV="test")), lifespan="off")(event, None)["statusCode"] == 200
print("API image OK: source, runtime, isolated health and missing deployment rejected")
PY
if [[ $api_image == sales-manager-api:day23-fix ]]; then exit 0; fi
docker run "${opts[@]}" -e APP_ENV=aws --entrypoint /bin/sh sales-manager-web:day23 -ec '
test -x /opt/extensions/lambda-adapter
test ! -e /app/.env.local
HOSTNAME=127.0.0.1 node server.js &
pid=$!
trap "kill $pid 2>/dev/null || true" EXIT
node --input-type=module -e "
const url = \"http://127.0.0.1:8080\";
for(let i=0;i<100;i++){
  const res=await fetch(url+\"/login\").catch(()=>null);
  if (res?.status===200) break;
  if(res) process.exit(1);
  if(i===99) process.exit(1);
  await new Promise(resolve=>setTimeout(resolve,200));
}
if ((await fetch(url+\"/sales-import-template.csv\")).status!==200) process.exit(1);
if ((await fetch(url+\"/api/auth/login\",{method:\"POST\"})).status!==403) process.exit(1);
console.log(\"Web image OK: login, static CSV and blocked cross-origin login\");
"
'
