// Cognito login: isolated production Next.js/Chrome and synthetic or disposable real API.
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
const out = resolve(root, process.env.DAY19_RESULT_DIR || ".cache/day19-web");
await mkdir(out, { recursive: true });
await rm(resolve(out, "result.json"), { force: true });
await rm(resolve(out, "failure.json"), { force: true });
const chromePath = process.env.DAY19_CHROME_PATH ||
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome");
assert(existsSync(chromePath), "Set DAY19_CHROME_PATH to a Chrome executable");
const profile = await mkdtemp(resolve(out, "profile-"));
const externalApi = process.env.DAY19_API_URL;


assert(externalApi, "DAY19_API_URL must identify a disposable API");
const apiUrl=externalApi,api=null,writes=[];
const credentials=JSON.parse(await readFile(process.env.DAY19_CREDENTIALS_PATH,'utf8'));
const portReservation = createServer();
await new Promise((done) => portReservation.listen(0, "127.0.0.1", done));
const webPort = portReservation.address().port;
await new Promise((done) => portReservation.close(done));
const webUrl = "http://127.0.0.1:" + webPort;
let next, chrome, ws;
let sequence = 0;
const pending = new Map();
const network = [], browserRequests=[];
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
  const previous = await evaluate("performance.timeOrigin");
  await send("Page.navigate", { url: webUrl + path });
  await until(() => evaluate(`performance.timeOrigin !== ${previous} && document.readyState === "complete" && !document.querySelector(".page-loading") && location.href === ${JSON.stringify(new URL(webUrl + path).href)}`), "new document ready");
}
async function screenshot(name) {
  const { cssContentSize } = await send("Page.getLayoutMetrics");
  const result = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 } });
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
    try { return (await fetch(webUrl + "/login")).ok; } catch { return false; }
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
      network.push(message.params.request.url); browserRequests.push({url:message.params.request.url,method:message.params.request.method});
      if (message.params.request.url.includes("/api/imports")) mutationNetwork.push({url:message.params.request.url,method:message.params.request.method});
    }
    else if (message.method === "Network.responseReceived" && message.params.response.url.includes("/api/imports")) mutationNetwork.push({status:message.params.response.status, headers:message.params.response.headers});
    else if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params);
  });
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await mkdir(resolve(out,"downloads"),{recursive:true});
  await send("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:resolve(out,"downloads")});
  await send("Emulation.setDeviceMetricsOverride", { width: 1365, height: 950, deviceScaleFactor: 1, mobile: false });


 const input=async(id,value)=>{
  await until(()=>evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});return e&&!e.disabled;})()`),'input ready');
  await evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 };
 const open=async(path,expected=path)=>{const before=await evaluate('performance.timeOrigin');await send('Page.navigate',{url:webUrl+path});await until(()=>evaluate(`performance.timeOrigin!==${before}&&document.readyState==='complete'&&location.pathname===${JSON.stringify(expected)}&&!document.querySelector('.page-loading')`),'page '+expected);};
 const login=async(username,password)=>{
  await input('login-username',username);await input('login-password',password);
  await until(()=>evaluate(`(()=>{const f=document.querySelector('.login-form');return f&&Object.keys(f).some(k=>k.startsWith('__reactProps$')&&typeof f[k]?.onSubmit==='function');})()`),'login hydrated');
  await evaluate("document.querySelector('.login-form').requestSubmit()");
 };
 const noBusinessMenu=()=>evaluate(`!document.querySelector('aside.sidebar, nav[aria-label="メインナビゲーション"], .topbar, .app-shell') && !!document.querySelector('main.auth-main .login-form')`);
 const browserPost=async(path,body)=>evaluate(`(async()=>{const r=await fetch(${JSON.stringify(path)},{method:'POST',headers:{'Content-Type':'application/json',...(${JSON.stringify(path)}==='/api/imports/preview'?{}:{'Idempotency-Key':crypto.randomUUID()})},body:JSON.stringify(${JSON.stringify(body)}),cache:'no-store'});return {status:r.status,body:await r.json()};})()`);
 const browserGet=async(path)=>evaluate(`(async()=>{const r=await fetch(${JSON.stringify(path)});return {status:r.status,body:await r.json()};})()`);
 for(const path of ['/','/products','/products/new','/sales','/sales/new','/dashboard','/exports','/imports','/connection']){
  const r=await fetch(webUrl+path,{redirect:'manual'});assert([200,307].includes(r.status));if(r.status===307){assert(new URL(r.headers.get('location'),webUrl).pathname==='/login');}else{const html=await r.text();assert(html.includes('url=/login'));assert(!html.includes('認証確認の商品'));}assert((r.headers.get('cache-control')||'').includes('no-store'));
 }
 checks.push('all_business_pages_redirect_without_session_and_no_store');
 assert.equal((await fetch(webUrl+'/api/products',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,401);
 await open('/dashboard','/login');await waitText('管理者ログイン');await screenshot('desktop-login');checks.push('unauthenticated_bff_write_rejected_and_direct_page_login');
 assert(await noBusinessMenu());checks.push('unauthenticated_login_has_no_sidebar_or_workspace_shell');
 await login('demo-admin','wrong-local-dummy');await waitText('ユーザー名またはパスワード');checks.push('wrong_password_safe_message_no_session');
 for(const name of ['demo-viewer','demo-other-store']){await login(name,credentials[name]);await waitText('この店舗の管理者として操作する権限がありません。');}
 checks.push('non_admin_and_other_store_cannot_start_web_session');
 await login('demo-admin',credentials['demo-admin']);await until(()=>evaluate("location.pathname==='/'&&document.readyState==='complete'"),'signed-in home');await waitText('コーヒー');
 assert(await evaluate(`!!document.querySelector('aside.sidebar nav[aria-label="メインナビゲーション"]') && !document.querySelector('main.auth-main')`));
 await open('/login','/');await waitText('コーヒー');assert(!(await hasText('管理者ログイン')));checks.push('signed_in_login_url_redirects_to_home');
 const cookies=(await send('Network.getCookies',{urls:[webUrl]})).cookies;const cookie=cookies.find(c=>c.name==='sales_session');assert(cookie&&cookie.httpOnly&&cookie.sameSite==='Strict'&&!cookie.secure&&cookie.path==='/'&&/^[A-Za-z0-9_-]{43}$/.test(cookie.value));assert(cookie.expires<=Date.now()/1000+901);assert(!(await evaluate("document.cookie.includes('sales_session')")));assert(await evaluate("localStorage.length===0&&sessionStorage.length===0"));
 let cookieHeader='sales_session='+cookie.value;await screenshot('desktop-home');checks.push('opaque_httponly_strict_cookie_login_ssr_home_no_web_storage_tokens');
 const relogin=await browserPost('/api/auth/login',{username:'demo-admin',password:credentials['demo-admin']});assert.deepEqual(relogin.body,{ok:true});
 const replaced=(await send('Network.getCookies',{urls:[webUrl]})).cookies.find(c=>c.name==='sales_session');assert(replaced&&replaced.value!==cookie.value);
 assert.equal((await fetch(webUrl+'/api/products',{method:'POST',headers:{Origin:webUrl,Cookie:cookieHeader,'Content-Type':'application/json'},body:'{}'})).status,401);
 cookieHeader='sales_session='+replaced.value;checks.push('relogin_rotates_session_revokes_old_cookie_and_exposes_no_token');
 const suffix=crypto.randomUUID().slice(0,8).toUpperCase();
 const product=await browserPost('/api/products',{code:'WEB19-'+suffix,name:'認証確認の商品',default_unit_price_yen:550});assert.equal(product.status,200);assert.equal(product.body.ok,true);
 await open('/products');await waitText('認証確認の商品');
 const pid=await evaluate(`[...document.querySelectorAll('table tbody tr')].find(r=>r.innerText.includes('認証確認の商品')).querySelector('a').getAttribute('href').split('/')[2]`);assert(/^[0-9a-f-]{36}$/.test(pid));
await open('/sales/new');await waitText('売上登録');checks.push('authenticated_product_write_and_catalog_server_fetch');
 const sale=await browserPost('/api/sales',{sale_date:'2026-01-01',lines:[{product_id:pid,unit_price_yen:550,quantity:2}]});assert.equal(sale.status,200);assert(sale.body.sale.id);
 await open('/sales/'+sale.body.sale.id);await waitText('1,100');checks.push('authenticated_sale_registration_and_detail');

 const browserWrite=async(method,path,body,version)=>evaluate(`(async()=>{const r=await fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID(),'If-Match':${JSON.stringify('"v'+version+'"')}},body:JSON.stringify(${JSON.stringify(body)})});return {status:r.status,body:await r.json()};})()`);
 assert.equal((await browserWrite('PATCH','/api/products/'+pid,{name:'認証確認の商品・更新'},1)).status,200);
 const corrected=await browserWrite('PATCH','/api/sales/'+sale.body.sale.id,{sale_date:sale.body.sale.sale_date,lines:sale.body.sale.lines.map(l=>({line_id:l.line_id,product_id:l.product_id,unit_price_yen:l.unit_price_yen,quantity:1})),reason:'認証試験の訂正'},1);assert.equal(corrected.status,200);
 assert.equal((await browserWrite('POST','/api/sales/'+sale.body.sale.id+'/cancel',{reason:'認証試験の取消'},2)).status,200);
 checks.push('authenticated_product_patch_sale_correction_and_cancellation_routes');
await open('/dashboard?start_date=2026-01-01&end_date=2026-01-02','/dashboard');await waitText('売上');checks.push('authenticated_report_dashboard');
 const text=(await readFile(resolve(root,'apps/web/public/sales-import-template.csv'),'utf8')).replaceAll('SAMPLE-','WEB-'+suffix+'-');
 const preview=await browserPost('/api/imports/preview',{csv_text:text});assert.equal(preview.status,200);assert(preview.body.value.valid);
 const imported=await browserPost('/api/imports',{csv_text:text,preview_hash:preview.body.value.preview_hash});assert.equal(imported.status,200);assert.equal(imported.body.value.amount_yen,1980);
 const exp=await browserPost('/api/exports',{start_date:'2026-01-01',end_date:'2026-01-02'});assert.equal(exp.status,200);assert(exp.body.job.job_id);
 const bytes=await evaluate(`(async()=>{const r=await fetch('/api/exports/${exp.body.job.job_id}/download');return {status:r.status,size:(await r.arrayBuffer()).byteLength};})()`);assert.equal(bytes.status,200);assert(bytes.size>100);checks.push('authenticated_import_and_export_download_end_to_end');
 const cross=await fetch(webUrl+'/api/products',{method:'POST',headers:{Origin:'https://other.example',Cookie:cookieHeader,'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({code:'FORBIDDEN',name:'not saved',default_unit_price_yen:1})});assert.equal(cross.status,403);
 for(const path of ['/api/auth/login','/api/auth/logout']){const denied=await fetch(webUrl+path,{method:'POST',headers:{Origin:'https://other.example',Cookie:cookieHeader,'Content-Type':'application/json'},body:path.endsWith('login')?JSON.stringify({username:'demo-admin',password:'wrong-local-dummy'}):'{}'});assert.equal(denied.status,403);}checks.push('cross_origin_login_and_logout_rejected');
 const fake=await fetch(webUrl+'/api/products',{method:'POST',headers:{Origin:webUrl,Cookie:cookieHeader+'X','Content-Type':'application/json'},body:'{}'});assert.equal(fake.status,401);checks.push('cross_origin_and_tampered_session_cannot_write');
 const logout=await browserPost('/api/auth/logout',{});assert.equal(logout.status,200);
 assert.equal((await fetch(webUrl+'/api/products',{method:'POST',headers:{Origin:webUrl,Cookie:cookieHeader,'Content-Type':'application/json'},body:'{}'})).status,401);
 await open('/products','/login');await waitText('管理者ログイン');assert(await noBusinessMenu());checks.push('logout_deletes_server_session_and_old_cookie_is_rejected');
 await login('demo-admin-2',credentials['demo-admin-2']);await until(()=>evaluate("location.pathname==='/'&&document.readyState==='complete'"),'second admin');await open('/products');await waitText('認証確認の商品');checks.push('second_admin_same_store_same_pages_and_shared_products');
 const secondCookie=(await send('Network.getCookies',{urls:[webUrl]})).cookies.find(c=>c.name==='sales_session');assert(secondCookie);await send('Network.deleteCookies',{name:'sales_session',url:webUrl});
 await until(()=>evaluate(`(()=>{const a=document.querySelector('nav a[href="/imports"]');return a&&Object.keys(a).some(k=>k.startsWith('__reactProps$')&&typeof a[k]?.onClick==='function');})()`),'navigation hydrated');
 await evaluate(`document.querySelector('nav a[href="/imports"]').click()`);
 await until(()=>evaluate(`location.pathname==='/login' && !!document.querySelector('.login-form')`),'client navigation to login');
 assert(await noBusinessMenu());checks.push('missing_or_expired_cookie_client_navigation_hides_business_menu');
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await open('/login');assert(await noBusinessMenu());assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'));await screenshot('mobile-login');checks.push('390px_login_form_no_overflow');
 assert.equal(exceptions.length,0);assert(!network.some(url=>url.startsWith(apiUrl)||url.startsWith('http://127.0.0.1:4566')));checks.push('same_origin_browser_only_no_python_cognito_or_js_exceptions');
 result={check_count:checks.length,checks,real_api:true,browser:'headless Chrome with isolated profile',viewport_widths:[1365,390],runtime:'production Next.js',temporary_servers_stopped:true};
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
