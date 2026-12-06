// Sales dashboard: isolated production Next.js/Chrome and synthetic or disposable real API.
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
const out = resolve(root, process.env.DAY16_RESULT_DIR || ".cache/day16-web");
await mkdir(out, { recursive: true });
await rm(resolve(out, "result.json"), { force: true });
await rm(resolve(out, "failure.json"), { force: true });
const chromePath = process.env.DAY16_CHROME_PATH ||
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome");
assert(existsSync(chromePath), "Set DAY16_CHROME_PATH to a Chrome executable");
const profile = await mkdtemp(resolve(out, "profile-"));
const externalApi = process.env.DAY16_API_URL;
let mode = "success";
const requestId = "00000000-0000-4000-8000-000000000099";
const products=new Map(),sales=new Map(),histories=new Map(),records=new Map();
const writes=[],reportRequests=[];
const api=externalApi?null:createServer(async(req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1');const parts=url.pathname.split('/');
 const reply=(status,value,headers={})=>{res.writeHead(status,{'content-type':'application/json','x-request-id':requestId,...headers});res.end(JSON.stringify(value));};
 const fail=(status,code)=>reply(status,{error:{code,message:'PRIVATE_INTERNAL_MESSAGE'}});
 const page=(items)=>{const cursor=url.searchParams.get('cursor');if(cursor&&!/^offset-[0-9]+$/.test(cursor)){fail(400,'INVALID_CURSOR');return;}
 const offset=cursor?Number(cursor.slice(7)):0,limit=Number(url.searchParams.get('limit')||10);reply(200,{items:items.slice(offset,offset+limit),next_cursor:items.length>offset+limit?'offset-'+(offset+limit):null});};
 if(url.pathname==='/health')return reply(200,{status:'ok'});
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
      network.push(message.params.request.url);
      if (message.params.request.url.includes("/api/sales")) mutationNetwork.push(message.params.request);
    }
    else if (message.method === "Network.responseReceived" && message.params.response.url.includes("/api/sales")) mutationNetwork.push({status:message.params.response.status, headers:message.params.response.headers});
    else if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params);
  });
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1365, height: 950, deviceScaleFactor: 1, mobile: false });
  const input=async(id,value,controlled=true)=>{
    if(controlled)await until(()=>evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});return e&&Object.keys(e).some(k=>k.startsWith('__reactProps$')&&typeof e[k]?.onChange==='function');})()`),'hydrated '+id);
    await evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});const proto=e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  };
  const click=async(text)=>{await until(()=>evaluate(`[...document.querySelectorAll('main button,main a')].some(e=>e.textContent===${JSON.stringify(text)}&&!e.disabled)`),'control '+text);await evaluate(`[...document.querySelectorAll('main button,main a')].find(e=>e.textContent===${JSON.stringify(text)}).click()`);};
  const submit=async(selector='.sale-form',twice=false)=>{await until(()=>evaluate(`document.querySelector('${selector} button[type=submit]')&&!document.querySelector('${selector} button[type=submit]').disabled`),'submit ready');await evaluate(`document.querySelector('${selector}').requestSubmit();`+(twice?`document.querySelector('${selector}').requestSubmit()` : ''));};
  const read=async(path)=>{const r=await fetch(apiUrl+path);assert(r.ok);return r.json();};
  const query='/dashboard?start_date=2025-12-31&end_date=2026-01-03&group_by=day';
  const metric=async(id)=>evaluate(`document.getElementById('${id}')?.textContent`);
  const cards=async(amount,count,quantity)=>{assert.equal(await metric('metric-amount'),amount);assert.equal(await metric('metric-sales'),count+'件');assert.equal(await metric('metric-quantity'),String(quantity));};
  await navigate(query);await waitText('対象期間の有効な売上はありません');await cards('￥0',0,0);assert(!(await hasText('データを取得できませんでした')));checks.push('empty_period_is_successful_zero_not_connection_error');
  const suffix=crypto.randomUUID().slice(0,8).toUpperCase();
  let coffee=await apiWrite('POST','/products',{code:'COFFEE16-'+suffix,name:'取引時のコーヒー',default_unit_price_yen:550});
  const tea=await apiWrite('POST','/products',{code:'TEA16-'+suffix,name:'紅茶',default_unit_price_yen:330});
  const register=(date,lines)=>apiWrite('POST','/sales',{sale_date:date,lines});
  let primary=await register('2025-12-31',[{product_id:coffee.id,unit_price_yen:550,quantity:2},{product_id:tea.id,unit_price_yen:330,quantity:1}]);
  primary=await apiWrite('PATCH','/sales/'+primary.id,{sale_date:primary.sale_date,lines:primary.lines.map(l=>({line_id:l.line_id,product_id:l.product_id,unit_price_yen:l.unit_price_yen,quantity:1})),reason:'数量訂正'},'"v1"');
  const cancelled=await register('2026-01-01',[{product_id:tea.id,unit_price_yen:330,quantity:2}]);await apiWrite('POST','/sales/'+cancelled.id+'/cancel',{reason:'取消確認'},'"v1"');
  let other=await register('2026-01-02',[{product_id:coffee.id,unit_price_yen:550,quantity:1}]);
  await register('2026-01-03',[{product_id:coffee.id,unit_price_yen:0,quantity:1}]);
  for(const date of ['2025-12-30','2026-01-04'])await register(date,[{product_id:coffee.id,unit_price_yen:550,quantity:1}]);
  coffee=await apiWrite('PATCH','/products/'+coffee.id,{name:'現在のコーヒー',is_active:false},'"v1"');
  await navigate(query);await waitText('￥1,430');await cards('￥1,430',3,4);assert.equal(await evaluate("document.querySelectorAll('#report-time-table tbody tr').length"),4);assert(await hasText('現在のコーヒー'));assert(await hasText('無効'));checks.push('corrected_latest_cancel_exclusion_zero_fill_and_1430_three_sales_four_items');
  assert.equal(await evaluate("document.querySelectorAll('nav [aria-current=page]').length"),1);assert.equal(await evaluate("document.querySelector('svg[role=img] title').textContent"),'日別の売上推移');assert.equal(await evaluate("document.querySelectorAll('svg rect').length"),4);await screenshot('desktop-dashboard');checks.push('single_active_navigation_accessible_svg_and_exact_table');
  const productRows=await evaluate("[...document.querySelectorAll('#report-product-table tbody tr')].map(r=>r.innerText)");assert(productRows.some(r=>r.includes('￥1,100')&&r.includes('現在のコーヒー')));assert(productRows.some(r=>r.includes('￥330')&&r.includes('紅茶')));checks.push('product_totals_and_overlapping_counts_not_summed_to_global_count');
  await input('dashboard-group','month',false);await evaluate("document.querySelector('.dashboard-form').requestSubmit()");await until(()=>evaluate("location.search.includes('group_by=month')&&document.querySelectorAll('#report-time-table tbody tr').length===2"),'month form');await cards('￥1,430',3,4);assert(await evaluate("document.getElementById('report-time-table').textContent.includes('￥880')&&document.getElementById('report-time-table').textContent.includes('￥550')"));checks.push('native_month_form_preserves_period_and_clips_year_boundary');
  await input('dashboard-product',tea.id,false);await evaluate("document.querySelector('.dashboard-form').requestSubmit()");await until(()=>evaluate(`location.search.includes('${tea.id}')&&document.getElementById('metric-amount')?.textContent==='￥330'`),'product filter');await cards('￥330',1,1);await input('dashboard-group','day',false);await evaluate("document.querySelector('.dashboard-form').requestSubmit()");await until(()=>evaluate("document.querySelectorAll('#report-time-table tbody tr').length===4"),'filter persists');assert.equal(await evaluate("document.getElementById('dashboard-product').value"),tea.id);checks.push('product_filter_330_one_sale_preserved_on_group_change');
  await navigate(query+'&product_id='+coffee.id);await cards('￥1,100',3,3);assert(await hasText('現在のコーヒー'));checks.push('inactive_product_history_remains_in_filter_and_totals');
  await navigate(query+'&product_id=00000000-0000-4000-8000-999999999999');await waitText('対象期間の有効な売上はありません');assert.equal(await evaluate("document.getElementById('dashboard-product').value"),'00000000-0000-4000-8000-999999999999');checks.push('unknown_product_is_zero_and_selection_is_preserved');
  await navigate('/dashboard?start_date=2026-01-03&end_date=2026-01-03&group_by=day');await cards('￥0',1,1);assert(!(await hasText('対象期間の有効な売上はありません')));checks.push('zero_yen_sale_is_one_sale_not_empty');
  const before=reportRequests.length;await navigate('/dashboard?start_date=2024-01-01&end_date=2025-01-01');await waitText('366日以内');await navigate(query+'&group_by=month');await waitText('集計条件を確認してください');if(!externalApi)assert.equal(reportRequests.length,before);checks.push('invalid_367_day_and_repeated_query_rejected_before_report_fetch');
  await navigate(query);await cards('￥1,430',3,4);other=await apiWrite('PATCH','/sales/'+other.id,{sale_date:other.sale_date,lines:other.lines.map(l=>({line_id:l.line_id,product_id:l.product_id,unit_price_yen:l.unit_price_yen,quantity:2})),reason:'更新の確認'},'"v1"');await click('最新の状態に更新');await until(()=>evaluate("document.getElementById('metric-amount')?.textContent==='￥1,980'"),'refresh newer report');await cards('￥1,980',3,5);checks.push('refresh_fetches_again_and_reflects_later_correction');
  await apiWrite('PATCH','/sales/'+other.id,{sale_date:other.sale_date,lines:other.lines.map(l=>({line_id:l.line_id,product_id:l.product_id,unit_price_yen:l.unit_price_yen,quantity:1})),reason:'検証値へ戻す'},'"v2"');
  if(!externalApi){
   for(const [testMode,label] of [['http','データを取得できませんでした'],['budget','集計範囲を小さくして再実行してください'],['changed','集計結果をそろえて取得できませんでした'],['mismatch','集計結果をそろえて取得できませんでした'],['malformed','データを取得できませんでした'],['disconnect','データを取得できませんでした'],['timeout','データを取得できませんでした']]){
    mode=testMode;await navigate(query);await waitText(label);assert.equal(await metric('metric-amount'),undefined);assert(!(await hasText('PRIVATE_INTERNAL_MESSAGE')));if(['http','budget','changed'].includes(testMode))assert(await hasText(requestId));checks.push(testMode+'_report_failure_no_partial_or_zero_totals');
   }
   mode='catalog';await navigate(query);await cards('￥1,430',3,4);assert(await hasText(coffee.id));assert(await hasText('商品名を取得できませんでした'));checks.push('catalog_failure_keeps_valid_report_with_id_fallback');
   mode='success';await click('最新の状態に更新');await waitText('現在のコーヒー');checks.push('recovery_refresh_restores_catalog_and_report');
   mode='slow';await send('Page.navigate',{url:webUrl+query});await waitText('読み込');await waitText('￥1,430');mode='success';checks.push('streaming_loading_then_report_success');
   assert(reportRequests.filter(u=>u.startsWith('/reports/products')).every(u=>!new URL(u,apiUrl).searchParams.has('group_by')));checks.push('product_report_omits_temporal_group_query');
  }
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await navigate(query);await waitText('￥1,430');assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'));await evaluate("document.querySelector('.report-details').open=true");assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'));await screenshot('mobile-dashboard');checks.push('390px_cards_chart_tables_no_document_overflow');
  assert.equal(exceptions.length,0);assert(!network.some(url=>url.startsWith(apiUrl)));checks.push('server_only_report_fetch_no_browser_python_requests_or_js_exceptions');
  result = { check_count: checks.length, checks, synthetic_api: !externalApi,
    browser: "headless Chrome with isolated profile", viewport_widths: [1365, 390],
    runtime: "production Next.js", temporary_servers_stopped: true };

} catch (error) {
  await writeFile(resolve(out, "failure.json"), JSON.stringify({ checks, body: ws?.readyState === WebSocket.OPEN ? await evaluate("document.body.innerText") : null, mutationNetwork, writes, exceptions, reportRequests }, null, 2));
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
