// CSV export: isolated production Next.js/Chrome and synthetic or disposable real API.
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
const out = resolve(root, process.env.DAY17_RESULT_DIR || ".cache/day17-web");
await mkdir(out, { recursive: true });
await rm(resolve(out, "result.json"), { force: true });
await rm(resolve(out, "failure.json"), { force: true });
const chromePath = process.env.DAY17_CHROME_PATH ||
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome");
assert(existsSync(chromePath), "Set DAY17_CHROME_PATH to a Chrome executable");
const profile = await mkdtemp(resolve(out, "profile-"));
const externalApi = process.env.DAY17_API_URL;
let mode = "success";
const safeText=value=>/^[\t\r\n]/.test(value)||/^[\s\u200b\ufeff]*[=+@＝＋＠－-]/u.test(value)?"'"+value:value;
const requestId = "00000000-0000-4000-8000-000000000099";
const products=new Map(),sales=new Map(),histories=new Map(),records=new Map();
const writes=[],reportRequests=[],exportWrites=[],exportJobs=new Map(),exportRecords=new Map();
const api=externalApi?null:createServer(async(req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1');const parts=url.pathname.split('/');
 const reply=(status,value,headers={})=>{res.writeHead(status,{'content-type':'application/json','x-request-id':requestId,...headers});res.end(JSON.stringify(value));};
 const fail=(status,code)=>reply(status,{error:{code,message:'PRIVATE_INTERNAL_MESSAGE'}});
 const page=(items)=>{const cursor=url.searchParams.get('cursor');if(cursor&&!/^offset-[0-9]+$/.test(cursor)){fail(400,'INVALID_CURSOR');return;}
 const offset=cursor?Number(cursor.slice(7)):0,limit=Number(url.searchParams.get('limit')||10);reply(200,{items:items.slice(offset,offset+limit),next_cursor:items.length>offset+limit?'offset-'+(offset+limit):null});};
 if(url.pathname==='/health')return reply(200,{status:'ok'});
 if(req.method==='GET'&&parts[1]==='exports'){
  const saved=exportJobs.get(parts[2]);if(!saved)return fail(404,'EXPORT_NOT_FOUND');
  if(mode==='ex_expired')return fail(410,'EXPORT_EXPIRED');
  if(parts[3]==='download'){const bytes=mode==='ex_corrupt'?Buffer.alloc(saved.bytes.length):saved.bytes;res.writeHead(200,{'content-type':'text/csv; charset=utf-8','content-length':bytes.length,'x-export-sha256':saved.job.sha256,'content-disposition':`attachment; filename="${saved.job.filename}"`,'cache-control':'no-store'});res.end(bytes);return;}
  return reply(200,saved.job);
 }
 if(req.method==='GET'){
  if(parts[1]==='products'){if(mode==='catalog')return fail(503,'TEMPORARILY_UNAVAILABLE');const active=url.searchParams.get('is_active');return page([...products.values()].filter(p=>active===null||p.is_active===(active==='true')).sort((a,b)=>a.id.localeCompare(b.id)));}
  if(parts[1]==='reports'){
   reportRequests.push(url.pathname+url.search);
   if(mode==='http')return fail(503,'TEMPORARILY_UNAVAILABLE');
   if(mode==='budget')return fail(503,'REPORT_BUDGET_EXCEEDED');
   if(mode==='changed')return fail(503,'REPORT_CHANGED');
   if(mode==='disconnect'){res.destroy();return;}
   if(mode==='timeout')await delay(5300);if(mode==='slow')await delay(900);
   const start=url.searchParams.get('start_date'),end=url.searchParams.get('end_date'),pid=url.searchParams.get('product_id'),group=url.searchParams.get('group_by');
   const zero=()=>({amount_yen:0,sale_count:0,quantity:0});const total=zero(),buckets=new Map(),byProduct=new Map();
   for(let d=new Date(start+'T00:00:00Z');d<=new Date(end+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+1)){const k=d.toISOString().slice(0,group==='month'?7:10);if(!buckets.has(k))buckets.set(k,{bucket:k,...zero()});}
   for(const sale of sales.values()){
    if(sale.status!=='confirmed'||sale.sale_date<start||sale.sale_date>end)continue;
    const lines=sale.lines.filter(l=>!pid||l.product_id===pid);if(!lines.length)continue;
    const amount=lines.reduce((n,l)=>n+l.line_amount_yen,0),qty=lines.reduce((n,l)=>n+l.quantity,0),bucket=buckets.get(sale.sale_date.slice(0,group==='month'?7:10));
    for(const x of [total,bucket]){x.amount_yen+=amount;x.quantity+=qty;x.sale_count++;}
    const seen=new Set();for(const line of lines){if(!byProduct.has(line.product_id))byProduct.set(line.product_id,{product_id:line.product_id,...zero()});const row=byProduct.get(line.product_id);row.amount_yen+=line.line_amount_yen;row.quantity+=line.quantity;if(!seen.has(line.product_id)){row.sale_count++;seen.add(line.product_id);}}
   }
   const temporal=parts[2]==='sales';const body={start_date:start,end_date:end,...total,...(temporal?{group_by:group}:{}),rows:temporal?[...buckets.values()]:[...byProduct.values()].sort((a,b)=>a.product_id.localeCompare(b.product_id))};
   if(mode==='malformed')body.rows=[];
   if(mode==='mismatch'&&!temporal&&body.rows.length){body.amount_yen++;body.rows[0].amount_yen++;}
   return reply(200,body,{'cache-control':'no-store'});
  }
  if(url.pathname==='/sales'){
   if(mode==='http')return fail(503,'TEMPORARILY_UNAVAILABLE');if(mode==='budget')return fail(503,'QUERY_BUDGET_EXCEEDED');
   const start=url.searchParams.get('start_date'),end=url.searchParams.get('end_date'),pid=url.searchParams.get('product_id'),status=url.searchParams.get('status')||'all';
   const rows=[...sales.values()].filter(s=>s.sale_date>=start&&s.sale_date<=end&&(status==='all'||s.status===status)).sort((a,b)=>b.sale_date.localeCompare(a.sale_date)||b.id.localeCompare(a.id)).flatMap(s=>{const lines=s.lines.filter(l=>!pid||l.product_id===pid);if(!lines.length)return [];const {lines:_,...head}=s;return [{...head,matched_amount_yen:lines.reduce((sum,l)=>sum+l.line_amount_yen,0),matched_quantity:lines.reduce((sum,l)=>sum+l.quantity,0)}];});return page(rows);
  }
  if(parts[1]==='sales'){const sale=sales.get(parts[2]);if(!sale)return fail(404,'SALE_NOT_FOUND');if(parts[3]==='revisions')return page(histories.get(sale.id));if(mode==='malformed')return reply(200,{...sale,total_amount_yen:0},{etag:`"v${sale.version}"`});return reply(200,sale,{etag:`"v${sale.version}"`});}
 }
 let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);const key=req.headers['idempotency-key'];
 if(parts[1]==='products'){
  const old=products.get(parts[2]);if(req.method==='PATCH'&&req.headers['if-match']!==`"v${old?.version}"`)return fail(412,'VERSION_CONFLICT');
  const item=old?{...old,...body,version:old.version+1}:{...body,id:crypto.randomUUID(),is_active:true,version:1,created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z'};products.set(item.id,item);return reply(old?200:201,item,{etag:`"v${item.version}"`});
 }
 if(parts[1]==='exports'&&parts[2]==='sales'){
  exportWrites.push({key,body});
  if(mode==='ex_limit')return fail(422,'EXPORT_LIMIT_EXCEEDED');
  if(mode==='ex_503')return fail(503,'TEMPORARILY_UNAVAILABLE');
  let saved;const old=exportRecords.get(key);if(old){if(JSON.stringify(old.criteria)!==JSON.stringify(body))return fail(409,'IDEMPOTENCY_CONFLICT');saved=exportJobs.get(old.id);}
  else {
   const rows=[],ids=new Set();let amount=0,quantity=0;
   for(const sale of [...sales.values()].sort((a,b)=>a.sale_date.localeCompare(b.sale_date)||a.id.localeCompare(b.id))){if(sale.status!=='confirmed'||sale.sale_date<body.start_date||sale.sale_date>body.end_date)continue;for(const line of sale.lines){if(body.product_id&&line.product_id!==body.product_id)continue;rows.push([sale.id,sale.version,sale.sale_date,line.line_id,line.line_no,line.product_id,line.product_code,safeText(line.product_name),line.unit_price_yen,line.quantity,line.line_amount_yen,'JPY']);amount+=line.line_amount_yen;quantity+=line.quantity;ids.add(sale.id);}}
   const columns=['sale_id','sale_version','sale_date','line_id','line_no','product_id','product_code','product_name','unit_price_yen','quantity','line_amount_yen','currency'];
   const bytes=Buffer.from('\ufeff'+[columns,...rows].map(r=>r.map(x=>'"'+String(x).replaceAll('"','""')+'"').join(',')+'\r\n').join(''),'utf8');
   const job_id=crypto.randomUUID(),sha256=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');
   const job={job_id,status:'completed',criteria:body,created_at:'2026-12-06T00:00:00Z',completed_at:'2026-12-06T00:00:01Z',expires_at:'2026-12-07T00:00:01Z',download_url:`/exports/${job_id}/download`,filename:`sales-${job_id}.csv`,row_count:rows.length,byte_size:bytes.length,sha256,amount_yen:amount,sale_count:ids.size,quantity};saved={job,bytes};exportJobs.set(job_id,saved);exportRecords.set(key,{id:job_id,criteria:body});
  }
  if(mode==='ex_loss'){mode='success';res.destroy();return;}
  if(mode==='ex_bad')return reply(201,{...saved.job,download_url:'https://example.invalid/PRIVATE'},{'idempotency-replayed':String(!!old)});
  await delay(180);return reply(201,saved.job,{'idempotency-replayed':String(!!old)});
 }
 const cancel=parts[3]==='cancel';const old=sales.get(parts[2]);const fingerprint=JSON.stringify([req.method,url.pathname,req.headers['if-match'],body]);
 writes.push({key,body,method:req.method,path:url.pathname,etag:req.headers['if-match']});
 if(records.has(key)){const saved=records.get(key);if(saved.fingerprint!==fingerprint)return fail(409,'IDEMPOTENCY_CONFLICT');return reply(saved.status,saved.sale,{etag:`"v${saved.sale.version}"`,'idempotency-replayed':'true'});}
 if(parts[2]){if(!old)return fail(404,'SALE_NOT_FOUND');if(req.headers['if-match']!==`"v${old.version}"`)return fail(412,'VERSION_CONFLICT');if(old.status==='cancelled')return fail(409,'SALE_CANCELLED');}
 let sale;
 if(cancel)sale={...old,status:'cancelled',version:old.version+1};
 else{
  const lines=[];
  for(const [i,line] of body.lines.entries()){
   const saved=old?.lines.find(l=>l.line_id===line.line_id&&l.product_id===line.product_id);const product=products.get(line.product_id);
   if(!saved&&!product)return fail(404,'PRODUCT_NOT_FOUND');if(!saved&&!product.is_active)return fail(409,'PRODUCT_INACTIVE');
   lines.push({product_id:line.product_id,unit_price_yen:line.unit_price_yen,quantity:line.quantity,line_id:line.line_id||crypto.randomUUID(),line_no:i+1,product_code:saved?.product_code||product.code,product_name:saved?.product_name||product.name,line_amount_yen:line.unit_price_yen*line.quantity});
  }
  sale={id:old?.id||crypto.randomUUID(),sale_date:body.sale_date,currency:'JPY',status:'confirmed',version:old?old.version+1:1,total_amount_yen:lines.reduce((s,l)=>s+l.line_amount_yen,0),lines,created_at:old?.created_at||'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z'};
 }
 const revision={sale_id:sale.id,version:sale.version,operation:!old?'created':cancel?'cancelled':'corrected',actor_id:'local-admin',occurred_at:sale.updated_at,reason:old?body.reason:null,before:old||null,after:sale};
 sales.set(sale.id,sale);histories.set(sale.id,[...(histories.get(sale.id)||[]),revision]);const status=old?200:201;records.set(key,{fingerprint,status,sale});
 if((mode==='loss_patch'&&!cancel&&old)||(mode==='loss_cancel'&&cancel)){mode='success';res.destroy();return;}await delay(120);reply(status,sale,{etag:`"v${sale.version}"`,'idempotency-replayed':'false'});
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
      if (message.params.request.url.includes("/api/sales")) mutationNetwork.push(message.params.request);
    }
    else if (message.method === "Network.responseReceived" && message.params.response.url.includes("/api/sales")) mutationNetwork.push({status:message.params.response.status, headers:message.params.response.headers});
    else if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params);
  });
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await mkdir(resolve(out,"downloads"),{recursive:true});
  await send("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:resolve(out,"downloads")});
  await send("Emulation.setDeviceMetricsOverride", { width: 1365, height: 950, deviceScaleFactor: 1, mobile: false });
  const input=async(id,value,controlled=true)=>{
    if(controlled)await until(()=>evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});return e&&Object.keys(e).some(k=>k.startsWith('__reactProps$')&&typeof e[k]?.onChange==='function');})()`),'hydrated '+id);
    await evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});const proto=e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  };
  const click=async(text)=>{await until(()=>evaluate(`[...document.querySelectorAll('main button,main a')].some(e=>e.textContent===${JSON.stringify(text)}&&!e.disabled)`),'control '+text);await evaluate(`[...document.querySelectorAll('main button,main a')].find(e=>e.textContent===${JSON.stringify(text)}).click()`);};
  const submit=async(selector='.sale-form',twice=false)=>{await until(()=>evaluate(`document.querySelector('${selector} button[type=submit]')&&!document.querySelector('${selector} button[type=submit]').disabled`),'submit ready');await evaluate(`document.querySelector('${selector}').requestSubmit();`+(twice?`document.querySelector('${selector}').requestSubmit()` : ''));};
  const read=async(path)=>{const r=await fetch(apiUrl+path);assert(r.ok);return r.json();};
  const query='/exports?start_date=2025-12-31&end_date=2026-01-03';
  const posts=()=>browserRequests.filter(r=>r.method==='POST'&&new URL(r.url).pathname==='/api/exports');
  const make=async(twice=false)=>{await until(()=>evaluate("[...document.querySelectorAll('main button')].some(e=>['CSVを作成して保存','同じ要求で再試行'].includes(e.textContent)&&!e.disabled&&Object.keys(e).some(k=>k.startsWith('__reactProps$')&&typeof e[k]?.onClick==='function'))"),'hydrated export button');await evaluate("(()=>{const e=[...document.querySelectorAll('main button')].find(e=>['CSVを作成して保存','同じ要求で再試行'].includes(e.textContent));e.click();"+(twice?'e.click();':'')+'})()');};
  const csv=(bytes)=>{const text=bytes.toString('utf8').replace(/^\ufeff/,'');const rows=[];let row=[],value='',quoted=false;for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){value+='"';i++;}else quoted=!quoted;}else if(c===','&&!quoted){row.push(value);value='';}else if(c==='\r'&&!quoted&&text[i+1]==='\n'){row.push(value);rows.push(row);row=[];value='';i++;}else value+=c;}const head=rows.shift();return rows.map(r=>Object.fromEntries(head.map((h,i)=>[h,r[i]])));};
  const download=async()=>{const filename=await evaluate("document.getElementById('export-filename').textContent");assert(/^sales-[0-9a-f-]{36}\.csv$/.test(filename));const file=resolve(out,'downloads',filename);await rm(file,{force:true});await click('CSVをダウンロード');await until(()=>existsSync(file),'browser download');const bytes=await readFile(file);assert(bytes.subarray(0,3).equals(Buffer.from([239,187,191])));return {bytes,rows:csv(bytes)};};
  const reset=async()=>{await click('新しく出力する');await waitText('CSVを作成して保存');};
  await navigate(query);await make();await waitText('CSVを保存しました');await waitText('0明細・0件・数量0・税込￥0');assert.equal((await download()).rows.length,0);checks.push('empty_period_creates_header_only_csv_and_browser_download');
  const suffix=crypto.randomUUID().slice(0,8).toUpperCase();
  let coffee=await apiWrite('POST','/products',{code:'COFFEE17-'+suffix,name:'取引時のコーヒー',default_unit_price_yen:550});
  const risky='=SUM(1,2)"紅茶\n🍵';const tea=await apiWrite('POST','/products',{code:'TEA17-'+suffix,name:risky,default_unit_price_yen:330});
  const register=(date,lines)=>apiWrite('POST','/sales',{sale_date:date,lines});
  let primary=await register('2025-12-31',[{product_id:coffee.id,unit_price_yen:550,quantity:2},{product_id:tea.id,unit_price_yen:330,quantity:1}]);
  primary=await apiWrite('PATCH','/sales/'+primary.id,{sale_date:primary.sale_date,lines:primary.lines.map(l=>({line_id:l.line_id,product_id:l.product_id,unit_price_yen:l.unit_price_yen,quantity:1})),reason:'数量訂正'},'"v1"');
  const cancelled=await register('2026-01-01',[{product_id:tea.id,unit_price_yen:330,quantity:2}]);await apiWrite('POST','/sales/'+cancelled.id+'/cancel',{reason:'取消確認'},'"v1"');
  let other=await register('2026-01-02',[{product_id:coffee.id,unit_price_yen:550,quantity:1}]);
  await register('2026-01-03',[{product_id:coffee.id,unit_price_yen:0,quantity:1}]);
  for(const date of ['2025-12-30','2026-01-04'])await register(date,[{product_id:coffee.id,unit_price_yen:550,quantity:1}]);
  coffee=await apiWrite('PATCH','/products/'+coffee.id,{name:'現在のコーヒー',is_active:false},'"v1"');
  await navigate(query);const before=posts().length;await make(true);await waitText('4明細・3件・数量4・税込￥1,430');assert.equal(posts().length-before,1);checks.push('double_click_one_post_and_corrected_cancelled_1430_four_rows');
  const first=await download();assert.equal(first.rows.length,4);assert.equal(first.rows.reduce((n,r)=>n+Number(r.line_amount_yen),0),1430);assert.equal(first.rows.reduce((n,r)=>n+Number(r.quantity),0),4);assert.equal(new Set(first.rows.map(r=>r.sale_id)).size,3);assert(first.rows.some(r=>r.product_name==="'"+risky));assert(first.rows.some(r=>r.product_name==='取引時のコーヒー'));assert(!first.bytes.toString('utf8').includes('現在のコーヒー'));checks.push('downloaded_file_bom_crlf_totals_snapshot_and_quoted_formula_unicode');await screenshot('desktop-export');
  other=await apiWrite('PATCH','/sales/'+other.id,{sale_date:other.sale_date,lines:other.lines.map(l=>({line_id:l.line_id,product_id:l.product_id,unit_price_yen:l.unit_price_yen,quantity:2})),reason:'出力後訂正'},'"v1"');
  assert((await download()).bytes.equals(first.bytes));await reset();await make();await waitText('4明細・3件・数量5・税込￥1,980');checks.push('existing_file_immutable_after_correction_explicit_new_export_is_latest');
  await navigate('/dashboard?start_date=2025-12-31&end_date=2026-01-03&group_by=month');await waitText('￥1,980');
  other=await apiWrite('PATCH','/sales/'+other.id,{sale_date:other.sale_date,lines:other.lines.map(l=>({line_id:l.line_id,product_id:l.product_id,unit_price_yen:l.unit_price_yen,quantity:3})),reason:'表示後の訂正'},'"v2"');
  await make();await waitText('4明細・3件・数量6・税込￥2,530');await waitText('画面の集計取得後に売上が変更された可能性');checks.push('dashboard_csv_same_period_without_group_and_changed_totals_notice');
  await navigate(query);await input('export-product',tea.id,false);await evaluate("document.querySelector('.dashboard-form').requestSubmit()");await until(()=>evaluate(`location.search.includes('${tea.id}')&&!document.querySelector('.page-loading')`),'product condition form');await make();await waitText('1明細・1件・数量1・税込￥330');assert.equal((await download()).rows[0].product_id,tea.id);checks.push('native_product_filter_and_matching_csv_line_only');
  await navigate('/dashboard?start_date=2025-12-31&end_date=2026-01-03&group_by=month&product_id='+tea.id);await waitText('￥330');await make();await waitText('1明細・1件・数量1・税込￥330');const sent=JSON.parse(posts().at(-1).postData);assert.equal(sent.product_id,tea.id);assert(!('group_by' in sent));checks.push('dashboard_product_and_period_forwarded_without_aggregation_unit');
  await navigate(query+'&product_id=00000000-0000-4000-8000-999999999999');await make();await waitText('0明細・0件・数量0・税込￥0');checks.push('unknown_product_successful_empty_csv');
  await navigate('/exports?start_date=2024-01-01&end_date=2025-01-01');await waitText('366日以内');assert(!(await hasText('CSVを作成して保存')));await navigate(query+'&status=all');await waitText('出力条件を確認してください');checks.push('invalid_period_and_unknown_condition_have_no_create_action');
  other=await apiWrite('PATCH','/sales/'+other.id,{sale_date:other.sale_date,lines:other.lines.map(l=>({line_id:l.line_id,product_id:l.product_id,unit_price_yen:l.unit_price_yen,quantity:1})),reason:'検証値へ戻す'},'"v3"');
  if(!externalApi){
   await navigate(query);mode='ex_loss';await make();await waitText('CSVの処理を確認できませんでした');const uncertain=structuredClone(posts().at(-1));await make();await waitText('4明細・3件・数量4・税込￥1,430');const retried=posts().at(-1);const h=r=>Object.entries(r.headers).find(([k])=>k.toLowerCase()==='idempotency-key')?.[1];assert.equal(h(uncertain),h(retried));assert.equal(uncertain.postData,retried.postData);checks.push('lost_create_reply_retry_same_key_body_returns_original_export');
   await navigate(query);mode='ex_503';await make();await waitText('CSVの処理を確認できませんでした');const rejected=structuredClone(posts().at(-1));mode='success';await make();await waitText('CSVを保存しました');assert.equal(h(rejected),h(posts().at(-1)));checks.push('temporary_503_manual_retry_reuses_key_after_recovery');
   await navigate(query);mode='ex_limit';await make();await waitText('CSVの上限を超えました');assert(!(await hasText('CSVを保存しました')));assert(await hasText(requestId));checks.push('export_limit_safe_message_request_id_and_no_partial_download');
   await navigate(query);mode='ex_bad';await make();await waitText('CSVの処理を確認できませんでした');assert(!(await hasText('PRIVATE')));assert(!(await hasText('CSVを保存しました')));mode='success';await make();await waitText('CSVを保存しました');checks.push('untrusted_receipt_url_rejected_and_retry_recovers');
   mode='ex_corrupt';await click('CSVをダウンロード');await waitText('CSVの処理を確認できませんでした');mode='success';assert((await download()).rows.length===4);checks.push('corrupt_download_rejected_before_file_save_then_safe_retry');
   mode='ex_expired';await click('CSVをダウンロード');await waitText('CSVの取得期限が過ぎました');mode='success';await reset();await make();await waitText('CSVを保存しました');checks.push('expired_file_message_and_explicit_new_export');
   mode='catalog';await navigate(query);await waitText('商品名を取得できませんでした');await make();await waitText('4明細・3件・数量4・税込￥1,430');mode='success';checks.push('catalog_failure_still_exports_all_products');
  }
  const forbidden=await fetch(webUrl+'/api/exports',{method:'POST',headers:{Origin:'https://other.example','Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({start_date:'2025-12-31',end_date:'2026-01-03'})});assert.equal(forbidden.status,403);const denied=await fetch(webUrl+'/api/exports/00000000-0000-4000-8000-000000000001/download',{headers:{'Sec-Fetch-Site':'cross-site'}});assert.equal(denied.status,403);checks.push('cross_origin_create_and_download_rejected');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await navigate(query);await make();await waitText('CSVを保存しました');assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'));await screenshot('mobile-export');checks.push('390px_export_form_result_filename_no_document_overflow');
  assert.equal(exceptions.length,0);assert(!network.some(url=>url.startsWith(apiUrl)||url.startsWith('http://127.0.0.1:4566')));checks.push('same_origin_only_no_python_s3_browser_requests_or_js_exceptions');
  result = { check_count: checks.length, checks, synthetic_api: !externalApi,
    browser: "headless Chrome with isolated profile", viewport_widths: [1365, 390],
    runtime: "production Next.js", temporary_servers_stopped: true };

} catch (error) {
  await writeFile(resolve(out, "failure.json"), JSON.stringify({ checks, body: ws?.readyState === WebSocket.OPEN ? await evaluate("document.body.innerText") : null, mutationNetwork, writes, exceptions, reportRequests, exportWrites }, null, 2));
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
