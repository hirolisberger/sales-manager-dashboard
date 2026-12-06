// Sale registration: isolated production Next.js/Chrome and synthetic or disposable real API.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { createWriteStream, existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = process.cwd();
assert(existsSync(resolve(root, "apps/web/.next/BUILD_ID")), "Build apps/web first");
const out = resolve(root, process.env.DAY13_RESULT_DIR || ".cache/day13-web");
await mkdir(out, { recursive: true });
await rm(resolve(out, "result.json"), { force: true });
await rm(resolve(out, "failure.json"), { force: true });
const chromePath = process.env.DAY13_CHROME_PATH ||
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome");
assert(existsSync(chromePath), "Set DAY13_CHROME_PATH to a Chrome executable");
const profile = await mkdtemp(resolve(out, "profile-"));
const externalApi = process.env.DAY13_API_URL;
let mode = "success";
const requestId = "00000000-0000-4000-8000-000000000099";
const products = new Map();
const records = new Map();
const sales = new Map();
const writes = [];
const api = externalApi ? null : createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const reply = (status, value, extra = {}) => { res.writeHead(status, { "content-type": "application/json", "x-request-id": requestId, ...extra }); res.end(JSON.stringify(value)); };
  const failure = (status, code) => reply(status, { error: { code, message: "PRIVATE_INTERNAL_MESSAGE" } });
  if (url.pathname === "/health") return reply(200, { status: "ok" });
  if (req.method === "GET" && url.pathname === "/products") {
    if (mode === "http") return failure(503, "TEMPORARILY_UNAVAILABLE");
    const cursor = url.searchParams.get("cursor");
    if (cursor && !/^offset-[0-9]+$/.test(cursor)) return failure(400, "INVALID_CURSOR");
    const offset = cursor ? Number(cursor.slice(7)) : 0;
    const limit = Number(url.searchParams.get("limit") || 50);
    const active = url.searchParams.get("is_active");
    const all = [...products.values()].filter(p => active === null || p.is_active === (active === "true")).sort((a,b) => a.id.localeCompare(b.id));
    return reply(200, { items: all.slice(offset, offset + limit), next_cursor: all.length > offset + limit ? "offset-" + (offset + limit) : null });
  }
  if (req.method === "GET" && url.pathname.startsWith("/sales/")) {
    const sale = sales.get(url.pathname.split("/")[2]);
    return sale ? reply(200, sale, {etag: '"v1"'}) : failure(404, "SALE_NOT_FOUND");
  }
  let raw = ""; for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const key = req.headers["idempotency-key"];
  if (url.pathname === "/sales" && req.method === "POST") {
    writes.push({key, body});
    if (records.has(key)) return reply(201, records.get(key), {etag:'"v1"', "idempotency-replayed":"true"});
    if (mode === "write503") return failure(503, "TEMPORARILY_UNAVAILABLE");
    if (mode === "product_changed") return failure(409, "PRODUCT_CHANGED");
    for (const line of body.lines) {
      if (!products.has(line.product_id)) return failure(404, "PRODUCT_NOT_FOUND");
      if (!products.get(line.product_id).is_active) return failure(409, "PRODUCT_INACTIVE");
    }
    const lines = body.lines.map((line,i) => ({...line, line_id:crypto.randomUUID(), line_no:i+1, product_code:products.get(line.product_id).code, product_name:products.get(line.product_id).name, line_amount_yen:line.unit_price_yen*line.quantity}));
    const sale = {id:crypto.randomUUID(),sale_date:body.sale_date,currency:"JPY",status:"confirmed",version:1,total_amount_yen:lines.reduce((s,l)=>s+l.line_amount_yen,0),lines,created_at:"2026-01-01T00:00:00Z",updated_at:"2026-01-01T00:00:00Z"};
    sales.set(sale.id,sale); records.set(key,sale);
    if (mode === "disconnect_after_commit") {mode="success";res.destroy();return;}
    await delay(150);
    return reply(201,sale,{etag:'"v1"',"idempotency-replayed":"false"});
  }
  const id = url.pathname.split("/")[2]; const current = products.get(id);
  if (req.method === "PATCH" && !current) return failure(404,"PRODUCT_NOT_FOUND");
  if (req.method === "PATCH" && req.headers["if-match"] !== `"v${current.version}"`) return failure(412,"VERSION_CONFLICT");
  const item = current ? {...current,...body,version:current.version+1} : {...body,id:crypto.randomUUID(),is_active:true,version:1,created_at:"2026-01-01T00:00:00Z",updated_at:"2026-01-01T00:00:00Z"};
  products.set(item.id,item);
  return reply(current?200:201,item,{etag:`"v${item.version}"`});
});
if (api) await new Promise(done => api.listen(0, "127.0.0.1", done));
const apiUrl = externalApi || "http://127.0.0.1:" + api.address().port;
assert.equal(new URL(apiUrl).hostname, "127.0.0.1");
async function apiWrite(method, path, body, etag) {
  const response = await fetch(apiUrl + path, { method, headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID(), ...(etag ? { "If-Match": etag } : {}) }, body: JSON.stringify(body) });
  assert(response.ok, "Setup API write failed: " + response.status);
  return response.json();
}
const portReservation = createServer();
await new Promise((done) => portReservation.listen(0, "127.0.0.1", done));
const webPort = portReservation.address().port;
await new Promise((done) => portReservation.close(done));
const webUrl = "http://127.0.0.1:" + webPort;
let next, chrome, ws;
let sequence = 0;
const pending = new Map();
const network = [];
const mutationNetwork = [];
const exceptions = [];
const checks = [];
const logs = [];
let result;

