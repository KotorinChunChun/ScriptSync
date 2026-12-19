vi.mock("../../src/confirmAction",()=>({confirmAction:vi.fn(async()=>true)}));
vi.mock("../../src/soundEffects",()=>({playCue:vi.fn(async()=>{})}));
import { beforeEach, afterEach, expect, it, vi } from "vitest";

const api=vi.hoisted(()=>({invoke:vi.fn(),listen:vi.fn(async(..._args:any[])=>()=>{})}));
vi.mock("@tauri-apps/api/core",()=>({invoke:api.invoke}));
vi.mock("@tauri-apps/api/event",()=>({listen:api.listen}));
let snapshot:any;
async function settle(){for(let i=0;i<40;i++)await Promise.resolve();}
async function tab(name:string){const b=[...document.querySelectorAll<HTMLButtonElement>("[data-tab]")].find(x=>x.textContent?.includes(name));expect(b).toBeTruthy();b!.click();await settle();}
function action(name:string){const buttons=[...document.querySelectorAll<HTMLButtonElement>("[data-action]")];const b=buttons.find(x=>x.textContent===name)||buttons.find(x=>name==='採用'?x.dataset.action==='select':x.textContent?.includes(name));expect(b).toBeTruthy();b!.click();}
beforeEach(()=>{api.listen.mockClear();vi.spyOn(HTMLMediaElement.prototype,"pause").mockImplementation(()=>{});vi.resetModules();vi.useFakeTimers();document.body.innerHTML='<div id="app"></div>';Object.defineProperty(window,"__TAURI_INTERNALS__",{value:{},configurable:true});snapshot={project:{title:"試験",generation:1,source_markdown:"# 部\n本文",script_lines:[{line:1,raw:"# 部",text:"部",enabled:true,kind:1,hierarchy:[1,0,0,0]},{line:2,raw:"本文",text:"本文",enabled:true,kind:0,hierarchy:[1,0,0,0]}],segments:[{id:"s1",text:"市場へ行きます。",source_text:"市場へ行きます。",kind:0,hierarchy:[1,0,0,0],revision:1,takes:[{id:"t1",status:"ready",duration:1.4,file:"takes/a.wav",hash:"hash",warning:""}],selected:"t1",kana:"いちばへいきます。",confirmed:true,mappings:[],corrections:[],comparisons:[],trim_start:0,trim_end:0,gap:0,skip:false}]},root:"test",busy:false,job:"",message:"保存済み",peak:.1,elapsed:0};api.invoke.mockReset();api.invoke.mockImplementation(async(_cmd:string,{action,payload}:any)=>{if(action==="state")return structuredClone(snapshot);if(action==="devices")return [{endpoint_id:"mic1",friendly_name:"試験マイク",is_default:true}];if(action==="waveform")return {peaks:Array.from({length:800},(_,i)=>(i%50)/50)};if(action==="markdown_preview")return {lines:snapshot.project.script_lines};if(action==="markdown_import")return {text:"# 部\n本文",lines:snapshot.project.script_lines};return null;});});
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();});

it('採用候補と最新の番号を分け、Ctrl+Enterは切替試聴したテイクを採用する',async()=>{
 vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue();
 const s=snapshot.project.segments[0];
 s.takes.push({...s.takes[0],id:"t2",status:"failed"},{...s.takes[0],id:"t3"});
 s.selected="t3";
 await import("../../src/main");await settle();await tab("録音");
 const pick=(id:string)=>document.querySelector<HTMLButtonElement>('[data-action="select"][data-id="'+id+'"]')!;
 expect(pick("t3").getAttribute("aria-keyshortcuts")).toBe("Control+Enter F4");
 document.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",altKey:true}));await settle();
 expect(pick("t1").closest(".take")?.classList.contains("adoption-target")).toBe(true);
 expect(pick("t1").textContent).toContain("Take 1");
 expect(pick("t1").getAttribute("aria-keyshortcuts")).toBe("Control+Enter");
 expect(pick("t3").getAttribute("aria-keyshortcuts")).toBe("F4");
 expect(pick("t3").closest(".take")?.textContent).toContain("採用中");
 expect(document.querySelector('[data-action="latest_adopt"]')?.textContent).toContain("Take 3");
 document.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true}));await settle();
 expect(api.invoke).toHaveBeenCalledWith("command",{action:"select",payload:{segment:"s1",take:"t1"}});
});

it.each([0,3,60])("延長%d秒の表示は録音状態で切り替わり、二度停止を送らない",async delay=>{
 const original=api.invoke.getMockImplementation()!;
 api.invoke.mockImplementation(async(c:string,args:any)=>{
  if(args.action==='record'){snapshot.busy=true;snapshot.job='recording';return null;}
  if(args.action==='stop'){snapshot.stop_scheduled=delay>0;if(!delay)snapshot.job='saving';return null;}
  return original(c,args);
 });
 const clock=vi.spyOn(performance,'now').mockReturnValue(1000);
 await import('../../src/main');await settle();await tab('録音');
 const extension=document.querySelector<HTMLInputElement>('#stop-extension')!;
 extension.value=String(delay);extension.dispatchEvent(new Event('change'));
 action('録音開始');await settle();action('停止して保存');await settle();
 const stop=()=>document.querySelector<HTMLButtonElement>('.record-controls [data-action=stop]')!;
 expect(stop().disabled).toBe(true);
 if(delay){
  expect(stop().textContent).toBe('あと '+delay+'.0 秒');
  clock.mockReturnValue(1600);await vi.advanceTimersByTimeAsync(100);
  expect(stop().textContent).toBe('あと '+(delay-.6).toFixed(1)+' 秒');
  stop().click();
  clock.mockReturnValue(1000+delay*1000);await vi.advanceTimersByTimeAsync(100);
  expect(stop().textContent).toBe('停止処理中…');
  snapshot.job='saving';await vi.advanceTimersByTimeAsync(700);
 }
 expect(stop().textContent).toBe('保存中…');
 expect(api.invoke.mock.calls.filter(x=>x[1]?.action==='stop')).toHaveLength(1);
 snapshot.busy=false;snapshot.job='';snapshot.stop_scheduled=false;
 await vi.advanceTimersByTimeAsync(700);
 expect(stop().textContent).toContain('停止して保存');
 expect(document.querySelector<HTMLButtonElement>('[data-action=record]')!.disabled).toBe(false);
 clock.mockRestore();
});
