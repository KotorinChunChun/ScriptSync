/** 通常の開発画面だけをloopbackで確認する。攻撃リクエスト・実データは使わない。 */
import {createServer} from 'vite';
import {chromium} from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const version=JSON.parse(await fs.readFile('dev/msix-version.json','utf8'));
const out=path.resolve(`dev/history/v${version.applicationVersion}.${version.revision}/logs/dev-smoke-${new Date().toISOString().replaceAll(':','-')}`);
await fs.mkdir(out,{recursive:true});
const server=await createServer({mode:'web',server:{host:'127.0.0.1',port:0,strictPort:false},logLevel:'warn'});
let browser,page;const checks=[],errors=[],blocked=[];
try{
 await server.listen();const base=`http://127.0.0.1:${server.httpServer.address().port}`;
 assert.equal(server.config.server.host,'127.0.0.1');assert.notEqual(server.config.server.hmr,false);
 browser=await chromium.launch({channel:'msedge',headless:true});
 const context=await browser.newContext();
 await context.route('**/*',route=>{const host=new URL(route.request().url()).hostname;if(host==='127.0.0.1')return route.continue();blocked.push(host);return route.abort();});
 page=await context.newPage();page.setDefaultTimeout(90_000);page.on('pageerror',error=>errors.push(error.message));
 await page.goto(base,{waitUntil:'domcontentloaded',timeout:120_000});await page.locator('[data-action=new]').first().click();await page.locator('#markdown-source').waitFor();checks.push('通常の開発画面と新規プロジェクト');
 await page.locator('[data-action=script_empty]').click();
 await page.locator('#markdown-source').fill('合成台本の前半です。\n合成台本の後半です。');
 await page.waitForTimeout(900);await page.locator('[data-action=script_approve_all]').click();await page.waitForTimeout(300);await page.locator('[data-action=script_commit]').click();
 await page.locator('[data-tab=recording]').click();await page.getByText('合成台本の前半です。',{exact:true}).first().waitFor();checks.push('合成台本の承認・確定と録音画面');
 await page.reload({waitUntil:'domcontentloaded',timeout:120_000});await page.locator('[data-tab=recording]').waitFor();await page.locator('[data-tab=recording]').click();await page.getByText('合成台本の前半です。',{exact:true}).first().waitFor();checks.push('再読込後も台本保持');
 assert.deepEqual(errors,[]);assert.deepEqual(blocked,[]);
 await fs.writeFile(path.join(out,'result.json'),JSON.stringify({outcome:'passed',checks,errors,externalRequests:blocked,loopbackOnly:true,headless:true},null,2));
 console.log(`成功: 開発画面 ${checks.length}項目 / ${out}`);
}catch(error){
 await fs.writeFile(path.join(out,'result.json'),JSON.stringify({outcome:'failed',checks,errors,externalRequests:blocked,error:String(error),body:await page?.locator('body').innerText().catch(()=>''),loopbackOnly:true,headless:true},null,2));
 throw error;
}finally{await browser?.close();await server.close();}