async function until(check, message, timeout = 30000) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    if (await check()) return;
    await delay(75);
  }
  throw new Error("Timed out: " + message);
}
function send(method, params = {}) {
  return new Promise((resolveCall, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error("CDP timeout: " + method)); }, 15000);
    pending.set(id, { resolve: resolveCall, reject, timeout });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  assert(!result.exceptionDetails, "Browser evaluation failed");
  return result.result.value;
}
const hasText = (text) => evaluate("document.body.innerText.includes(" + JSON.stringify(text) + ")");
const waitText = (text) => until(() => hasText(text), text);
async function navigate(path) {
  await send("Page.navigate", { url: webUrl + path });
}
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(resolve(out, name + ".png"), Buffer.from(result.data, "base64"));
}
async function stop(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([new Promise((done) => child.once("exit", done)), delay(8000)]);
  if (child.exitCode === null) { child.kill("SIGKILL"); await new Promise(done => child.once("exit", done)); }
}
try {
  const webLog = createWriteStream(resolve(out, "next.log")); logs.push(webLog);
  await once(webLog, "open");
  next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(webPort)], {
    cwd: resolve(root, "apps/web"), env: { ...process.env, API_BASE_URL: apiUrl },
    stdio: ["ignore", webLog, webLog],
  });
  await until(async () => {
    assert.equal(next.exitCode, null, "Next.js exited");
    try { return (await fetch(webUrl + "/connection")).ok; } catch { return false; }
  }, "Next.js startup");
  const chromeLog = createWriteStream(resolve(out, "chrome.log")); logs.push(chromeLog);
  await once(chromeLog, "open");
  chrome = spawn(chromePath, ["--headless", "--remote-debugging-port=0", "--user-data-dir=" + profile,
    "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "about:blank"],
    { stdio: ["ignore", chromeLog, chromeLog] });
  await until(async () => existsSync(resolve(profile, "DevToolsActivePort")), "Chrome startup");
  const debugPort = (await readFile(resolve(profile, "DevToolsActivePort"), "utf8")).split("\n")[0];
  const targets = await (await fetch("http://127.0.0.1:" + debugPort + "/json/list")).json();
  ws = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
  await new Promise((done, reject) => { ws.addEventListener("open", done, { once: true }); ws.addEventListener("error", reject, { once: true }); });
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const call = pending.get(message.id);
      if (!call) return;
      pending.delete(message.id); clearTimeout(call.timeout);
      if (message.error) call.reject(new Error(message.error.message)); else call.resolve(message.result);
    } else if (message.method === "Network.requestWillBeSent") {
      network.push(message.params.request.url);
      if (message.params.request.url.includes("/api/sales")) mutationNetwork.push(message.params.request);
    }
    else if (message.method === "Network.responseReceived" && message.params.response.url.includes("/api/sales")) mutationNetwork.push({status:message.params.response.status, headers:message.params.response.headers});
    else if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params);
  });
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1365, height: 950, deviceScaleFactor: 1, mobile: false });
  const input = async (id,value) => {
    await until(() => evaluate(`(() => {const e=document.getElementById(${JSON.stringify(id)});return e && Object.keys(e).some(k=>k.startsWith('__reactProps$') && typeof e[k]?.onChange==='function');})()`),"hydrated "+id);
    await evaluate(`(() => {const e=document.getElementById(${JSON.stringify(id)});const proto=e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  };
  const submit = async (twice=false) => {
    await until(()=>evaluate("document.querySelector('.sale-form button[type=submit]') && !document.querySelector('.sale-form button[type=submit]').disabled"),"submit ready");
    await evaluate("document.querySelector('.sale-form').requestSubmit();"+(twice?"document.querySelector('.sale-form').requestSubmit()":""));
  };
  const clickText = async (text) => {
    await until(()=>evaluate(`[...document.querySelectorAll('main button')].some(b=>b.textContent===${JSON.stringify(text)} && !b.matches(':disabled'))`),"button "+text);
    await evaluate(`[...document.querySelectorAll('main button')].find(b=>b.textContent===${JSON.stringify(text)}).click()`);
  };
  const fresh = async () => {await navigate("/sales/new");await until(()=>evaluate("!!document.getElementById('sale-line-1-product')"),"sale form");};
  const writeCount = () => network.filter(u=>u.includes('/api/sales')).length;
  await navigate('/sales/new'); await waitText('登録に使える商品がありません');
  assert.equal(await evaluate("document.querySelector('main a.button').getAttribute('href')"),'/products/new');
  checks.push('empty_catalog_links_to_product_registration');
  if (!externalApi) {
    mode='http';await navigate('/sales/new');await waitText('データを取得できませんでした');
    assert(await hasText(requestId));assert(!(await hasText('PRIVATE_INTERNAL_MESSAGE')));mode='success';
    checks.push('catalog_503_safe_message_request_id');
  }
  const suffix=crypto.randomUUID().slice(0,8).toUpperCase();
  let coffee=await apiWrite('POST','/products',{code:'COFFEE13-'+suffix,name:'コーヒー',default_unit_price_yen:550});
  const tea=await apiWrite('POST','/products',{code:'TEA13-'+suffix,name:'紅茶',default_unit_price_yen:330});
  const cake=await apiWrite('POST','/products',{code:'CAKE13-'+suffix,name:'ケーキ',default_unit_price_yen:440});
  let inactive=await apiWrite('POST','/products',{code:'INACTIVE13-'+suffix,name:'販売終了商品',default_unit_price_yen:100});
  inactive=await apiWrite('PATCH','/products/'+inactive.id,{is_active:false},'"v1"');
  for(let i=0;i<101;i++) await apiWrite('POST','/products',{code:`SEED13-${suffix}-${i}`,name:`確認用商品${i}`,default_unit_price_yen:100});
  await fresh();
  assert.equal(await evaluate("document.querySelectorAll('#sale-line-1-product option').length"),105);
  assert.equal(await evaluate("document.querySelector('nav [aria-current=page]').getAttribute('href')"),'/sales/new');
  assert(!(await evaluate("[...document.querySelectorAll('option')].some(o=>o.textContent.includes('販売終了商品'))")));
  checks.push('catalog_over_100_products_all_pages_and_inactive_exclusion');
  const beforeInvalid=writeCount();
  await input('sale-date','9999-12-31'); await submit();await waitText('有効な商品を選択してください');
  assert(await hasText('計上日は日本時間の本日以前にしてください'));
  await input('sale-date','2026-01-01');await input('sale-line-1-product',coffee.id);
  assert.equal(await evaluate("document.getElementById('sale-line-1-price').value"),'550');
  await input('sale-line-1-price','550.5');await input('sale-line-1-quantity','1.5');await submit();
  await waitText('0〜9,999,999の整数円を入力してください');assert(await hasText('1〜9,999の整数数量を入力してください'));
  assert.equal(writeCount(),beforeInvalid);
  checks.push('date_product_decimal_price_quantity_field_errors_without_post');
  await input('sale-line-1-price','550');await input('sale-line-1-quantity','2');
  await clickText('＋ 明細を追加');await input('sale-line-2-product',tea.id);
  await clickText('＋ 明細を追加');
  await evaluate("document.querySelector('[aria-label=明細3を削除]').click()");
  await until(()=>evaluate("document.querySelectorAll('.sale-line').length===2"),'remove line');
  assert.equal(await evaluate("document.getElementById('sale-preview-total').textContent"),'￥1,430');
  await screenshot('desktop-form');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));await screenshot('mobile-form');
  checks.push('add_remove_lines_default_price_and_1430_yen_preview_mobile');
  const postStart=writeCount();await submit(true);await waitText('売上を登録しました');assert.equal(writeCount()-postStart,1);
  const savedId=await evaluate("document.getElementById('saved-sale-id').textContent");
  const saved=await (await fetch(apiUrl+'/sales/'+savedId)).json();
  assert.equal(saved.total_amount_yen,1430);assert.equal(saved.version,1);assert.equal(saved.sale_date,'2026-01-01');assert.equal(saved.lines.length,2);
  assert.equal(saved.lines[0].product_id,coffee.id);assert.equal(saved.lines[0].quantity,2);assert.equal(saved.lines[1].product_id,tea.id);
  assert.equal(await evaluate("document.getElementById('saved-sale-total').textContent"),'￥1,430');
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));await screenshot('mobile-result');
  await send('Emulation.setDeviceMetricsOverride',{width:1365,height:950,deviceScaleFactor:1,mobile:false});await screenshot('desktop-result');
  checks.push('double_submit_one_post_saved_two_lines_version_one_and_safe_result');
  await evaluate("[...document.querySelectorAll('main a')].find(a=>a.textContent==='続けて売上を登録').click()");
  await until(()=>evaluate("document.querySelectorAll('.sale-line').length===1 && document.getElementById('sale-line-1-product').value===''"),'fresh entry');
  checks.push('continue_registration_resets_draft');
  for(let i=1;i<50;i++) await clickText('＋ 明細を追加');
  await until(()=>evaluate("document.querySelectorAll('.sale-line').length===50"),"fifty rendered lines");
  assert.equal(await evaluate("document.querySelectorAll('.sale-line').length"),50);
  assert(await evaluate("document.querySelector('.add-line').disabled"));
  await evaluate("document.querySelector('[aria-label=明細50を削除]').click()");await clickText('＋ 明細を追加');
  await until(()=>evaluate("document.querySelectorAll('.sale-line').length===50"),"fifty rendered lines");
  assert.equal(await evaluate("document.querySelectorAll('.sale-line').length"),50);
  checks.push('fifty_line_limit_and_stable_add_remove_keys');
  await fresh();await input('sale-date','2026-01-01');await input('sale-line-1-product',coffee.id);
  coffee=await apiWrite('PATCH','/products/'+coffee.id,{is_active:false},'"v1"');
  await submit();await waitText('選択した商品が無効になりました');
  assert.equal(await evaluate("document.getElementById('sale-line-1-price').value"),'550');
  assert(!(await evaluate("document.getElementById('sale-line-1-price').matches(':disabled')")));
  await clickText('商品候補を更新して入力し直す');
  await until(()=>evaluate("document.getElementById('sale-line-1-product')?.value==='' && ![...document.querySelectorAll('option')].some(o=>o.value==="+JSON.stringify(coffee.id)+")"),'reload catalog');
  coffee=await apiWrite('PATCH','/products/'+coffee.id,{is_active:true},'"v2"');
  checks.push('product_inactive_rejection_preserves_input_and_explicit_catalog_reload');
  if (!externalApi) {
    await fresh();await input('sale-date','2026-01-01');await input('sale-line-1-product',cake.id);mode='product_changed';await submit();await waitText('商品の情報が更新されました');mode='success';
    checks.push('product_changed_safe_error');
    await fresh();await input('sale-date','2026-01-01');await input('sale-line-1-product',coffee.id);await input('sale-line-1-price','501');await input('sale-line-1-quantity','3');
    const saleCount=sales.size;mode='disconnect_after_commit';await submit();await waitText('登録結果を確認できませんでした');
    assert(await evaluate("document.getElementById('sale-line-1-price').matches(':disabled')"));
    const first=structuredClone(writes.at(-1));
    coffee=await apiWrite('PATCH','/products/'+coffee.id,{name:'改名後のコーヒー'},'"v3"');
    await submit();await waitText('この送信内容は登録済みでした');
    assert.deepEqual(writes.at(-1),first);assert.equal(sales.size,saleCount+1);
    assert.equal(await evaluate("document.getElementById('saved-sale-total').textContent"),'￥1,503');
    assert(await hasText('コーヒー'));assert(!(await hasText('改名後のコーヒー')));
    checks.push('lost_reply_retry_same_key_body_one_sale_and_original_snapshot');
    await fresh();await input('sale-date','2026-01-01');await input('sale-line-1-product',tea.id);mode='write503';await submit();await waitText('登録結果を確認できませんでした');
    const failed=structuredClone(writes.at(-1));mode='success';await submit();await waitText('売上を登録しました');assert.deepEqual(writes.at(-1),failed);
    checks.push('temporary_503_manual_retry_same_key_after_recovery');
  }
  const forbidden=await fetch(webUrl+'/api/sales',{method:'POST',headers:{Origin:'https://other.example','Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({sale_date:'2026-01-01',lines:[{product_id:tea.id,unit_price_yen:1,quantity:1}]})});
  assert.equal(forbidden.status,403);checks.push('production_sale_route_rejects_cross_origin');
  assert.equal(exceptions.length,0);assert(!network.some(url=>url.startsWith(apiUrl)),'Browser called Python directly');
  checks.push('browser_same_origin_only_no_javascript_exceptions');
  result = { check_count: checks.length, checks, synthetic_api: !externalApi,
    browser: "headless Chrome with isolated profile", viewport_widths: [1365, 390],
    runtime: "production Next.js", temporary_servers_stopped: true };

} catch (error) {
  await writeFile(resolve(out, "failure.json"), JSON.stringify({ checks, body: ws?.readyState === WebSocket.OPEN ? await evaluate("document.body.innerText") : null, mutationNetwork, writes, exceptions }, null, 2));
  throw error;
} finally {
  ws?.close();
  for (const call of pending.values()) { clearTimeout(call.timeout); call.reject(new Error("Browser closed")); }
  await stop(chrome); await stop(next);
  if (api) { api.closeAllConnections(); await new Promise((done) => api.close(done)); }
  for (const log of logs) log.end();
  await rm(profile, { recursive: true, force: true });
}
await writeFile(resolve(out, "result.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
