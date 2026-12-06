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
const out = resolve(root, process.env.DAY14_RESULT_DIR || ".cache/day14-web");
await mkdir(out, { recursive: true });
await rm(resolve(out, "result.json"), { force: true });
await rm(resolve(out, "failure.json"), { force: true });
const chromePath = process.env.DAY14_CHROME_PATH ||
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome");
assert(existsSync(chromePath), "Set DAY14_CHROME_PATH to a Chrome executable");
const profile = await mkdtemp(resolve(out, "profile-"));
const externalApi = process.env.DAY14_API_URL;
let mode = "success";
const requestId = "00000000-0000-4000-8000-000000000099";
const products=new Map(),sales=new Map(),histories=new Map(),records=new Map();
const writes=[];
const api=externalApi?null:createServer(async(req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1');const parts=url.pathname.split('/');
 const reply=(status,value,headers={})=>{res.writeHead(status,{'content-type':'application/json','x-request-id':requestId,...headers});res.end(JSON.stringify(value));};
 const fail=(status,code)=>reply(status,{error:{code,message:'PRIVATE_INTERNAL_MESSAGE'}});
 const page=(items)=>{const cursor=url.searchParams.get('cursor');if(cursor&&!/^offset-[0-9]+$/.test(cursor)){fail(400,'INVALID_CURSOR');return;}
 const offset=cursor?Number(cursor.slice(7)):0,limit=Number(url.searchParams.get('limit')||10);reply(200,{items:items.slice(offset,offset+limit),next_cursor:items.length>offset+limit?'offset-'+(offset+limit):null});};
 if(url.pathname==='/health')return reply(200,{status:'ok'});
 if(req.method==='GET'){
  if(parts[1]==='products'){const active=url.searchParams.get('is_active');return page([...products.values()].filter(p=>active===null||p.is_active===(active==='true')).sort((a,b)=>a.id.localeCompare(b.id)));}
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
  await until(() => evaluate(`performance.timeOrigin !== ${previous} && document.readyState === "complete" && location.href === ${JSON.stringify(new URL(webUrl + path).href)}`), "new document ready");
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
  const input=async(id,value,controlled=true)=>{
    if(controlled)await until(()=>evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});return e&&Object.keys(e).some(k=>k.startsWith('__reactProps$')&&typeof e[k]?.onChange==='function');})()`),'hydrated '+id);
    await evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});const proto=e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  };
  const click=async(text)=>{await until(()=>evaluate(`[...document.querySelectorAll('main button,main a')].some(e=>e.textContent===${JSON.stringify(text)}&&!e.disabled)`),'control '+text);await evaluate(`[...document.querySelectorAll('main button,main a')].find(e=>e.textContent===${JSON.stringify(text)}).click()`);};
  const submit=async(selector='.sale-form',twice=false)=>{await until(()=>evaluate(`document.querySelector('${selector} button[type=submit]')&&!document.querySelector('${selector} button[type=submit]').disabled`),'submit ready');await evaluate(`document.querySelector('${selector}').requestSubmit();`+(twice?`document.querySelector('${selector}').requestSubmit()` : ''));};
  const read=async(path)=>{const r=await fetch(apiUrl+path);assert(r.ok);return r.json();};
  const query='/sales?start_date=2026-01-01&end_date=2026-01-31&status=all';
  const bodyOf=sale=>({sale_date:sale.sale_date,lines:sale.lines.map(l=>({line_id:l.line_id,product_id:l.product_id,unit_price_yen:l.unit_price_yen,quantity:l.quantity})),reason:'別操作での訂正'});
  await navigate(query);await waitText('該当する売上はありません');checks.push('empty_search_is_success');
  const suffix=crypto.randomUUID().slice(0,8).toUpperCase();
  let coffee=await apiWrite('POST','/products',{code:'COFFEE14-'+suffix,name:'取引時のコーヒー',default_unit_price_yen:550});
  const tea=await apiWrite('POST','/products',{code:'TEA14-'+suffix,name:'紅茶',default_unit_price_yen:330});
  let primary=await apiWrite('POST','/sales',{sale_date:'2026-01-01',lines:[{product_id:coffee.id,unit_price_yen:550,quantity:2},{product_id:tea.id,unit_price_yen:330,quantity:1}]});
  const others=[];for(let i=0;i<11;i++)others.push(await apiWrite('POST','/sales',{sale_date:'2026-01-03',lines:[{product_id:coffee.id,unit_price_yen:100+i,quantity:1}]}));
  await navigate(query);await waitText('次のページ');assert.equal(await evaluate("document.querySelectorAll('tbody tr').length"),10);await screenshot('desktop-search');
  await click('次のページ');await until(()=>evaluate("document.querySelectorAll('tbody tr').length===2"),'second page');checks.push('twelve_sales_ten_then_two_pages');
  await navigate('/sales');await waitText('検索条件');
  await input('search-start','2026-01-01',false);await input('search-end','2026-01-31',false);await input('search-product',tea.id,false);
  await evaluate("document.querySelector('.sale-search-form').requestSubmit()");await until(()=>evaluate(`location.search.includes(${JSON.stringify(tea.id)}) && document.querySelectorAll('tbody tr').length===1 && document.body.innerText.includes('￥1,430') && document.body.innerText.includes('￥330')`),'filtered row');
  assert(await hasText('￥1,430'));assert(await hasText('￥330'));checks.push('native_filter_form_preserves_total_and_matching_amount');
  await click('詳細');await waitText('売上詳細');await waitText('版1：登録');assert(await hasText('取引時のコーヒー'));assert.equal(await evaluate("document.getElementById('detail-sale-total').textContent"),'￥1,430');
  assert.equal(await evaluate("document.querySelectorAll('nav [aria-current=page]').length"),1);checks.push('detail_snapshot_history_and_single_active_navigation');
  coffee=await apiWrite('PATCH','/products/'+coffee.id,{name:'改名後のコーヒー',is_active:false},'"v1"');
  await navigate('/sales/'+primary.id+'/edit');await waitText('売上の訂正');await input('sale-line-1-quantity','1');
  const beforeInvalid=network.filter(u=>u.includes('/api/sales')).length;await submit();await waitText('空白だけでない理由を1〜500文字');assert.equal(network.filter(u=>u.includes('/api/sales')).length,beforeInvalid);
  await input('sale-date','2026-01-02');await input('change-reason','数量と計上日の訂正');const before=network.filter(u=>u.includes('/api/sales')).length;await submit('.sale-form',true);await waitText('保存が完了しました');await waitText('現在の版：2');
  primary=await read('/sales/'+primary.id);assert.equal(primary.total_amount_yen,880);assert.equal(primary.sale_date,'2026-01-02');assert.equal(primary.lines[0].product_name,'取引時のコーヒー');assert.equal(network.filter(u=>u.includes('/api/sales')).length-before,1);checks.push('inactive_snapshot_correction_date_move_reason_and_double_submit');
  await navigate('/sales/'+primary.id+'/edit');await waitText('売上の訂正');
  const oldVersion=primary.version;primary=await apiWrite('PATCH','/sales/'+primary.id,{...bodyOf(primary),reason:'別操作での変更'},`"v${oldVersion}"`);
  await input('change-reason','古い画面の操作');await input('sale-line-1-quantity','9');await submit();await waitText('別の操作で売上が更新されました');assert(await evaluate("document.getElementById('change-reason').matches(':disabled')"));await click('最新の売上を読み直す');await waitText('現在の版：3');assert.equal(await evaluate("document.getElementById('sale-line-1-quantity').value"),'1');checks.push('stale_etag_412_blocks_overwrite_and_reloads_current');
  await input('change-reason','明細追加と削除');await click('＋ 明細を追加');await input('sale-line-3-product',tea.id);await input('sale-line-3-quantity','2');await evaluate("document.querySelector('[aria-label=明細2を削除]').click()");await submit();await waitText('現在の版：4');primary=await read('/sales/'+primary.id);assert.equal(primary.total_amount_yen,1210);assert.equal(primary.lines.length,2);assert.equal(primary.lines[1].quantity,2);checks.push('correction_add_remove_reorders_lines_and_recalculates');
  if(!externalApi){
    await navigate('/sales/'+primary.id+'/edit');await waitText('売上の訂正');await input('change-reason','応答消失時の再送確認');mode='loss_patch';await submit();await waitText('登録結果を確認できませんでした');const first=structuredClone(writes.at(-1));const stored=await read('/sales/'+primary.id);await apiWrite('PATCH','/sales/'+primary.id,bodyOf(stored),'"v5"');await submit();await waitText('現在の版：6');assert.deepEqual(writes.at(-1),first);primary=await read('/sales/'+primary.id);assert.equal(primary.version,6);checks.push('correction_lost_reply_retries_same_key_body_etag_once');
  }
  while(primary.version<12)primary=await apiWrite('PATCH','/sales/'+primary.id,{...bodyOf(primary),reason:'履歴ページ確認'+primary.version},`"v${primary.version}"`);
  await navigate('/sales/'+primary.id);await waitText('履歴の次のページ');assert.equal(await evaluate("document.querySelectorAll('.revision-entry').length"),10);await click('履歴の次のページ');await until(()=>evaluate("document.querySelectorAll('.revision-entry').length===2"),'history page2');await waitText('版12：訂正');checks.push('history_ten_rows_next_page_before_after_and_reasons');
  await navigate('/sales/'+primary.id+'/cancel');await waitText('売上の取消');await submit('.cancel-form');await waitText('取消内容を確認し');await input('cancel-reason','誤登録のため取消');await until(()=>evaluate("!!document.getElementById('cancel-confirm')"),'checkbox');await evaluate("document.getElementById('cancel-confirm').click()");
  if(!externalApi)mode='loss_cancel';
  await submit('.cancel-form',true);
  if(!externalApi){await waitText('取消結果を確認できませんでした');const first=structuredClone(writes.at(-1));assert(await evaluate("document.getElementById('cancel-reason').matches(':disabled')"));await submit('.cancel-form');await waitText('現在の版：13');assert.deepEqual(writes.at(-1),first);checks.push('cancel_lost_reply_same_key_body_etag_one_revision');}else await waitText('現在の版：13');
  primary=await read('/sales/'+primary.id);assert.equal(primary.status,'cancelled');assert.equal(primary.total_amount_yen,1210);assert(!(await evaluate("[...document.querySelectorAll('main a')].some(a=>a.textContent==='売上を訂正'||a.textContent==='売上を取消')")));checks.push('cancel_confirmation_reason_preserves_amount_and_removes_actions');
  let competing=others[1];await navigate('/sales/'+competing.id+'/cancel');await waitText('売上の取消');
  await input('cancel-reason','古い取消画面からの操作');await evaluate("document.getElementById('cancel-confirm').click()");
  competing=await apiWrite('PATCH','/sales/'+competing.id,bodyOf(competing),'"v1"');await submit('.cancel-form');await waitText('別の操作で売上が更新されました');assert(await evaluate("document.getElementById('cancel-reason').matches(':disabled')"));await click('最新の売上を読み直す');await waitText('現在の版：2');assert.equal((await read('/sales/'+competing.id)).status,'confirmed');checks.push('stale_cancel_412_does_not_cancel_new_version');
  await navigate('/sales/'+primary.id+'/edit');await waitText('取消済みの売上は訂正できません');assert.equal(await evaluate("document.querySelectorAll('.sale-form').length"),0);
  await navigate(query+'&product_id='+tea.id+'&status=cancelled');await waitText('検索条件を確認してください');
  await navigate('/sales?start_date=2026-01-01&end_date=2026-01-31&product_id='+tea.id+'&status=cancelled');await until(()=>evaluate("document.querySelectorAll('tbody tr').length===1"),'cancelled filter');
  await navigate('/sales?start_date=2026-01-01&end_date=2026-01-31&product_id='+tea.id+'&status=confirmed');await waitText('該当する売上はありません');checks.push('cancelled_edit_block_and_status_filters');
  await navigate(query+'&cursor=invalid');await waitText('ページの有効期限が切れたか、条件が変わりました');await click('一覧を最初から取得');await waitText('次のページ');
  await navigate('/sales/'+primary.id+'?history_cursor=invalid');await waitText('履歴のページ指定を確認してください');assert(await hasText('￥1,210'));checks.push('list_and_history_invalid_cursor_reset_preserves_current_record');
  await navigate('/sales?start_date=2024-01-01&end_date=2025-01-01');await waitText('検索期間は366日以内');checks.push('invalid_period_rejected_before_list_request');
  if(!externalApi){mode='http';await navigate(query);await waitText('データを取得できませんでした');assert(await hasText(requestId));assert(!(await hasText('PRIVATE_INTERNAL_MESSAGE')));mode='success';await click('最新の状態に更新');await waitText('次のページ');mode='budget';await navigate(query);await waitText('検索範囲を小さくして再検索');mode='malformed';await navigate('/sales/'+primary.id);await waitText('データを取得できませんでした');mode='success';checks.push('503_recovery_read_budget_and_malformed_detail_safe_errors');}
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  for(const [path,name,text] of [[query,'mobile-search','検索条件'],['/sales/'+primary.id,'mobile-detail','変更履歴'],['/sales/'+others[0].id+'/edit','mobile-edit','売上の訂正'],['/sales/'+others[0].id+'/cancel','mobile-cancel','売上の取消']]){await navigate(path);await waitText(text);assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'));await screenshot(name);}
  checks.push('390px_search_detail_correction_cancel_no_document_overflow');
  await navigate('/sales/not-an-id');await waitText('ページが見つかりません');await navigate('/sales/00000000-0000-4000-8000-999999999999');await waitText('ページが見つかりません');checks.push('invalid_and_missing_sale_404');
  const forbidden=await fetch(webUrl+'/api/sales/'+primary.id+'/cancel',{method:'POST',headers:{Origin:'https://other.example','Content-Type':'application/json','Idempotency-Key':crypto.randomUUID(),'If-Match':'"v13"'},body:JSON.stringify({reason:'送信しない'})});assert.equal(forbidden.status,403);checks.push('cross_origin_mutation_rejected');
  assert.equal(exceptions.length,0);assert(!network.some(url=>url.startsWith(apiUrl)));checks.push('same_origin_browser_requests_and_no_javascript_exceptions');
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
