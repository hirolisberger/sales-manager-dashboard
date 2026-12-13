// CSV import: isolated production Next.js/Chrome and synthetic or disposable real API.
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
const out = resolve(root, process.env.DAY18_RESULT_DIR || ".cache/day18-web");
await mkdir(out, { recursive: true });
await rm(resolve(out, "result.json"), { force: true });
await rm(resolve(out, "failure.json"), { force: true });
const chromePath = process.env.DAY18_CHROME_PATH ||
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome");
assert(existsSync(chromePath), "Set DAY18_CHROME_PATH to a Chrome executable");
const profile = await mkdtemp(resolve(out, "profile-"));
const externalApi = process.env.DAY18_API_URL;

let mode="success";
const requestId="00000000-0000-4000-8000-000000000099";
const saved=new Map(), dedup=new Map(), writes=[];
const sha=async(text)=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))).toString('hex');
const makePreview=async(text)=>{
 const invalid=text.includes('330.5');const duplicate=dedup.has('SAMPLE-001');
 return {valid:!invalid,source_sha256:await sha(text),preview_hash:invalid?null:'a'.repeat(64),row_count:invalid?0:3,sale_count:invalid?0:2,created_sale_count:invalid||duplicate?0:2,duplicate_sale_count:invalid?0:duplicate?2:0,amount_yen:invalid||duplicate?0:1980,quantity:invalid||duplicate?0:4,errors:invalid?[{row:3,column:'unit_price_yen',code:'INVALID_INTEGER',message:'税込単価は半角整数です。'}]:[],errors_truncated:false,groups:invalid?[]:[{external_sale_id:'SAMPLE-001',sale_date:'2026-01-01',row_count:2,amount_yen:1430,is_duplicate:duplicate},{external_sale_id:'SAMPLE-002',sale_date:'2026-01-02',row_count:1,amount_yen:550,is_duplicate:duplicate}]};
};
const api=externalApi?null:createServer(async(req,res)=>{
 const path=new URL(req.url,'http://127.0.0.1').pathname;
 const reply=(status,v,headers={})=>{res.writeHead(status,{'content-type':'application/json','x-request-id':requestId,...headers});res.end(JSON.stringify(v));};
 const fail=(status,code)=>reply(status,{error:{code,message:'PRIVATE_INTERNAL_MESSAGE'}});
 if(path==='/health')return reply(200,{status:'ok'});
 let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);
 if(path.startsWith('/products'))return reply(req.method==='POST'?201:200,{...body,id:crypto.randomUUID(),version:1,is_active:true});
 if(path==='/imports/sales/preview')return reply(200,await makePreview(body.csv_text));
 if(path==='/imports/sales'){
  const key=req.headers['idempotency-key'];writes.push({body,key});
  if(mode==='stale')return fail(409,'PREVIEW_CHANGED');
  if(mode==='http')return fail(503,'TEMPORARILY_UNAVAILABLE');
  let result=saved.get(key);const replayed=!!result;
  if(!result){const p=await makePreview(body.csv_text);result={import_id:crypto.randomUUID(),source_sha256:p.source_sha256,imported_at:'2026-01-01T00:00:00Z',row_count:3,sale_count:2,created_sale_count:p.created_sale_count,duplicate_sale_count:p.duplicate_sale_count,amount_yen:p.amount_yen,quantity:p.quantity,items:p.groups.map(g=>({external_sale_id:g.external_sale_id,sale_id:dedup.get(g.external_sale_id)||crypto.randomUUID(),status:g.is_duplicate?'duplicate':'created',row_count:g.row_count}))};for(const item of result.items)dedup.set(item.external_sale_id,item.sale_id);saved.set(key,result);}
  if(mode==='loss'){mode='success';res.destroy();return;}
  if(mode==='bad')return reply(201,{...result,items:[]},{'idempotency-replayed':'false'});
  await delay(120);return reply(201,result,{'idempotency-replayed':String(replayed)});
 }
 fail(404,'NOT_FOUND');
});
if(api)await new Promise(done=>api.listen(0,'127.0.0.1',done));
const apiUrl=externalApi||'http://127.0.0.1:'+api.address().port;
async function apiWrite(method,path,body,etag){const r=await fetch(apiUrl+path,{method,headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID(),...(etag?{'If-Match':etag}:{})},body:JSON.stringify(body)});assert(r.ok,'setup '+r.status);return r.json();}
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
      network.push(message.params.request.url); browserRequests.push(message.params.request);
      if (message.params.request.url.includes("/api/imports")) mutationNetwork.push(message.params.request);
    }
    else if (message.method === "Network.responseReceived" && message.params.response.url.includes("/api/imports")) mutationNetwork.push({status:message.params.response.status, headers:message.params.response.headers});
    else if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params);
  });
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await mkdir(resolve(out,"downloads"),{recursive:true});
  await send("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:resolve(out,"downloads")});
  await send("Emulation.setDeviceMetricsOverride", { width: 1365, height: 950, deviceScaleFactor: 1, mobile: false });

 const template=await readFile(resolve(root,'apps/web/public/sales-import-template.csv'),'utf8');
 const click=async(text,twice=false)=>{await until(()=>evaluate(`[...document.querySelectorAll('main button')].some(e=>e.textContent===${JSON.stringify(text)}&&!e.disabled&&Object.keys(e).some(k=>k.startsWith('__reactProps$')&&typeof e[k]?.onClick==='function'))`),'hydrated '+text);await evaluate(`(()=>{const e=[...document.querySelectorAll('main button')].find(e=>e.textContent===${JSON.stringify(text)});e.click();${twice?'e.click();':''}})()`);};
 const choose=async(text,bytes)=>{
  await until(()=>evaluate(`(()=>{const e=document.getElementById('import-file');return e&&!e.disabled&&Object.keys(e).some(k=>k.startsWith('__reactProps$')&&typeof e[k]?.onChange==='function');})()`),'file hydrated');
  await evaluate(`(()=>{const e=document.getElementById('import-file');const data=new DataTransfer();data.items.add(new File([${bytes?'new Uint8Array('+JSON.stringify(bytes)+')':JSON.stringify(text)}],'dummy.csv',{type:'text/csv'}));e.files=data.files;e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await until(()=>evaluate(`!document.getElementById('import-file').disabled`),'file read');
 };
 const posts=()=>browserRequests.filter(r=>r.method==='POST'&&new URL(r.url).pathname==='/api/imports');
 const key=r=>Object.entries(r.headers).find(([k])=>k.toLowerCase()==='idempotency-key')?.[1];
 let coffee=await apiWrite('POST','/products',{code:'COFFEE',name:'コーヒー',default_unit_price_yen:550});
 await apiWrite('POST','/products',{code:'TEA',name:'紅茶',default_unit_price_yen:330});
 await navigate('/imports');await waitText('取込テンプレート');
 const download=await fetch(webUrl+'/sales-import-template.csv');assert(download.ok);assert.equal(await download.text(),template.replace(/^\ufeff/,''));
 checks.push('production_import_route_navigation_and_downloadable_five_column_template');
 const before=posts().length;
 await choose('',[255]);await waitText('UTF-8形式');assert.equal(posts().length,before);
 await choose('x'.repeat(65537));await waitText('64KiB以内');assert.equal(posts().length,before);
 checks.push('invalid_utf8_and_oversized_file_rejected_before_post');
 await choose(template.replace('"330","1"','"330.5","1"'));await click('CSVを検証');await waitText('入力エラーがあります');await waitText('unit_price_yen');assert.equal(posts().length,before);assert(!(await hasText('確認して一括登録')));checks.push('row_column_error_table_without_commit_or_partial_registration');
 await choose(template);await click('CSVを検証');await waitText('新規 2売上');await waitText('1,980円');assert.equal(posts().length,before);await screenshot('desktop-preview');checks.push('readonly_preview_groups_three_lines_1980_yen_before_explicit_confirmation');
 coffee=await apiWrite('PATCH','/products/'+coffee.id,{name:'変更後コーヒー'},'"v1"');mode='stale';await click('確認して一括登録');await waitText('もう一度CSVを検証');assert(!(await hasText('確認して一括登録')));mode='success';checks.push('stale_preview_cannot_commit_and_requires_explicit_revalidation');
 await click('CSVを検証');await waitText('新規 2売上');const count=posts().length;await click('確認して一括登録',true);await waitText('取り込み完了');assert.equal(posts().length-count,1);await waitText('新規 2売上');await waitText('1,980円');assert(await evaluate(`[...document.querySelectorAll('.import-result a')].length===2&&[...document.querySelectorAll('.import-result a')].every(a=>/^\\/sales\\/[0-9a-f-]{36}$/.test(a.getAttribute('href')))`));checks.push('double_click_one_commit_two_sales_and_safe_detail_links');
 await navigate('/imports');await choose(template);await click('CSVを検証');await waitText('登録済み 2売上');await waitText('新規分: 0円');await click('確認して一括登録');await waitText('取り込み完了');await waitText('新規 0売上');checks.push('same_file_new_request_skips_registered_ids_and_zero_new_totals');
 if(!externalApi){
  for(const failure of ['loss','http','bad']){
   await navigate('/imports');await choose(template);await click('CSVを検証');await waitText('登録済み 2売上');mode=failure;await click('確認して一括登録');await waitText('同じ内容で再試行');const first=structuredClone(posts().at(-1));assert(!(await hasText('PRIVATE_INTERNAL_MESSAGE')));mode='success';await click('同じ内容で再試行');await waitText('取り込み完了');const second=posts().at(-1);assert.equal(key(first),key(second));assert.equal(first.postData,second.postData);checks.push(failure+'_retry_keeps_same_key_body_and_safe_message');
  }
 }
 const forbidden=await fetch(webUrl+'/api/imports',{method:'POST',headers:{Origin:'https://other.example','Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({csv_text:template,preview_hash:'a'.repeat(64)})});assert.equal(forbidden.status,403);checks.push('cross_origin_commit_rejected');
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await navigate('/imports');await choose(template);await click('CSVを検証');await waitText('登録済み 2売上');assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'));await screenshot('mobile-preview');checks.push('390px_file_preview_table_no_document_overflow');
 assert.equal(exceptions.length,0);assert(!network.some(url=>url.startsWith(apiUrl)||url.startsWith('http://127.0.0.1:4566')));checks.push('same_origin_browser_requests_no_python_or_ministack_access_or_js_exceptions');
 result={check_count:checks.length,checks,synthetic_api:!externalApi,browser:'headless Chrome with isolated profile',viewport_widths:[1365,390],runtime:'production Next.js',temporary_servers_stopped:true};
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
