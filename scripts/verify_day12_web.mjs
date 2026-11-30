// Isolated browser checks: production Next.js, synthetic API, fresh Chrome profile.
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
const out = resolve(root, process.env.DAY12_RESULT_DIR || ".cache/day12-web");
await mkdir(out, { recursive: true });
await rm(resolve(out, "result.json"), { force: true });
await rm(resolve(out, "failure.json"), { force: true });
const chromePath = process.env.DAY12_CHROME_PATH ||
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome");
assert(existsSync(chromePath), "Set DAY12_CHROME_PATH to a Chrome executable");
const profile = await mkdtemp(resolve(out, "profile-"));
const externalApi = process.env.DAY12_API_URL;
let mode = "success";
const requestId = "00000000-0000-4000-8000-000000000099";
const products = new Map();
const records = new Map();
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
    const all = [...products.values()].filter(p => active === null || p.is_active === (active === "true")).sort((a, b) => a.id.localeCompare(b.id));
    return reply(200, { items: all.slice(offset, offset + limit), next_cursor: all.length > offset + limit ? "offset-" + (offset + limit) : null });
  }
  const id = url.pathname.split("/")[2];
  const current = products.get(id);
  if (req.method === "GET") return current ? reply(200, current, { etag: `"v${current.version}"` }) : failure(404, "PRODUCT_NOT_FOUND");
  let raw = ""; for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const key = req.headers["idempotency-key"];
  writes.push({ key, body, method: req.method, etag: req.headers["if-match"] });
  if (records.has(key)) { const record = records.get(key); return reply(record.status, record.product, { etag: `"v${record.product.version}"` }); }
  if (req.method === "POST" && [...products.values()].some(p => p.code === body.code)) return failure(409, "PRODUCT_CODE_CONFLICT");
  if (req.method === "PATCH" && !current) return failure(404, "PRODUCT_NOT_FOUND");
  if (req.method === "PATCH" && req.headers["if-match"] !== `"v${current.version}"`) return failure(412, "VERSION_CONFLICT");
  const item = current ? { ...current, ...body, version: current.version + 1 } : { ...body, id: crypto.randomUUID(), is_active: true, version: 1, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
  products.set(item.id, item);
  const status = current ? 200 : 201;
  records.set(key, { status, product: item });
  if (mode === "disconnect_after_commit") { mode = "success"; res.destroy(); return; }
  await delay(150);
  reply(status, item, { etag: `"v${item.version}"` });
});
if (api) await new Promise(done => api.listen(0, "127.0.0.1", done));
const apiUrl = externalApi || "http://127.0.0.1:" + api.address().port;
assert.equal(new URL(apiUrl).hostname, "127.0.0.1");
async function apiWrite(method, path, body, etag) {
  const response = await fetch(apiUrl + path, { method, headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID(), ...(etag ? { "If-Match": etag } : {}) }, body: JSON.stringify(body) });
  assert(response.ok, "Setup API write failed: " + response.status);
  return response.json();
}
async function allProducts() {
  const items = []; let cursor;
  do { const response = await fetch(apiUrl + "/products?limit=100" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "")); assert(response.ok); const page = await response.json(); items.push(...page.items); cursor = page.next_cursor; } while (cursor);
  return items;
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
async function refresh() {
  await until(() => evaluate("!document.querySelector('main button').disabled"), "refresh button ready");
  await evaluate("document.querySelector('main button').click()");
}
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
      if (message.params.request.url.includes("/api/products")) mutationNetwork.push(message.params.request);
    }
    else if (message.method === "Network.responseReceived" && message.params.response.url.includes("/api/products")) mutationNetwork.push({status:message.params.response.status, headers:message.params.response.headers});
    else if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params);
  });
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1365, height: 950, deviceScaleFactor: 1, mobile: false });
  const suffix = crypto.randomUUID().slice(0, 8).toUpperCase();
  for (let i = 1; i <= 12; i++) await apiWrite("POST", "/products", { code: `SEED12-${suffix}-${i}`, name: `確認用商品${i}`, default_unit_price_yen: i * 100 });
  await navigate("/products"); await waitText("確認用商品");
  assert.equal(await evaluate("document.querySelectorAll('tbody tr').length"), 10);
  assert.equal(await evaluate("document.querySelector('nav [aria-current=page]').getAttribute('href')"), "/products");
  await evaluate("[...document.querySelectorAll('main a')].find(a => a.textContent === '次のページ').click()");
  await until(() => evaluate("document.querySelectorAll('tbody tr').length === 2"), "second page");
  checks.push("list_ten_rows_next_page_and_active_navigation");
  await navigate("/products?active=false"); await waitText("該当する商品はありません");
  checks.push("inactive_empty_filter_success");
  await navigate("/products?active=true&cursor=invalid"); await waitText("ページの有効期限が切れたか、条件が変わりました");
  await evaluate("[...document.querySelectorAll('main a')].find(a => a.textContent === '一覧を最初から取得').click()"); await waitText("確認用商品");
  checks.push("invalid_cursor_reset_to_first_page");

  const input = async (id, value) => {
    await until(() => evaluate(`(() => { const e = document.getElementById(${JSON.stringify(id)}); return e && Object.keys(e).some(k => k.startsWith('__reactProps$') && typeof e[k]?.onChange === 'function'); })()`), "hydrated input " + id);
    return evaluate(`(() => { const e = document.getElementById(${JSON.stringify(id)}); const proto = e.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('input', {bubbles:true})); e.dispatchEvent(new Event('change', {bubbles:true})); })()`);
  };
  const submit = () => evaluate("document.querySelector('form.product-form').requestSubmit()");
  await navigate("/products/new"); await waitText("商品の登録");
  await input("code", "bad"); await input("name", " "); await input("price", "550.5");
  const beforeInvalid = network.filter(url => url.includes("/api/products")).length;
  await submit(); await waitText("小数・符号・指数表記は使えません");
  assert.equal(network.filter(url => url.includes("/api/products")).length, beforeInvalid);
  assert.equal(await evaluate("document.querySelectorAll('[aria-invalid=true]').length"), 3);
  checks.push("field_errors_without_post_or_rounding");
  const code = `BROWSER12-${suffix}`;
  await input("code", code); await input("name", "ブラウザー登録"); await input("price", "550");
  const postStart = network.filter(url => url.includes("/api/products")).length;
  await evaluate("document.querySelector('form.product-form').requestSubmit(); document.querySelector('form.product-form').requestSubmit()");
  await waitText("保存が完了しました");
  assert.equal(network.filter(url => url.includes("/api/products")).length - postStart, 1);
  let created = (await allProducts()).filter(p => p.code === code); assert.equal(created.length, 1); let item = created[0]; assert.equal(item.version, 1);
  checks.push("browser_create_double_submit_sends_once_persisted_version_one");
  await navigate(`/products/${item.id}/edit`); await waitText("商品の編集");
  assert(await evaluate("document.getElementById('code').readOnly"));
  await input("name", "ブラウザー更新"); await input("price", "600"); await input("active", "false"); await waitText("保存するとこの商品を無効にします"); await submit(); await waitText("保存が完了しました");
  item = (await allProducts()).find(p => p.id === item.id); assert.equal(item.name, "ブラウザー更新"); assert.equal(item.default_unit_price_yen, 600); assert.equal(item.is_active, false); assert.equal(item.version, 2);
  await navigate("/products?active=false"); await waitText("ブラウザー更新"); assert.equal(await evaluate("document.querySelectorAll('tbody tr').length"), 1);
  checks.push("edit_price_name_disable_and_filter_with_immutable_code");
  await navigate(`/products/${item.id}/edit`); await waitText("商品の編集"); await input("active", "true"); await submit(); await waitText("保存が完了しました");
  item = (await allProducts()).find(p => p.id === item.id); assert.equal(item.is_active, true); assert.equal(item.version, 3);
  checks.push("reactivation_preserves_id_and_increments_version");
  await navigate(`/products/${item.id}/edit`); await waitText("商品の編集");
  await apiWrite("PATCH", `/products/${item.id}`, { name: "別の画面で更新" }, `"v${item.version}"`);
  await input("name", "古い版からの変更"); await submit(); await waitText("別の操作で商品が更新されました");
  assert(await evaluate("document.getElementById('name').matches(':disabled')"));
  await evaluate("[...document.querySelectorAll('main button')].find(b => b.textContent === '最新の商品を読み直す').click()");
  await until(() => evaluate("document.getElementById('name')?.value === '別の画面で更新'"), "reload fresh version");
  await waitText("現在の版：4");
  checks.push("concurrent_update_412_prevents_overwrite_reload_gets_latest");

  await navigate("/products/new"); await waitText("商品の登録");
  await input("code", code); await input("name", "重複しない"); await input("price", "0"); await submit(); await waitText("この商品コードは使われています");
  assert.equal(await evaluate("document.getElementById('name').value"), "重複しない"); assert(!(await hasText("PRIVATE_INTERNAL_MESSAGE")));
  checks.push("duplicate_code_preserves_input_and_safe_error");
  if (!externalApi) {
    mode = "disconnect_after_commit";
    await input("code", `RETRY12-${suffix}`); await input("name", "再送確認"); await submit(); await waitText("保存結果を確認できませんでした");
    assert(await evaluate("document.getElementById('name').matches(':disabled')"));
    const first = writes.at(-1); await submit(); await waitText("保存が完了しました");
    assert.deepEqual(writes.at(-1), first);
    assert.equal((await allProducts()).filter(p => p.code === `RETRY12-${suffix}`).length, 1);
    checks.push("committed_but_lost_reply_retry_same_key_body_and_one_product");
    mode = "http"; await navigate("/products"); await waitText("データを取得できませんでした");
    assert(await hasText(requestId)); assert(!(await hasText("PRIVATE_INTERNAL_MESSAGE")));
    mode = "success";
    checks.push("list_api_503_safe_request_id_and_no_raw_error");
  }
  const forbidden = await fetch(webUrl + "/api/products", { method: "POST", headers: { Origin: "https://other.example", "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({code:"FORBIDDEN",name:"送信しない",default_unit_price_yen:1}) });
  assert.equal(forbidden.status, 403);
  checks.push("production_route_rejects_cross_origin_mutation");
  await send("Emulation.setDeviceMetricsOverride", { width: 1365, height: 950, deviceScaleFactor: 1, mobile: false });
  await navigate("/products"); await waitText("商品一覧"); await screenshot("desktop-list");
  await navigate(`/products/${item.id}/edit`); await waitText("商品の編集"); await screenshot("desktop-form");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  for (const [path, shot] of [["/products", "mobile-list"], ["/products/new", "mobile-form"]]) {
    await navigate(path); await waitText(path.endsWith("new") ? "商品の登録" : "商品一覧");
    assert(await evaluate("document.documentElement.scrollWidth <= innerWidth")); await screenshot(shot);
  }
  checks.push("desktop_and_mobile_390px_list_and_form_without_overflow");
  await navigate("/products/not-an-id/edit"); await waitText("ページが見つかりません");
  await navigate("/products/00000000-0000-4000-8000-999999999999/edit"); await waitText("ページが見つかりません");
  checks.push("invalid_and_missing_product_not_found");
  assert.equal(exceptions.length, 0);
  assert(!network.some(url => url.startsWith(apiUrl)), "Browser called Python directly");
  checks.push("browser_same_origin_only_no_javascript_exceptions");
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
