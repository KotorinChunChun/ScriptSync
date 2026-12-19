const browserMode=import.meta.env.MODE==='web';
const browserBackend=browserMode?import('./web/backend').then(m=>m.webBackend!):undefined;
import {improvementDiff,type AiReview} from './aiReview';
import {asrPanel, button, qualityMessage, recordingAsr, recordingView, reviewView, statusName} from "./segmentView";
import './aiReview.css';
import {createNavigationFollower} from './navigationFollow';
import {showTransientError} from './transientError';
import {installNativeAudio,registerNativeAudio,stopNativeAudio} from "./nativeAudio";
import {openCloudUpload} from "./cloudUploadView";
import {chooseExchange,mapExchange,type ExchangePreview} from "./exchangeView";
import {openSettings,hasUnsavedSettings,saveOpenSettings} from "./settingsView";
import {feedbackSource} from "./recordingFeedback";
import type { Take, Segment, Snapshot } from "./models";
import { escapeHtml as esc } from "./html";
import {waveAmplitude} from "./waveScale";
import {bindTakeTrim,isTakeTrimDirty,discardTakeTrim,guardTakeTrimMove,updateTakeTrimPlayback} from "./takeTrim";
import {bindTakeJoin} from "./takeJoin";
import "./takeJoin.css";
import {reviewRows,resolveReview,type Decision} from "./scriptReview";
import {importedSource, sourceMapping, makeDraft, updateParsedLines, sourcePayload, unresolved as unresolvedSource, reorder, readingLines, reorderReading, type ScriptSource, type SourceDraft} from "./scriptSources";
import {openArchiveManager} from "./recordingArchives";
import {bindLegacySources} from "./legacySources";
import "./scriptWorkspace.css";
import {fullDiffHtml} from "./fullScriptDiff";
import {bindPointerReorder} from "./pointerReorder";
import "./takeTrim.css";
import {playCue} from "./soundEffects";
import {installReloadProtection} from "./reloadProtection";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "./style.css";
import {readingTestHint} from "./readingTest";
import { exportView as modernExportView, bindExportView, resetExportDraft,hasUnsavedExportDraft,saveExportDraft,type ExportDurationSummary } from "./exportView";
import "./exportView.css";
import "./navigation.css";
import "./buttonSizes.css";
import {confirmAction} from "./confirmAction";
import './popupDialog';
import {createCloseGuard} from './closeGuard';
import {installManagement} from './management';
import {filterFor, matchesSegment, optionsFor, recordingNavigationRows, renderSegmentTree, renderSourceTree, renderStageBar, resetNavigation, saveScroll, scrollFor, setCollapsed, setFilter, type Stage} from "./navigation";
const followNavigation=createNavigationFollower();
let aiReview:AiReview|null=null;
let approvingAi=false;
let scriptFontSize=24;try{scriptFontSize=Math.max(16,Math.min(40,Number(localStorage.getItem('scriptsync.scriptFontSize'))||24));}catch{}
const root=document.querySelector<HTMLDivElement>("#app")!;
let state:Snapshot={project:null,root:null,busy:false,job:"",message:"",peak:0,elapsed:0};
let selected="",tab="script",devices:{endpoint_id:string;friendly_name:string;is_default:boolean}[]=[],endpoint="",playingUrl="",playingTake="";
const batchSelected=new Set<string>();const listenRanges=new Map<string,{start:number;end:number}>();
const takeWaveCache=new Map<string,number[]>();
let revisionGeneration=-1, revisionText="";let wave:{duration:number;peaks:number[];suggested_gain:number;rms_db:number;peak_db:number}|null=null;
let playingOffset=0;let recordingSegment="";let startingRecording=false;let recordedBefore=new Set<string>();let uiReady=false;
let recordingDuration:ExportDurationSummary|undefined,recordingDurationGeneration=-1,recordingDurationPending=false,recordingDurationError="";
const recordingEditors=new Set<string>();
const recordingEditorKey=()=>`${state.root}:${selected}`;
let focusTake="";let improvingText=false;let recordingEditVersion=0;let recordingViewVersion=0;let recordingViewKey="";
let qualityRequest:{take:string;warning:string}|null=null;
let projectNameEditing=false,projectNameValue="",projectNamePending=false;
let generation=-1;let busy=false;let dialogAction="";let deleteRequest="";let continuousRecording=false;let pendingRerecord="";
let navigationRenderedStage:Stage="script"; let stopExtension=0;
const drafts=new Map<string,Record<string,string>>();let renderedKey="";
const desktop="__TAURI_INTERNALS__"in window;
const value=(id:string)=>(document.getElementById(id) as HTMLInputElement)?.value??"";
const num=(id:string)=>Number(value(id));
const activeSegments=()=>state.project?.segments.filter(s=>!s.skip)??[];
const current=()=>state.project?.segments.find(s=>s.id===selected&&!s.skip);
const pendingProjectWrites=new Set<Promise<unknown>>();
async function rpc<T=unknown>(action:string,payload:unknown={}):Promise<T>{if(browserBackend)return (await browserBackend).rpc<T>(action,payload);if(!desktop)throw new Error("閲覧プレビューです。保存・録音はデスクトップアプリで操作してください。");const pending=invoke<T>("command",{action,payload});const writing=["recording_draft","script_draft","take_note","take_score","project_rename","settings_save","save_project","export_settings"].includes(action);if(writing)pendingProjectWrites.add(pending);let result:T;try{result=await pending;}finally{pendingProjectWrites.delete(pending);}if(action==="audio"&&typeof result==="string"){const v=payload as {file:string;hash:string};registerNativeAudio(result,v.file,v.hash);}return result;}
function notice(message:string,error=false){const el=document.getElementById("notice");if(el){el.textContent=message;el.classList.toggle("error",error);}}
let draftSave:Promise<void>=Promise.resolve();
let managementInstalled:Promise<void>=Promise.resolve();
let managedClosing=false;
async function act(action:string,payload:unknown={}){
 if(action!=="stop"&&action!=="cancel_record")await draftSave;
 if(["new","open"].includes(action)&&!await guardTakeTrimMove(()=>{}))return false;
 if(busy)return false;busy=true;
 const dialog=({new:"新しいプロジェクトの保存先を選択しています",open:"ScriptSyncプロジェクトを選択しています",markdown_import:"台本ファイルを選択しています",import_script:"台本ファイルを選択しています",talk_inspect:"Talkプロジェクトを選択しています"}as Record<string,string>)[action]??"";
 if(dialog){dialogAction=dialog;render();}
 try{if(["new","open"].includes(action))await endContinuous();await rpc(action,payload);if(["new","open"].includes(action)){resetExportDraft();pendingExchange=null;recordingFeedbackPending.clear();sourceRoot=undefined;sourceBaselines.clear();projectNameEditing=false;tab="script";}if(action==="delete_take")discardTakeTrim((payload as {take:string}).take);await refresh(true);return true;}
 catch(e){state.message=String(e);if(action==="record"||action==="stop")state.recording_error=String(e);if(["record","select","stop"].includes(action))await endContinuous();return false;}
 finally{busy=false;dialogAction="";render();}
}
if(desktop)installNativeAudio(rpc,(message)=>notice(message,true));
function player(){return document.getElementById("player") as HTMLAudioElement;}
function clock(seconds:number){if(!Number.isFinite(seconds)||seconds<0)seconds=0;const whole=Math.floor(seconds);return `${Math.floor(whole/60)}:${String(whole%60).padStart(2,"0")}`;}
function recordingDurationHtml(){if(recordingDurationError)return `<span class="recording-duration warning">合計時間を計算できません</span>`;if(!recordingDuration)return `<span class="recording-duration muted">合計時間を計算中…</span>`;return `<span class="recording-duration">見込み <strong>${clock(recordingDuration.total_seconds)}</strong>（音声 ${clock(recordingDuration.audio_seconds)} ＋ 待ち ${clock(recordingDuration.wait_total_seconds)}）${recordingDuration.unselected_count?` ／ 未採用 ${recordingDuration.unselected_count}件`:''}</span>`;}
async function refreshRecordingDuration(){const project=state.project;if(!project||recordingDurationPending||recordingDurationGeneration===project.generation)return;const rootKey=state.root,generation=project.generation;recordingDurationPending=true;try{const result=await rpc<ExportDurationSummary>('duration_summary',{});if(state.root!==rootKey)return;recordingDuration=result;recordingDurationGeneration=generation;recordingDurationError='';if(tab==='recording')render();}catch(error){if(state.root===rootKey){recordingDuration=undefined;recordingDurationGeneration=generation;recordingDurationError=String(error);if(tab==='recording')render();}}finally{recordingDurationPending=false;}}
installReloadProtection(()=>{void playCue("invalid");},()=>tab==="recording"&&desktop);
function syncTakePlayback(){
 root.querySelectorAll<HTMLButtonElement>('[data-action="play"][data-take]').forEach(button=>{
  const active=playingTake===button.dataset.take&&!player()?.paused;
  button.textContent=active?"一時停止":"視聴";button.setAttribute("aria-pressed",String(active));
 });
 root.querySelectorAll<HTMLButtonElement>('[data-trim-preview]').forEach(b=>{const suffix=b.dataset.shortcut??"";b.textContent=(playingTake===b.dataset.trimPreview&&!player()?.paused?"停止":"試聴")+suffix;});
}
function stopTakePlayback(take:string){if(playingTake===take&&!player()?.paused){player().pause();syncTakePlayback();return true;}return false;}
function updateTakeProgress(){if(!playingTake)return;const audio=player(),head=document.getElementById(`take-playhead-${playingTake}`);const duration=current()?.takes.find(t=>t.id===playingTake)?.duration||audio?.duration||0;if(head&&audio)head.style.left=`${duration?Math.min(100,((audio.currentTime||0)+playingOffset)/duration*100):0}%`;updateTakeTrimPlayback(playingTake);}
async function play(file:string,hash:string,take="",offset=0,limit?:number,loop=false){try{player().pause();player().ontimeupdate=null;player().loop=loop;playingTake=take;playingOffset=offset;notice("音声を読み込んでいます…");playingUrl=await rpc<string>("audio",{file,hash});player().src=playingUrl;player().ontimeupdate=()=>{if(limit!==undefined&&player().currentTime>=limit){if(loop){player().currentTime=offset;}else{player().pause();player().currentTime=limit;}}updateTakeProgress();};player().onended=()=>{updateTakeProgress();syncTakePlayback();};await player().play();updateTakeProgress();syncTakePlayback();notice(loop?"反復試聴中":"再生中");}catch(e){notice(String(e),true);}}
function renderRecordingAsrCards(segment:Segment|undefined){if(!segment)return;segment.takes.filter(take=>take.status==='ready').forEach(take=>document.querySelector(`[data-take-duration="${take.id}"]`)?.insertAdjacentHTML('afterend',recordingAsr(segment,take,state.recording_asr_provider)));}
function matches(s:Segment){return matchesSegment(tab as Stage,s);}
function fitWorkspace(){
 const main=root.querySelector('main')!;
 const recording=main.querySelector('.recording-workspace');
 main.classList.toggle('recording-main',!!recording);
 if(recording){
  const script=recording.querySelector('.recording-script')!;

  for(const child of [...main.children])if(child.matches('details'))script.append(child);
 }else{
  const content=document.createElement('div');content.className='workspace-content';
  for(const child of [...main.children])if(!child.matches('.tabs'))content.append(child);
  main.append(content);
 }
}
function segmentView(s: Segment) {
 const active = activeSegments();
 const index = active.indexOf(s);
 const position = { ordinal: state.project!.segments.indexOf(s) + 1, first: index === 0, last: index === active.length - 1 };
 if (tab !== "recording") return reviewView(s, tab, position);
 return recordingView(s, position, {
  state, continuousRecording, stopExtension, scriptFontSize, improvingText, aiReview,
  editing: recordingEditors.has(recordingEditorKey()), durationHtml: recordingDurationHtml(),
 });
}
function enhance(s:Segment){if(tab==="reading"){const take=s.takes.find(t=>t.id===s.selected);if(take)document.getElementById("kana")?.parentElement?.insertAdjacentHTML("beforebegin",asrPanel(s,take.file,take.hash,"kana"));document.querySelector('[data-action="correction"]')?.insertAdjacentHTML("afterend",`${button("mapping","原文と正解読みの対応を登録")}${button("clear_mappings","対応をクリア")}<p class="muted">${s.mappings.map(m=>`${esc([...s.text].slice(m.start,m.end).join(""))}［${m.start}–${m.end}］＝${esc(m.kana)}`).join(" ／ ")}</p>`);}
 if(tab==="recording"){root.querySelectorAll('p').forEach(p=>{if(p.textContent?.includes("最大10分"))p.textContent=p.textContent.replace("最大10分","最大5分");});}
 if(tab==="evaluation"){document.querySelector('[data-action="compare"]')?.insertAdjacentHTML("afterend",button("fixed_compare","AI提案なし・標準の声で比較"));for(const r of s.comparisons){document.querySelector(`[data-action="reveal"][data-run="${r.id}"]`)?.insertAdjacentHTML("afterend",`${button("retry","同じ条件で再試行",`data-run="${r.id}"`)}${r.stale?'<p class="warning">過去の台本・正解・補正に対する比較です。現在の内容へ結果を流用しないでください。</p>':''}`);for(const v of r.variants){const text=document.getElementById(`transcript-${v.id}`);if(text){text.parentElement?.insertAdjacentHTML("beforebegin",asrPanel(s,v.file,v.hash,`transcript-${v.id}`));text.parentElement?.insertAdjacentHTML("afterend",`${button("differences","差分区間を表示",`data-id="${v.id}" data-run="${r.id}"`)}<div id="diff-${v.id}"></div>`);}}}}
}
function bind(){if(browserMode){document.title='ScriptSync ブラウザー版 0.0.8';document.querySelectorAll<HTMLButtonElement>('[data-action=talk_export],[data-action=talk_inspect]').forEach(b=>b.remove());document.getElementById('web-backup')?.remove();const save=document.createElement('button');save.id='web-backup';save.textContent='全データをZIP保存';save.onclick=()=>void rpc('web_backup').catch(e=>notice(String(e),true));(document.querySelector('header .statusbar')??document.querySelector('header'))?.append(save);if(!document.getElementById('web-help')){const help=document.createElement('a');help.id='web-help';help.href=import.meta.env.BASE_URL+'help.html';help.target='_blank';help.textContent='使い方';(document.querySelector('header .statusbar')??document.querySelector('.welcome'))?.append(help);}document.querySelectorAll<HTMLButtonElement>('[data-action=script_send]').forEach(b=>b.remove());document.querySelectorAll<HTMLOptionElement>('option[value="flac"]').forEach(o=>o.remove());}const extension=document.getElementById("stop-extension") as HTMLInputElement|null;if(extension)extension.onchange=()=>{stopExtension=Math.max(0,Math.min(60,Number(extension.value)||0));extension.value=String(stopExtension);};root.querySelectorAll<HTMLButtonElement>("[data-segment]").forEach(b=>b.onclick=()=>{selected=b.dataset.segment!;focusTake="";render();});root.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach(b=>b.onclick=async()=>{try{await draftSave;await saveScriptDraft();if(b.dataset.tab==='script')await applyRecordingFeedback();}catch(e){notice(String(e),true);return;}const before=tab as Stage;const scroll=root.querySelector<HTMLElement>("[data-navigation-scroll]");if(scroll)saveScroll(before,scroll.scrollTop);const next=b.dataset.tab as Stage;if(next!=="recording")await endContinuous();tab=next;if(["recording","reading","evaluation"].includes(next)&&current()&&!matchesSegment(next,current()!))setFilter(next,"all");render();});const f=document.getElementById("filter") as HTMLSelectElement|null;if(f)f.onchange=()=>{setFilter(tab as Stage,f.value);render();};root.querySelectorAll<HTMLButtonElement>("[data-reset-filter]").forEach(b=>b.onclick=()=>{setFilter(tab as Stage,"all");render();});root.querySelectorAll<HTMLButtonElement>("[data-source-tree-line]").forEach(b=>b.onclick=()=>{const target=document.getElementById(`source-line-${b.dataset.sourceTreeLine}`);root.querySelectorAll(".source-line.focused").forEach(row=>row.classList.remove("focused"));target?.classList.add("focused");target?.scrollIntoView?.({block:"center"});});
 root.querySelectorAll<HTMLInputElement>('[data-ai-word]').forEach(input=>input.onchange=()=>{if(aiReview)aiReview.checked=[...root.querySelectorAll<HTMLInputElement>('[data-ai-word]:checked')].map(el=>Number(el.dataset.aiWord));});
 const script=document.getElementById("text")as HTMLTextAreaElement|null;if(script)script.oninput=()=>{recordingEditVersion++;syncAsrApplyButtons();};if(script)script.onblur=()=>{draftSave=saveScriptDraft(script);void draftSave.catch(()=>{});};const skip=document.getElementById("skip")as HTMLInputElement|null;if(skip)skip.onchange=()=>{void saveScriptDraft();};root.querySelectorAll<HTMLTextAreaElement>('[data-take-memo]').forEach(memo=>memo.onblur=()=>{void saveTakeMemo(memo);});root.querySelectorAll<HTMLSelectElement>("[data-take-score]").forEach(field=>field.onchange=()=>{void saveTakeScore(field);});
 const range=document.getElementById("range-text") as HTMLTextAreaElement|null;if(range)range.onselect=()=>{(document.getElementById("start")as HTMLInputElement).value=String([...range.value.slice(0,range.selectionStart)].length);(document.getElementById("end")as HTMLInputElement).value=String([...range.value.slice(0,range.selectionEnd)].length);};
 root.querySelectorAll<HTMLButtonElement>("[data-action]").forEach(b=>b.onclick=async()=>{const action=b.dataset.action!;const s=current();const sid={segment:s?.id};switch(action){
 case"talk_export":try{const r=await rpc<{path:string;warning:string}>(action,{...sid,run:b.dataset.run,variant:b.dataset.id});notice(`${r.path} ／ ${r.warning}`);}catch(e){notice(String(e),true);}break;
 case"talk_inspect":try{const r=await rpc<unknown>(action);if(r)document.getElementById("talk-inspection")!.textContent=JSON.stringify(r,null,2);}catch(e){notice(String(e),true);}break;
 case"punctuation":await act("compare",{...sid,punctuation:value("punctuation-text"),base_run:value("punctuation-run")});break;
 case"rule_create":await act(action,{...sid,run:b.dataset.run,dictionary:value("rule-dictionary")});break;
 case"rule_validate":await act(action,{id:b.dataset.id,run:value(`validation-${b.dataset.id}`),dictionary:value(`dictionary-${b.dataset.id}`)});break;
 case"rule_approve":case"rule_reject":await act("rule_decide",{id:b.dataset.id,decision:action==="rule_approve"?"approved":"rejected"});break;
 case"rules_export":try{const r=await rpc<{path:string}>(action);notice(`ルール保存先：${r.path}`);}catch(e){notice(String(e),true);}break;
 case"batch":{const fixed=document.getElementById("batch-fixed")as HTMLInputElement;await act(action,{kind:value("batch-kind"),segments:[...batchSelected],fixed:fixed.type==="hidden"?fixed.value!=="false":fixed.checked});break;}
 case"batch_retry":await act("batch",{retry:b.dataset.id});break;
 case"batch_all":state.project?.segments.filter(s=>matches(s)&&!s.skip).forEach(s=>batchSelected.add(s.id));render();break;
 case"batch_none":batchSelected.clear();render();break;
 case"range_play":{const hash=b.dataset.hash!,file=b.dataset.file!;const start=num(`listen-start-${hash}`),end=num(`listen-end-${hash}`);if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start){notice("区間は開始より終了を後にしてください",true);break;}listenRanges.set(hash,{start,end});await play(file,hash);const audio=player();const apply=()=>{if(end>audio.duration){notice("終了時刻が音声の長さを超えています",true);audio.pause();return;}audio.currentTime=start;audio.ontimeupdate=()=>{if(audio.currentTime>=end){if((document.getElementById("listen-loop")as HTMLInputElement)?.checked)audio.currentTime=start;else audio.pause();}};};if(audio.readyState>=1)apply();else audio.addEventListener("loadedmetadata",apply,{once:true});break;}
 case"reuse_search":{const query=value("reuse-query");const examples=state.project!.segments.flatMap(other=>other.id===s?.id?[]:other.corrections.filter(c=>c.decision==="accepted"&&c.original.includes(query)).map(c=>({c,other})));document.getElementById("reuse-results")!.innerHTML=examples.map(({c,other})=>`<article><p>${esc(other.text)}</p><p>${esc(c.original)} → ${esc(c.replacement)}（位置${c.start}）</p>${button("reuse_candidate","選択範囲の補正候補へ",`data-original="${esc(c.original)}" data-reading="${esc(c.replacement)}"`)}</article>`).join("")||"該当する承認済み事例はありません";bind();break;}
 case"reuse_candidate":if([...s!.text].slice(num("start"),num("end")).join("")!==b.dataset.original){notice("原文欄で同じ語の出現位置を選んでください",true);break;}await act("correction",{...sid,start:num("start"),end:num("end"),replacement:b.dataset.reading});break;
 case"load_wave":await loadWave();break;
 case"preview_trim":case"preview_seam":try{const r=await rpc<{file:string;hash:string}>("preview_edit",{...sid,trim_start:num("trim_start"),trim_end:num("trim_end"),gap:num("gap"),gain_db:num("gain_db"),seam:action==="preview_seam"});await play(r.file,r.hash);player().loop=(document.getElementById("loop-edit")as HTMLInputElement)?.checked??false;}catch(e){notice(String(e),true);}break;
 case"gain":await act(action,{...sid,gain_db:num("gain_db")});break;
 case"suggest_gain":if(wave)(document.getElementById("gain_db")as HTMLInputElement).value=wave.suggested_gain.toFixed(1);break;
 case"split":{const index=state.project!.segments.findIndex(segment=>segment.id===s?.id);const t=document.getElementById("text")as HTMLTextAreaElement;if(await act(action,{...sid,position:[...t.value.slice(0,t.selectionStart)].length})){selected=state.project?.segments[index]?.id??selected;render();}break;}
 case"merge":{const index=state.project!.segments.findIndex(segment=>segment.id===s?.id);if(await act(action,sid)){selected=state.project?.segments[index]?.id??selected;render();}break;}
 case"restore_segment":await act(action,{segment:b.dataset.id});break;
 case"revision_preview":try{revisionText=value("revision-text");const r=await rpc<{generation:number;rows:{before:string|null;after:string|null;status:string}[]}>(action,{text:revisionText});revisionGeneration=r.generation;document.getElementById("revision-diff")!.innerHTML=`<table><thead><tr><th>変更前</th><th>変更後</th><th>扱い</th></tr></thead><tbody>${r.rows.map(r=>`<tr><td>${esc(r.before)}</td><td>${esc(r.after)}</td><td>${esc({unchanged:"保持",changed:"再確認",added:"追加",removed:"履歴へ"}[r.status])}</td></tr>`).join("")}</tbody></table>`;document.querySelector<HTMLButtonElement>('[data-action="revise_script"]')!.disabled=false;}catch(e){notice(String(e),true);}break;
 case"revise_script":if(revisionText!==value("revision-text")){notice("差分を再確認してください",true);break;}await act(action,{text:revisionText,generation:revisionGeneration});break;
 case"next_pending":navigateSegment(1,true);break;
 case"adopt_next":await adoptNext();break;
 case"previous_take":case"next_take":await cycleTake(action==="previous_take"?-1:1);break;
 case"stop":await stopRecording();break;
 case"close_project":await requestProjectClose();break;
 case"settings":await openSettings({rpc,notice,onSaved:async()=>{const data=await rpc<any>("machine_settings");endpoint=data.settings.capture_endpoint;await refresh(true);}});break;
 case"save_project":try{await savePendingProject();notice('プロジェクトを保存しました');}catch(error){showTransientError(String(error));}break;
 case"download_take":await act("download_take",{segment:selected,take:b.dataset.id});break;
 case"new":case"open":case"cancel_record":case"import_script":case"report":if(action==="report"){try{const r=await rpc<{path:string}>(action);notice(`レポート保存先：${r.path}`);}catch(e){notice(String(e),true)}}else await act(action);break;
 case"append":await act(action,{text:value("append")});break;
 case"script_insert_empty":try{
  if(!sourceOrder.length)addEmptyScriptSource();
  await flushSourceDraft();
  const previous=new Set(state.project?.segments.map(row=>row.id));
  await rpc('script_insert_empty',{project_id:(state.project as any)?.id,base_revision:sourceRevision,base_generation:sourceGeneration,source_id:(s as any)?.source_id??selectedSource,...(s?{after_segment:s.id}:{})});
  await refresh(true);selected=state.project?.segments.find(row=>!previous.has(row.id))?.id??selected;render();
 }catch(e){notice(String(e),true);}break;
 case"edit_script":recordingEditors.add(recordingEditorKey());render();document.getElementById("text")?.focus();break;
 case"apply_recording_asr":{const result=s?.transcriptions?.find(t=>t.id===b.dataset.asr);if(!result?.raw)break;await saveScriptDraft();recordingEditors.add(recordingEditorKey());render();const input=document.getElementById("text") as HTMLTextAreaElement;input.value=result.raw;recordingEditVersion++;await saveScriptDraft();drafts.delete(`${selected}:recording`);render();notice("文字起こし結果を台本の修正案へ反映しました。");break;}
 case"font_minus":case"font_plus":scriptFontSize=Math.max(16,Math.min(40,scriptFontSize+(action==="font_plus"?2:-2)));try{localStorage.setItem('scriptsync.scriptFontSize',String(scriptFontSize));}catch{}render();break;
 case"discard_ai":aiReview=null;render();break;
 case"approve_ai":await approveAiReview();break;
 case"improve_text":await improveRecordingText();break;
 case"recording_asr":try{await rpc('recording_asr',{segment:selected,take:b.dataset.take});await refresh(true);}catch(e){showTransientError(state.recording_asr_provider==='transcription_server'?String(e):'Whisperの文字起こしに失敗しました。設定画面の「Whisper」で導入状況を確認し、未導入の場合は導入してください。\n'+String(e));}break;
 case"unselect_take":if(await act('take_unselect',{segment:selected}))notice('採用を取り消しました。音声はテイク一覧に保持しています。');break;
 case"move_take":if(await guardTakeTrimMove(()=>{}))showTakeMoveModal(b.dataset.id!);break;
 case"record":await startRecording();break;
 case"compare":player().pause();await act(action,sid);break;
 case"select":await adoptTake(b.dataset.id!);break;
 case"delete_take":showDeleteModal(b.dataset.id!);break;
 case"purge_current_segment":showPurgeCurrentSegmentModal(s?.id??selected);break;
 case"latest_play":{const take=current()?.takes.filter(t=>t.status==='ready').at(-1);if(take)await playSavedTake(take);break;}
 case"latest_adopt":{const take=current()?.takes.filter(t=>t.status==='ready').at(-1);if(take)await adoptTake(take.id);break;}
 case"play":if(b.dataset.take&&stopTakePlayback(b.dataset.take))break;if(b.dataset.take){focusTake=b.dataset.take;syncAdoptionTargets();}await play(b.dataset.file!,b.dataset.hash!,b.dataset.take);break;
 case"selected_audio":{const t=s?.takes.find(t=>t.id===s.selected);if(t)await playSavedTake(t);break;}
 case"edit":await act(action,{...sid,text:value("text"),skip:(document.getElementById("skip")as HTMLInputElement).checked,trim_start:s?.trim_start,trim_end:s?.trim_end,gap:s?.gap});break;
 case"trim":await act("edit",{...sid,text:s?.text,skip:s?.skip,trim_start:num("trim_start"),trim_end:num("trim_end"),gap:num("gap")});break;
 case"previous_segment":case"next_segment":navigateSegment(action==="previous_segment"?-1:1);break;
 case"reference":await act(action,{...sid,kana:value("kana"),mappings:s?.mappings??[]});break;
 case"correction":await act(action,{...sid,start:num("start"),end:num("end"),replacement:value("replacement")});break;
 case"mapping":await act(action,{...sid,start:num("start"),end:num("end"),replacement:value("replacement")});break;
 case"clear_mappings":await act(action,sid);break;
 case"fixed_compare":await act("compare",{...sid,fixed:true});break;
 case"retry":{const r=s?.comparisons.find(r=>r.id===b.dataset.run);await act("compare",{...sid,retry:b.dataset.run,...(r?.kind==="punctuation"?{punctuation:r.variants.find(v=>v.label==="P1")?.text}:{})});break;}
 case"asr":player().pause();await act(action,{...sid,file:b.dataset.file,hash:b.dataset.hash});break;
 case"adopt_asr":{const result=s?.transcriptions?.find(t=>t.id===b.dataset.asr);const field=document.getElementById(b.dataset.target!) as HTMLTextAreaElement;if(field&&result?.kana)field.value=result.kana;notice("候補を入力しました。音声を聴いて修正・保存してください。");break;}
 case"interval":await play(b.dataset.file!,b.dataset.hash!);player().currentTime=Number(b.dataset.start);player().ontimeupdate=()=>{if(player().currentTime>=Number(b.dataset.end)){player().pause();player().ontimeupdate=null;player().loop=false;}};break;
 case"differences":try{const run=s?.comparisons.find(r=>r.id===b.dataset.run);const rows=await rpc<{expected:string;observed:string;expected_start:number;expected_end:number;observed_start:number;observed_end:number;ambiguous:boolean;source_candidates?:{start:number;end:number;original:string;kana:string;ambiguous:boolean}[]}[]>("diff",{segment:run?.stale?null:selected,expected:run?.reference_kana||s?.kana,observed:value(`transcript-${b.dataset.id}`)});document.getElementById(`diff-${b.dataset.id}`)!.innerHTML=rows.map(d=>`<p>正解［${d.expected_start}–${d.expected_end}］${esc(d.expected)||"∅"} → 音声［${d.observed_start}–${d.observed_end}］${esc(d.observed)||"∅"}<br>${d.ambiguous?"対応が曖昧です。要聴取・保留。":"原文対応と音声を確認して補正してください。"}</p>${d.source_candidates?.map(c=>`<p>原文候補［${c.start}–${c.end}］${esc(c.original)} → ${esc(c.kana)}${c.ambiguous?'（複数対応・要確認）':''}</p>`).join('')||'<p>原文位置は未確定です。「読み確認・補正」で対応を登録してください。</p>'}`).join("")||"かな列は一致しています。";}catch(e){notice(String(e),true)}break;
 case"accept":case"reject":case"hold":await act("decide",{...sid,id:b.dataset.id,decision:{accept:"accepted",reject:"rejected",hold:"pending"}[action]});break;
 case"reveal":await act(action,{...sid,run:b.dataset.run});break;
 case"transcript":await act(action,{...sid,run:b.dataset.run,variant:b.dataset.id,text:value(`transcript-${b.dataset.id}`)});break;
 case"rate":{const rating:Record<string,unknown>={comment:value(`comment-${b.dataset.id}`),created:Math.floor(Date.now()/1000)};for(const key of ["accuracy","naturalness","accent","rhythm","emotion"]){rating[key]=value(`${key}-${b.dataset.id}`)?num(`${key}-${b.dataset.id}`):null;}await act(action,{...sid,run:b.dataset.run,variant:b.dataset.id,rating});break;}
 case"export":try{notice("結合しています…");const r=await rpc<{file:string;hash:string;clipped_samples:number}>(action);notice(`保存しました：${r.file}${r.clipped_samples?" ／ 音量超過あり":""}`);await play(r.file,r.hash);}catch(e){notice(String(e),true)}break;
 }});
}
async function navigateTabRequest(next:Stage){
 let feedbackError="";
 const moved=await guardTakeTrimMove(async()=>{try{
  await draftSave;await saveScriptDraft();
  if(next==='script'){try{await applyRecordingFeedback();}catch(error){feedbackError=String(error);}}
 }catch(error){notice(String(error),true);return;}
 const before=tab as Stage,scroll=root.querySelector<HTMLElement>("[data-navigation-scroll]");
 if(scroll)saveScroll(before,scroll.scrollTop);
 if(next!=="recording")await endContinuous();
 tab=next;
 if(["recording","reading","evaluation"].includes(next)&&current()&&!matchesSegment(next,current()!))setFilter(next,"all");
 render();
 });
 if(!moved)return;
 if(feedbackError)notice(feedbackError,true);
}
root.addEventListener('click',event=>{
 const target=event.target;
 if(!(target instanceof Element))return;
 const button=target.closest<HTMLButtonElement>('[data-tab]');
 if(!button)return;
 event.preventDefault();event.stopImmediatePropagation();
 void navigateTabRequest(button.dataset.tab as Stage);
},true);
function updateMeter(){updateStopLabel();updateRecordingWave();const db=20*Math.log10(Math.max(state.peak,0.00001));const level=Math.round(Math.max(0,Math.min(100,(db+60)/60*100)));const m=document.getElementById("meter");if(m)m.textContent=state.busy?`${state.job==="recording"?`${(state.elapsed/1000).toFixed(1)} 秒 ／ Peak ${db.toFixed(0)} dB`:"処理中"}`:tab==="script"?"確定まで未保存":"自動保存";const bar=document.getElementById("input-level")as HTMLMeterElement|null;if(bar)bar.value=state.job==="recording"?level:0;const label=document.getElementById("input-level-value");if(label)label.textContent=`${state.job==="recording"?level:0}%`;}
async function saveScriptDraft(field?:HTMLTextAreaElement|null){
 const input=field??document.getElementById('text') as HTMLTextAreaElement|null;
 const segmentId=input?.dataset.recordingSegment;
 const s=segmentId?state.project?.segments.find(segment=>segment.id===segmentId&&!segment.skip):current();
 if(!s||!input)return;const text=input.value;
 if(tab==="recording"||hasSourceMode()){
  if(text===(s.recording_draft??s.text))return;
  try{await rpc('recording_draft',{segment:s.id,text});s.recording_draft=text===s.text?null:text;}
  catch(e){notice(String(e),true);throw e;}return;
 }
 if(text===s.text)return;
 try{await rpc('edit',{segment:s.id,text,skip:s.skip,trim_start:s.trim_start,trim_end:s.trim_end,gap:s.gap});s.text=text;drafts.delete(`${s.id}:${tab}`);}catch(e){notice(String(e),true);throw e;}
}
async function saveTakeScore(field:HTMLSelectElement){const s=current(),take=field.dataset.takeScore;if(!s||!take)return;const previous=s.take_notes?.[take]?.score??null,score=field.value===""?null:Number(field.value);field.disabled=true;try{await rpc("take_score",{segment:s.id,take,score});s.take_notes??={};s.take_notes[take]={...(s.take_notes[take]??{memo:"",favorite:false}),score};state.project!.generation++;generation=state.project!.generation;}catch(e){field.value=previous==null?"":String(previous);notice(String(e),true);}finally{field.disabled=state.busy||busy;}}
async function saveTakeMemo(field:HTMLTextAreaElement){const s=current();const take=field.dataset.takeMemo;if(!s||!take)return;const previous=s.take_notes?.[take]?.memo??"";if(field.value===previous)return;try{await rpc("take_note",{segment:s.id,take,memo:field.value,favorite:false});s.take_notes??={};s.take_notes[take]={...s.take_notes[take],memo:field.value,favorite:false};state.project!.generation++;generation=state.project!.generation;notice("テイクメモを保存しました");}catch(e){notice(String(e),true);}}
const takeWaveLoading=new Set<string>();
function drawTakeWave(id:string,peaks:number[]){const svg=document.getElementById(`take-wave-${id}`);if(!svg||!peaks.length)return;svg.innerHTML=peaks.map((peak,index)=>{const height=waveAmplitude(peak)*11;if(!height)return "";return `<line x1="${index+.5}" x2="${index+.5}" y1="${12-height}" y2="${12+height}"/>`;}).join("");}
async function loadTakeWaves(){if(tab!=="recording")return;const s=current();if(!s)return;await Promise.all(s.takes.filter(t=>t.status==="ready").map(async take=>{const cached=takeWaveCache.get(take.hash);if(cached){drawTakeWave(take.id,cached);return;}if(takeWaveLoading.has(take.hash))return;takeWaveLoading.add(take.hash);try{const wave=await rpc<{peaks:number[]}>("waveform",{file:take.file,hash:take.hash});if(!wave?.peaks?.length)return;const peaks=Array.from({length:100},(_,index)=>{const from=Math.floor(index*wave.peaks.length/100),to=Math.max(from+1,Math.floor((index+1)*wave.peaks.length/100));return Math.max(...wave.peaks.slice(from,to));});takeWaveCache.set(take.hash,peaks);if(selected===s.id)s.takes.filter(other=>other.hash===take.hash).forEach(other=>drawTakeWave(other.id,peaks));}catch{}finally{takeWaveLoading.delete(take.hash);}}));}
let refreshing=false;
async function refresh(force=false){if(refreshing||(busy&&!force))return;refreshing=true;try{const next=await rpc<Snapshot>("state");const previousRoot=state.root,needs=force||(next.project?.generation??-1)!==generation||next.root!==state.root||next.busy!==state.busy||next.job!==state.job||next.stop_scheduled!==state.stop_scheduled||next.recording_error!==state.recording_error||next.recording_asr_provider!==state.recording_asr_provider;if(state.busy&&!next.busy&&recordingSegment===selected){focusTake=next.project?.segments.find(s=>s.id===selected)?.takes.filter(t=>t.status==="ready").at(-1)?.id??"";if(focusTake&&!recordedBefore.has(focusTake)){await playCue("saved");recordedBefore.add(focusTake);}}if(state.root===next.root&&state.project){const previous=new Map(state.project.segments.flatMap(segment=>(segment.transcriptions??[]).map(result=>[result.id,result.status])));const failed=next.project?.segments.flatMap(segment=>segment.transcriptions??[]).find(result=>result.status==='failed'&&previous.get(result.id)!=='failed');if(failed)showTransientError(failed.provider==='transcription_server'?(failed.error??'TranscriptionServerの文字起こしに失敗しました。'):'Whisperの文字起こしに失敗しました。設定画面の「Whisper」で導入状況を確認し、未導入の場合は導入してください。\n'+(failed.error??'認識結果を保存できませんでした。'));}if(next.message?.startsWith('文字起こし結果を保存できません:')&&next.message!==state.message)showTransientError(next.message);state=next;if(previousRoot!==next.root||next.job!=="recording"||next.recording_error)stopDeadline=undefined;if(previousRoot!==next.root){recordingDuration=undefined;recordingDurationGeneration=-1;recordingDurationError='';}if(next.recording_error&&continuousRecording)await endContinuous();if(!current())selected=activeSegments()[0]?.id??"";generation=state.project?.generation??-1;if(needs)render();else{updateMeter();if(state.busy)notice(state.message);}void refreshRecordingDuration();}catch(e){notice(String(e),true)}finally{refreshing=false;}if(pendingRerecord&&!state.busy&&!busy&&continuousRecording){const sid=pendingRerecord;pendingRerecord="";if(selected===sid)await startRecording();}}
async function loadDevices(){try{devices=await rpc("devices");endpoint=devices.find(d=>d.is_default)?.endpoint_id??devices[0]?.endpoint_id??"";}catch(e){notice(String(e),true)}}
document.addEventListener("keydown",e=>{if(e.repeat||document.querySelector("[role=dialog]"))return;if(e.key==="Escape"&&state.busy){player()?.pause();pendingRerecord="";void (async()=>{await endContinuous();await act(state.job==="recording"?"cancel_record":"stop");})();}});
document.addEventListener("keydown",e=>{if(e.repeat||document.querySelector("[role=dialog]")||e.target instanceof HTMLInputElement||e.target instanceof HTMLTextAreaElement||e.target instanceof HTMLSelectElement||(e.target as HTMLElement)?.isContentEditable)return;if(e.ctrlKey&&e.key==="Enter"){e.preventDefault();void adoptNext();}else if(e.altKey&&["ArrowLeft","ArrowRight"].includes(e.key)){e.preventDefault();void cycleTake(e.key==="ArrowLeft"?-1:1);}else if(e.code==="Space"){e.preventDefault();if(!state.busy){if(player()&&!player().paused)player().pause();else if(player())void cycleTake(0);}}});
function navigateSegment(delta:number,onlyMatches=false){if(state.busy||busy)return;const list=activeSegments();const index=list.findIndex(s=>s.id===selected);for(let i=index+delta;i>=0&&i<list.length;i+=delta){const s=list[i];if(!onlyMatches||matches(s)){selected=s.id;focusTake="";render();return;}}}
// 表示専用。録音終了と保存の判断はバックエンドの状態だけで行う。
let stopDeadline: number | undefined;
function updateStopLabel() {
 if (browserMode || tab !== "recording") return;
 const button = root.querySelector<HTMLButtonElement>('.record-controls [data-action="stop"]');
 if (!button) return;
 if (state.job === "saving") {
  button.textContent = "保存中…";
 } else if (state.job === "recording" && state.stop_scheduled && stopDeadline !== undefined) {
  const tenths = Math.ceil((stopDeadline - performance.now()) / 100);
  button.textContent = tenths > 0 ? "あと " + (tenths / 10).toFixed(1) + " 秒" : "停止処理中…";
 }
}
async function stopRecording(){
 try{await saveScriptDraft();}catch(e){notice(String(e),true);}
 if(state.job==="recording"){
  if(state.stop_scheduled){void playCue("invalid");return;}
  if(busy)return;
  if(!browserMode&&stopExtension>0)stopDeadline=performance.now()+stopExtension*1000;
  if(!await act("stop",stopExtension?{delay_seconds:stopExtension}:{}))stopDeadline=undefined;
 }else await act("stop");
}
const keyOwner=window as Window&{recordingKeys?:AbortController};
keyOwner.recordingKeys?.abort();keyOwner.recordingKeys=new AbortController();
document.addEventListener("keydown",e=>{
 if(tab==="recording"&&desktop&&['F5','F6'].includes(e.key)&&!e.ctrlKey&&!e.altKey&&!e.metaKey){e.preventDefault();if(!e.repeat&&!document.querySelector('[role=dialog]'))document.getElementById(e.key==='F5'?'continuous-start':'continuous-stop')?.click();return;}
 if(continuousRecording||tab!=="recording"||(!desktop&&!browserMode)||!/^F[1-4]$/.test(e.key)||e.ctrlKey||e.altKey||e.metaKey)return;
 e.preventDefault();if(!e.repeat)void continuousKey(e.key,true);
},{signal:keyOwner.recordingKeys.signal});
async function startRecording(){
 await draftSave;await saveScriptDraft();if(state.busy||busy||startingRecording||!current())return;
 if(current()?.skip){showTransientError("この台本は読み上げ対象外です。台本画面で読み上げ対象に設定してください。");await endContinuous();return;}
 startingRecording=true;busy=true;const sid=selected;
 try{
  player()?.pause();await loadDevices();
  if(!endpoint){await endContinuous();notice('Windowsの既定入力マイクが見つかりません',true);return;}
  await playCue('start');
  if(selected!==sid)return;
  recordingSegment=sid;recordedBefore=new Set(current()?.takes.filter(t=>t.status==='ready').map(t=>t.id));
  busy=false;await act('record',{segment:sid,endpoint});
 }finally{startingRecording=false;busy=false;render();}
}
async function cycleTake(delta:number){if(state.busy)return;const s=current();const ts=s?.takes.filter(t=>t.status==="ready")??[];if(!ts.length)return;let index=ts.findIndex(t=>t.id===(focusTake||s?.selected));if(index<0)index=ts.length-1;const t=ts[(index+delta+ts.length)%ts.length];focusTake=t.id;syncAdoptionTargets();await playSavedTake(t);notice(`Take ${s!.takes.indexOf(t)+1} を試聴中`);}
async function adoptTake(take:string,qualityConfirmed=false){try{await saveScriptDraft();}catch(e){notice(String(e),true);return;}if(isTakeTrimDirty(take)){void playCue("invalid");notice("トリミングを保存してから採用してください",true);return;}if(state.busy||busy)return;const s=current();if(!s)return;const warning=s.takes.find(t=>t.id===take)?.warning;if(!qualityConfirmed&&warning?.startsWith("要確認：")){showQualityConfirmation(take,warning);return;}if(await act("select",{segment:s.id,take})){await playCue("next");const list=activeSegments(),index=list.findIndex(x=>x.id===s.id);if(index===list.length-1){await endContinuous();tab="reading";render();}else{selected=list[index+1].id;focusTake="";render();if(continuousRecording)await startRecording();}}}
function adoptionTarget(segment: Segment | undefined) {
 const ready = segment?.takes.filter(t => t.status === "ready") ?? [];
 return ready.find(t => t.id === focusTake) ?? ready.at(-1);
}

function syncAdoptionTargets() {
 if (browserMode || tab !== "recording") return;
 const segment = current();
 if (!segment) return;
 const target = adoptionTarget(segment);
 const indexes = new Map(segment.takes.map((take, i) => [take.id, i + 1]));
 const latestButton = root.querySelector<HTMLButtonElement>('[data-action="latest_adopt"]');
 root.querySelectorAll<HTMLButtonElement>('.take-actions [data-action="select"]').forEach(button => {
  const id = button.dataset.id!;
  const number = indexes.get(id);
  const focused = id === target?.id;
  const latest = button.dataset.shortcutActive === "true";
  const keys = [focused && "Ctrl+Enter", latest && "F4"].filter(Boolean).join(" / ");
  const label = "Take " + number + " を採用";
  button.textContent = segment.takes.length > 1 ? label : "採用";
  button.title = keys ? label + " (" + keys + ")" : label;
  button.setAttribute("aria-label", button.title);
  if (keys) button.setAttribute("aria-keyshortcuts", keys.replace("Ctrl", "Control").replace(" / ", " "));
  else button.removeAttribute("aria-keyshortcuts");
  const card = button.closest(".take");
  card?.classList.toggle("adoption-target", focused);
  const heading = card?.querySelector("strong");
  if (heading) {
   heading.querySelector(".adoption-keys")?.remove();
   if (keys) {
    const badge = document.createElement("span");
    badge.className = "adoption-keys";
    badge.textContent = keys;
    heading.append(badge);
   }
  }
  if (latest && latestButton) latestButton.textContent = label + "して次へ(F4)";
 });
}

async function adoptNext(){const t=adoptionTarget(current());if(t)await adoptTake(t.id);}
function ruleView(s:Segment){if(tab!=="evaluation")return;
for(const r of s.comparisons){for(const v of r.variants.filter(v=>v.status==="succeeded")){document.querySelector(`[data-action="rate"][data-id="${v.id}"]`)?.insertAdjacentHTML("afterend",button("talk_export","Talk編集ファイルを出力（試験対応）",`data-run="${r.id}" data-id="${v.id}"`));}}
document.querySelector("main")?.insertAdjacentHTML("beforeend",`<details><summary>Talk保存ファイルを再読込して確認</summary><p>田中さん・ハスキー0の生成音声に対応。Talk 1.3.8.2・田中さん2.0.1の既定条件で編集・保存・再起動・再合成を確認済みです。他の版・非既定パラメーターは未検証です。</p>${button("talk_inspect","tstprjを選んで内容を確認")}<pre id="talk-inspection"></pre></details>`);
const runs=s.comparisons.filter(r=>r.kind!=="punctuation"&&!r.stale&&r.variants.some(v=>v.label==="C"&&v.status==="succeeded"));
const latest=runs.at(-1);const base=latest?.variants.find(v=>v.label==="C")?.text??s.text;
document.querySelector('[data-action="compare"]')?.insertAdjacentHTML("beforebegin",`<details><summary>読点だけを変えて比較</summary><label>基準比較<select id="punctuation-run">${runs.slice().reverse().map(r=>`<option value="${r.id}">${esc(r.id.slice(0,8))}</option>`).join("")}</select></label><label>局所補正済み原稿の読点「、」だけを変更<textarea id="punctuation-text">${esc(base)}</textarea></label>${button("punctuation","同じ声で読点比較を生成")}</details>`);
document.querySelector("main")?.insertAdjacentHTML("beforeend",`<details><summary>評価から読みルールを作成</summary><p>補正1件だけの比較で、読みが改善し、自然さが低下しない事例を候補にします（補正後の正確さ・自然さは各4以上）。承認には候補作成後の別の文での検証が必要です。</p><label>この比較時の辞書条件（利用者が確認）<input id="rule-dictionary" placeholder="例：個人辞書なし、2026-09-08から変更なし"></label>${runs.map(r=>button("rule_create",`比較 ${esc(r.id.slice(0,8))} から候補を作成`,`data-run="${r.id}"`)).join("")}${state.project?.rules?.map(r=>`<article class="panel"><h3>${esc(r.original)} → ${esc(r.reading)}</h3><p>${esc(r.context)}</p><p>状態：${esc({draft:"候補",approved:"承認済み",rejected:"却下"}[r.status])} ／ 検証 ${r.validations.length}件</p><p>辞書条件：${esc(r.dictionary)}</p><label>別の文の検証比較<select id="validation-${r.id}">${state.project!.segments.flatMap(s=>s.comparisons.filter(x=>x.kind!=="punctuation"&&!x.stale&&x.id!==r.source.id).map(x=>`<option value="${x.id}">${esc(s.text)} ／ ${esc(x.id.slice(0,8))}</option>`)).join("")}</select></label><label>検証時に確認した辞書条件<input id="dictionary-${r.id}"></label>${button("rule_validate","検証結果を登録",`data-id="${r.id}"`)}${button("rule_approve","ルールを承認",`data-id="${r.id}"`)}${button("rule_reject","ルールを却下",`data-id="${r.id}"`)}</article>`).join("")??""}${button("rules_export","承認済みルールをプロンプト用に出力")}</details>`);}
function batchView(stage:"reading"|"evaluation"){const p=state.project!,kind=stage==="reading"?"asr":"compare",title=stage==="reading"?"採用音声を一括認識":"比較音声を一括生成";document.querySelector("#stage-extras")?.insertAdjacentHTML("beforeend",`<details><summary>${title}</summary>${button("batch_all","表示中の発話を選択")}${button("batch_none","選択解除")}<div class="batch-list">${p.segments.filter(s=>!s.skip).map(s=>`<label class="inline"><input type="checkbox" data-batch-segment="${s.id}" ${batchSelected.has(s.id)?"checked":""}>${esc(s.text)}</label>`).join("")}</div><input id="batch-kind" type="hidden" value="${kind}">${kind==="compare"?`<label class="inline"><input id="batch-fixed" type="checkbox" checked>AI提案なし・標準の声</label><p class="muted">チェックを外した合成は原稿をCodexへ送信します。結果は個別に確認・採用してください。</p>`:`<input id="batch-fixed" type="hidden" value="true">`}${button("batch","選択した発話を処理")}${button("stop","一括処理を停止")}${p.batches?.slice().reverse().map(b=>`<section><strong>${b.items.filter(i=>i.status==="succeeded").length}/${b.items.length} 完了</strong>${b.items.map(i=>`<p>${esc(p.segments.find(s=>s.id===i.payload.segment)?.text??"旧発話")}：${statusName(i.status)} ${esc(i.error)}</p>`).join("")}${button("batch_retry","失敗・中断分だけ再試行",`data-id="${b.id}"`)}</section>`).join("")??""}</details>`);}
function bindBatch(){document.querySelectorAll<HTMLInputElement>('[data-batch-segment]').forEach(el=>el.onchange=()=>{if(el.checked)batchSelected.add(el.dataset.batchSegment!);else batchSelected.delete(el.dataset.batchSegment!);});}
function comparisonTools(s:Segment){if(tab==="reading"){document.querySelector("main")?.insertAdjacentHTML("beforeend",`<details><summary>承認済みの補正事例を検索</summary><label>語を検索<input id="reuse-query"></label>${button("reuse_search","事例を検索")}<p class="muted">文脈と現在の音声を確認し、原文の出現位置を選んで候補へ追加します。</p><div id="reuse-results"></div></details>`);}if(tab!=="evaluation")return;const t=s.takes.find(t=>t.id===s.selected);const run=s.comparisons.filter(r=>r.kind!=="punctuation"&&!r.stale).at(-1);const voices=[...(t?[{name:"人間音声",file:t.file,hash:t.hash}]:[]),...(run?run.order.map((id,i)=>{const v=run.variants.find(v=>v.id===id)!;return {name:run.revealed?v.label:`音声 ${i+1}`,file:v.file,hash:v.hash};}).filter(v=>v.hash):[])];document.querySelector('[data-action="compare"]')?.insertAdjacentHTML("beforebegin",`<details><summary>該当箇所を並べて比較試聴</summary><p class="muted">前後の文脈を含め、各音声に対応する区間を秒で指定してください。長さが違うため時刻は個別に調整します。</p><label class="inline"><input id="listen-loop" type="checkbox">区間を反復</label>${voices.map(v=>{const r=listenRanges.get(v.hash)??{start:0,end:1};return `<div class="range-row"><strong>${esc(v.name)}</strong><label>開始<input id="listen-start-${v.hash}" type="number" min="0" step="0.01" value="${r.start}"></label><label>終了<input id="listen-end-${v.hash}" type="number" min="0" step="0.01" value="${r.end}"></label>${button("range_play","この区間を試聴",`data-file="${esc(v.file)}" data-hash="${v.hash}"`)}</div>`;}).join("")}</details>`);}
async function loadWave(){const t=current()?.takes.find(t=>t.id===current()?.selected);if(!t)return notice("採用テイクを選んでください",true);const sid=selected;try{const result=await rpc<NonNullable<typeof wave>>("waveform",{file:t.file,hash:t.hash});if(sid!==selected||tab!=="export")return;wave=result;document.getElementById("wave-stats")!.textContent=`${wave.duration.toFixed(2)} 秒 ／ RMS ${wave.rms_db.toFixed(1)} dBFS ／ Peak ${wave.peak_db.toFixed(1)} dBFS`;drawWave();}catch(e){notice(String(e),true);}}
function drawWave(){const svg=document.getElementById("wave");if(!svg||!wave)return;const w=wave;const a=num("trim_start")/w.duration*800,b=(w.duration-num("trim_end"))/w.duration*800;svg.innerHTML=`<rect x="${a}" width="${Math.max(0,b-a)}" y="0" height="160" fill="#b9dab9"/><path d="${w.peaks.map((p,i)=>`M${i/w.peaks.length*800},${80-p*75}v${p*150}`).join(" ")}" stroke="#304c44" stroke-width="1"/>`;}
function legacyEnsureScriptDraft(){
 if(!markdownDraft||markdownDraft.root!==state.root){
  const p=state.project as any;
  markdownDraft={root:state.root,text:p?.source_markdown??'',lines:p?.script_lines??[]};
  scriptBase=p?.source_markdown??'';scriptBaseGeneration=p?.generation??0;
  scriptDecisions.clear();scriptChoices.clear();scriptPreviewVersion++;scriptPreviewPending=false;scriptPreviewError='';
  scriptResolved={text:scriptBase,origins:Object.fromEntries((p?.script_lines??[]).map((r:any)=>[r.line,r.line]))};
 }
 else if(scriptBase===(state.project as any)?.source_markdown){scriptBaseGeneration=state.project?.generation??0;}
}
function legacyScriptTab(){
 ensureScriptDraft();
 return `<section class="script-tab script-workspace"><div class="script-heading"><h2>台本</h2></div><div class="script-columns" style="grid-template-columns:${scriptWidths[0]}fr 8px ${scriptWidths[1]}fr 8px ${scriptWidths[2]}fr"><section class="script-editor"><h3>読み込む・編集する</h3><div class="toolbar script-import">${button('markdown_import','Markdownを読み込む')}<label>読込方法<select id="script-import-mode"><option value="replace" ${scriptImportMode==='replace'?'selected':''}>差分として読み込む</option><option value="append" ${scriptImportMode==='append'?'selected':''}>末尾に追加</option></select></label></div><p class="muted">Markdown / TXTをここにドロップ。複数は名前順に結合します。</p><div class="script-drop-hint">ここに原稿を読み込みます</div><textarea id="markdown-source" aria-label="編集する台本" spellcheck="false">${esc(markdownDraft!.text)}</textarea></section>${scriptSeparator(0)}<section class="script-review"><h3>差分を確認する${scriptInfo(2)}</h3><div id="script-difference" class="script-difference" aria-live="polite">${scriptDiffHtml()}</div></section>${scriptSeparator(1)}<section class="script-targets"><h3>読み上げ対象を選ぶ</h3><div id="script-target-list" class="source-list">${scriptTargetHtml()}</div></section></div><div class="script-bottom"><span id="script-review-status">${scriptStatus()}</span>${button('markdown_commit','台本を確定',`class="primary" ${scriptBlocked()?'disabled':''}`)}</div></section>`;
}
let scriptImportMode='append';
let scriptBase='',scriptBaseGeneration=0,scriptPreviewVersion=0,scriptPreviewPending=false,scriptPreviewError='';
let scriptTimer:ReturnType<typeof setTimeout>|undefined;
let scriptResolved:{text:string;origins:Record<number,number>}={text:'',origins:{}};
const scriptDecisions=new Map<string,Decision>(),scriptChoices=new Map<string,boolean>();
let markdownDraft:{root:string|null;text:string;lines:any[]}|null=null;
function legacyCurrentReview(){return reviewRows(scriptBase,markdownDraft?.text??'');}
function legacyUnresolvedScript(){return legacyCurrentReview().filter(r=>r.kind!=='same'&&!scriptDecisions.has(r.key)).length;}
function legacyScriptBlocked(){return scriptPreviewPending||!!scriptPreviewError||legacyUnresolvedScript()>0||scriptBaseGeneration!==state.project?.generation;}
function legacyScriptStatus(){return scriptBaseGeneration!==state.project?.generation?'保存済み台本が更新されました。プロジェクトを開き直してください。':scriptPreviewError||`未確認 ${legacyUnresolvedScript()}件${scriptPreviewPending?' ／ 読み上げ対象を更新中':' ／ 承認した変更だけを確定します'}`;}
function legacyScriptDiffHtml(){
 const rows=legacyCurrentReview(),changed=rows.filter(r=>r.kind!=='same');
 return `<p class="diff-count">追加 ${changed.filter(r=>r.kind==='added').length}行 ／ 削除 ${changed.filter(r=>r.kind==='removed').length}行</p>${changed.length?rows.map((r,index)=>r.kind==='same'?'':`<div class="diff-row diff-${r.kind}"><b aria-label="${r.kind==='added'?'追加':'削除'}">${r.kind==='added'?'＋':'−'}</b><span class="diff-text">${esc(r.text)}</span><span class="diff-decisions">${(['accept','reject'] as const).map(choice=>`<button data-review-index="${index}" data-decision="${choice}" aria-pressed="${scriptDecisions.get(r.key)===choice}">${choice==='accept'?'承認':'却下'}</button>`).join('')}</span></div>`).join(''):'<p class="muted">変更はありません（空行の増減は無視します）。</p>'}`;
}
function legacyScriptTargetHtml(){return (markdownDraft?.lines??[]).filter(x=>String(x.text??'').trim()).map(x=>`<button id="source-line-${x.line}" class="source-line ${x.enabled?'enabled':'disabled'}" aria-pressed="${x.enabled}" data-script-line="${x.line}"><span>${x.enabled?'☑':'☐'}</span><b>${['本文','部','章','節','項'][x.kind]??'本文'}</b><em>${esc(x.text||x.raw)}</em></button>`).join('');}
function legacyUpdateScriptPanels(){
 if(tab!=='script')return;
 const diff=document.getElementById('script-difference');if(diff)diff.innerHTML=legacyScriptDiffHtml();
 const targets=document.getElementById('script-target-list');if(targets)targets.innerHTML=legacyScriptTargetHtml();
 const status=document.getElementById('script-review-status');if(status)status.textContent=legacyScriptStatus();
 const commit=root.querySelector<HTMLButtonElement>('[data-action=markdown_commit]');if(commit)commit.disabled=busy||state.busy||legacyScriptBlocked();
 legacyBindScriptDecisions();
}
function choiceKey(row:any,origins=scriptResolved.origins){return origins[row.line]!==undefined?`old:${origins[row.line]}`:`new:${row.line}:${row.raw}`;}
function scheduleScriptPreview(){
 clearTimeout(scriptTimer);scriptPreviewVersion++;scriptPreviewPending=true;scriptPreviewError='';updateScriptPanels();
 scriptTimer=setTimeout(()=>void previewScript(),120);
}
async function previewScript(){
 clearTimeout(scriptTimer);const version=++scriptPreviewVersion,draft=markdownDraft;if(!draft)return;
 scriptPreviewPending=true;scriptPreviewError='';
 const result=resolveReview(scriptBase,draft.text,legacyCurrentReview(),scriptDecisions);
 try{
  const parsed=await rpc<{lines:any[]}>('markdown_preview',{text:result.text});
  if(version!==scriptPreviewVersion||draft!==markdownDraft)return;
  const originals=(state.project as any)?.script_lines??[];
  draft.lines=parsed.lines.map(row=>({...row,enabled:scriptChoices.get(choiceKey(row,result.origins))??originals.find((r:any)=>r.line===result.origins[row.line])?.enabled??row.enabled}));
  scriptResolved=result;
 }catch(e){if(version===scriptPreviewVersion)scriptPreviewError=String(e);}
 finally{if(version===scriptPreviewVersion){scriptPreviewPending=false;updateScriptPanels();}}
}
async function acceptMarkdown(result:{text:string;lines:any[]}){
 ensureScriptDraft();
 markdownDraft!.text=scriptImportMode==='append'&&markdownDraft!.text?markdownDraft!.text+'\n\n'+result.text:result.text;
 const keys=new Set(legacyCurrentReview().map(r=>r.key));for(const key of scriptDecisions.keys())if(!keys.has(key))scriptDecisions.delete(key);
 await previewScript();
}
function setScriptDrag(active:boolean){root.querySelector(state.project?'.script-workspace':'.welcome')?.classList.toggle('drag-over',active&&(!state.project||tab==='script')&&!busy&&!state.busy);}
async function loadDroppedMarkdown(paths:string[]){
 if(!state.project){
  if(busy||state.busy||dialogAction)return;
  if(paths.length!==1||!paths[0].toLowerCase().endsWith('.scriptsync')){notice('ScriptSyncプロジェクトを1件ドロップしてください',true);return;}
  await act('open',{path:paths[0]});return;
 }
 if(tab!=="script"||!state.project){notice("プロジェクトを開き、台本画面でドロップしてください",true);return;}
 if(busy||state.busy||dialogAction){notice("処理が終わってからドロップしてください",true);return;}
 const projectRoot=state.root;
 busy=true;
 try{
  const result=await rpc<{text:string;lines:any[];names:string[];files?:{name:string;text:string}[]}>("markdown_drop",{paths});
  if(state.root!==projectRoot)return;
  if(hasSourceMode())await applyRegisteredFiles(result.files??[{name:result.names?.[0]??'原稿.md',text:result.text}]);else await acceptMarkdown(result);
  drafts.delete(`${selected}:script`);
  state.message=`読込順：${result.names.join(" → ")}。台本はまだ確定していません。`;
 }catch(e){state.message=String(e);}finally{busy=false;render();}
}
if(desktop){void listen("tauri://drag-enter",()=>setScriptDrag(true));void listen("tauri://drag-leave",()=>setScriptDrag(false));void listen<{paths:string[]}>("tauri://drag-drop",event=>{setScriptDrag(false);void loadDroppedMarkdown(event.payload.paths);}).catch(e=>notice(String(e),true));}
function render(){
 root.style.setProperty("--script-text-size",`${scriptFontSize}px`);
 const viewSegment=current(),nextViewKey=JSON.stringify([state.root,selected,tab,viewSegment?.revision,viewSegment?.text,viewSegment?.recording_draft]);if(nextViewKey!==recordingViewKey){recordingViewKey=nextViewKey;recordingViewVersion++;aiReview=null;if(viewSegment?.recording_draft!=null&&viewSegment.recording_draft!==viewSegment.text)recordingEditors.add(recordingEditorKey());else{recordingEditors.delete(recordingEditorKey());drafts.delete(`${selected}:recording`);}}
 const previousNavigation=root.querySelector<HTMLElement>("[data-navigation-scroll]");if(previousNavigation)saveScroll(navigationRenderedStage,previousNavigation.scrollTop);
 const priorScroll=root.querySelector<HTMLElement>("[data-navigation-scroll]");if(priorScroll)saveScroll(tab as Stage,priorScroll.scrollTop);
 root.removeAttribute("aria-busy");
 if(renderedKey){const fields:Record<string,string>={};root.querySelectorAll<HTMLTextAreaElement>('textarea[id]').forEach(el=>fields[el.id]=el.value);drafts.set(renderedKey,fields);}
 const p=state.project;if(!p&&sourceRoot!==undefined){sourceEpoch++;sourcePreviewVersion++;sourceSaveScheduled=false;sourceSavePromise=Promise.resolve();sourceDrafts.clear();sourceOrder=[];selectedSource="";sourceRoot=undefined;sourceDirty=false;sourceSaveError='';sourceCommitError='';clearTimeout(sourcePreviewTimer);clearTimeout(sourceSaveTimer);}root.classList.toggle("welcome-root",!p);root.style.gridTemplateRows=p?"auto auto minmax(0,1fr) auto":"";
 const oldPlayer=document.getElementById("player")as HTMLAudioElement|null;
 const keepPlayer=oldPlayer&&!oldPlayer.paused?oldPlayer:null;
 if(!p){root.innerHTML=`<main class="welcome"><h1>読みあわせ</h1><div class="welcome-options"><section>${button("new","新規プロジェクト",'class="primary"')}</section><section>${button("open","開く")}</section></div><ol class="flow-graphic">${["台本","録音","読み確認・補正","比較・採点","結合・出力"].map((x,i)=>`<li><b>${i+1}</b> ${x}</li>`).join("")}</ol><span id="notice" role="status">${esc(state.message?.startsWith('文字起こし結果を保存できません:')?'':state.message)}</span></main>`;renderedKey="";bind();}
 else{
 if(!current())selected=activeSegments()[0]?.id??"";const s=current();
 resetNavigation(state.root??p.title);
 const exportContext={confirm:confirmAction,project:p,selected,select:(_id:string)=>{},rpc,play:(file:string,hash:string)=>play(file,hash),notice};
 const stage=tab as Stage;
 ensureScriptDraft();
 const sidebar=tab==="export"||(tab==="script"&&(hasSourceMode()||!markdownDraft!.lines.length))?"":tab==="script"?`<aside class="navigation-aside"><label>台本フィルタ<select id="filter">${optionsFor("script").map(([value,label])=>`<option value="${value}" ${filterFor(stage)===value?"selected":""}>${label}</option>`).join("")}</select></label><nav data-navigation-scroll aria-label="元Markdownの構成">${renderSourceTree(markdownDraft!.lines)}</nav></aside>`:`<aside class="navigation-aside"><label>台本フィルタ<select id="filter">${optionsFor(stage as "recording"|"reading"|"evaluation").map(([value,label])=>`<option value="${value}" ${filterFor(stage)===value?"selected":""}>${label}</option>`).join("")}</select></label><nav data-navigation-scroll aria-label="確定台本ツリー">${renderSegmentTree(stage==="recording"?recordingNavigationRows(p.segments,(p as any).script_sources??[]):p.segments,stage as "recording"|"reading"|"evaluation",selected)}</nav></aside>`;
 root.innerHTML=`<header>${projectNameEditing?`<input id="project-name" aria-label="プロジェクト名" value="${esc(projectNameValue)}">`:`<button id="project-name-button" title="クリックしてプロジェクト名を変更">${esc(p.title)}</button>`}<div class="statusbar"><span id="notice" role="status">${esc(state.message?.startsWith('文字起こし結果を保存できません:')?'':state.message)}</span><span id="meter"></span>${button("save_project","保存")}${button("close_project","閉じる",'class="button-large"')}${button("settings","設定",'class="button-large"')}</div></header>${renderStageBar(stage,activeSegments().length>0&&activeSegments().every(s=>s.takes.some(t=>t.id===s.selected&&t.status==="ready")))}<div class="layout navigation-layout ${!sidebar?"no-sidebar":""}">${sidebar}<main>${tab==="script"?scriptTab():tab==="export"?modernExportView(exportContext):s?segmentView(s):"<p>台本画面で原稿を追加してください。</p>"}<div id="stage-extras" class="stage-extras"></div></main></div><footer><label>試聴 <audio id="player" controls></audio></label></footer>`;
 if(tab==="script")root.querySelector("footer")?.setAttribute("hidden","");
 if(keepPlayer)document.getElementById("player")?.replaceWith(keepPlayer);
 renderedKey=`${selected}:${tab}`;for(const [id,value]of Object.entries(drafts.get(renderedKey)??{})){const field=document.getElementById(id);if(field instanceof HTMLTextAreaElement&&id!=="markdown-source")field.value=value;}
 if(s&&(tab==="reading"||tab==="evaluation")){enhance(s);comparisonTools(s);ruleView(s);}

 if(tab==="reading"||tab==="evaluation")batchView(tab);
 if(tab==="recording"){testGuide();renderRecordingAsrCards(s);bindContinuousControls();syncAdoptionTargets();bindRecordingResize();}
 fitWorkspace();bind();bindProjectName();bindSourceScriptTab();bindBatch();updateMeter();void loadTakeWaves();
 if(tab==="recording"&&s)bindTakeTrim({segment:s,rpc:async<T>(action:string,payload?:unknown)=>{const result=await rpc<T>(action,payload);if(action!=="trim_take")return result;const latest=await rpc<Snapshot>("state");return latest.project?.segments.find(x=>x.id===s.id)?.takes.find(x=>x.id===(payload as {take:string}).take) as T;},play,isPlaying:take=>playingTake===take&&!player()?.paused,isCurrent:take=>playingTake===take,playbackPosition:()=>player()?.currentTime??0,pause:()=>{player()?.pause();syncTakePlayback();},resume:async()=>{await player()?.play();syncTakePlayback();},seek:(seconds:number)=>{const audio=player();if(audio)audio.currentTime=Math.max(0,seconds);},stop:async()=>{const audio=player();if(audio)await stopNativeAudio(audio);syncTakePlayback();},notice,onSaved:async()=>{const audio=player();if(audio){audio.pause();audio.currentTime=0;}await refresh(true);}});
 if(player()){player().onplay=syncTakePlayback;player().onpause=syncTakePlayback;player().onended=()=>{updateTakeProgress();syncTakePlayback();};}syncTakePlayback();
 if(tab==='recording')arrangeTakeControls();
 if(tab==='recording'&&s)bindTakeJoin({projectId:(p as typeof p & {id:string}).id,segment:s,disabled:busy||state.busy||continuousRecording,rpc,play:async(file,hash)=>{await play(file,hash);},stop:()=>{player()?.pause();},prepare:async()=>{if(busy||state.busy||continuousRecording)return false;if(!await guardTakeTrimMove(()=>{}))return false;await saveScriptDraft();player()?.pause();return true;},onSaved:async()=>{await refresh(true);},notice});
 bindTrimNavigation();
 if(tab==="export")bindExportView(exportContext);
 navigationRenderedStage=stage;const navScroll=root.querySelector<HTMLElement>('[data-navigation-scroll]');if(navScroll)navScroll.scrollTop=scrollFor(stage);
 root.querySelectorAll<HTMLDetailsElement>('[data-tree]').forEach(el=>el.ontoggle=()=>setCollapsed(stage,el.dataset.tree!,!el.open));
 followNavigation(root,state.root??'',stage,selected);
 }
 if(busy||state.busy){root.setAttribute("aria-busy","true");root.querySelectorAll<HTMLButtonElement>("button").forEach(b=>{if(!["stop","cancel_record"].includes(b.dataset.action??"")&&b.id!=="continuous-stop")b.disabled=true;});root.querySelectorAll<HTMLInputElement>('input,textarea,select').forEach(el=>el.disabled=!(el.id==='text'&&tab==='recording'&&state.job==='recording'&&hasSourceMode()));}
 if(dialogAction){root.insertAdjacentHTML("beforeend",`<div id="dialog-modal" class="dialog-modal" role="dialog" aria-modal="true"><div><strong>${esc(dialogAction)}</strong><p>選択画面を閉じるまでお待ちください。</p></div></div>`);}
 if(deleteRequest)showDeleteModal(deleteRequest);
 if(qualityRequest)showQualityConfirmation(qualityRequest.take,qualityRequest.warning);
}
function legacyBindScriptDecisions(){
 root.querySelectorAll<HTMLButtonElement>('[data-review-index]').forEach(b=>b.onclick=()=>{
  if(busy||state.busy)return;
  const row=legacyCurrentReview()[Number(b.dataset.reviewIndex)];if(!row)return;
  scriptDecisions.set(row.key,b.dataset.decision as Decision);scheduleScriptPreview();
 });
 root.querySelectorAll<HTMLButtonElement>('[data-script-line]').forEach(b=>b.onclick=()=>{
  if(busy||state.busy||scriptPreviewPending)return;
  const row=markdownDraft?.lines.find(x=>x.line===Number(b.dataset.scriptLine));if(!row)return;
  row.enabled=!row.enabled;scriptChoices.set(choiceKey(row),row.enabled);updateScriptPanels();
 });
}
function legacyBindScriptTab(){
 const mode=document.getElementById('script-import-mode') as HTMLSelectElement|null;
 if(mode)mode.onchange=()=>{scriptImportMode=mode.value;};
 const input=document.getElementById('markdown-source') as HTMLTextAreaElement|null;
 if(input)input.oninput=()=>{
  if(!markdownDraft)return;markdownDraft.text=input.value;
  const keys=new Set(legacyCurrentReview().map(r=>r.key));for(const key of scriptDecisions.keys())if(!keys.has(key))scriptDecisions.delete(key);
  scheduleScriptPreview();
 };
 const editor=root.querySelector<HTMLElement>('.script-editor');
 if(editor){editor.ondragover=e=>{if(e.dataTransfer?.types.includes('Files')){e.preventDefault();setScriptDrag(true);}};editor.ondragleave=e=>{if(!editor.contains(e.relatedTarget as Node))setScriptDrag(false);};editor.ondrop=()=>setScriptDrag(false);}
 bindScriptDecisions();bindReviewAll();
 root.querySelectorAll<HTMLButtonElement>('[data-collapse-pane]').forEach(button=>button.onclick=()=>{const index=Number(button.dataset.collapsePane);scriptCollapsed[index]=!scriptCollapsed[index];render();});
 const columns=root.querySelector<HTMLElement>('.script-columns');
 root.querySelectorAll<HTMLElement>('[data-separator]').forEach(bar=>{
  const index=Number(bar.dataset.separator);
  const move=(delta:number)=>{if(scriptCollapsed[index]||scriptCollapsed[index+1])return;const total=scriptWidths[index]+scriptWidths[index+1];const left=Math.max(.45,Math.min(total-.45,scriptWidths[index]+delta));scriptWidths[index]=left;scriptWidths[index+1]=total-left;if(columns)columns.style.gridTemplateColumns=`${scriptWidths[0]}fr 8px ${scriptWidths[1]}fr 8px ${scriptWidths[2]}fr`;bar.setAttribute('aria-valuenow',String(Math.round(left/total*100)));};
  bar.onkeydown=e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();move(e.key==='ArrowLeft'?-.08:.08);}};
  let previous=0;
  bar.onpointerdown=e=>{previous=e.clientX;bar.setPointerCapture(e.pointerId);};
  bar.onpointermove=e=>{if(!bar.hasPointerCapture(e.pointerId)||!columns)return;move((e.clientX-previous)/Math.max(1,columns.clientWidth-16)*3);previous=e.clientX;};
  bar.onpointerup=e=>{if(bar.hasPointerCapture(e.pointerId))bar.releasePointerCapture(e.pointerId);};
 });
 const bindAction=(name:string,callback:()=>Promise<void>)=>{const el=root.querySelector<HTMLButtonElement>(`[data-action="${name}"]`);if(el)el.onclick=()=>void callback();};
 bindAction('markdown_import',async()=>{if(busy)return;busy=true;dialogAction='台本ファイルを選択しています';render();try{const r=await rpc<{text:string;lines:any[]}>('markdown_import');if(r){await acceptMarkdown(r);drafts.delete(`${selected}:script`);}}catch(e){state.message=String(e);}finally{busy=false;dialogAction='';render();}});
 bindAction('markdown_commit',async()=>{
  if(busy||state.busy||scriptBlocked())return;
  const text=scriptResolved.text,lines=markdownDraft!.lines.map(row=>({...row,previous_line:scriptResolved.origins[row.line]??null}));
  if(await act('markdown_commit',{text,lines,base_generation:scriptBaseGeneration})){
   markdownDraft=null;scriptPreviewVersion++;drafts.clear();tab='script';render();
  }
 });
}
let sourceBaselines=new Map<string,SourceDraft>();let baselineProject:string|null|undefined;
function rememberSourceBaseline(draft:SourceDraft,force=false){if(force||!sourceBaselines.has(draft.source.id))sourceBaselines.set(draft.source.id,structuredClone(draft));}
function restoreSourceEditing(){
 const draft=selectedDraft(),baseline=draft&&sourceBaselines.get(draft.source.id);if(!draft||!baseline||busy||state.busy)return;
 sourcePreviewVersion++;clearTimeout(sourcePreviewTimer);sourcePreviewPending=false;sourcePreviewError='';
 const restored=structuredClone(baseline);restored.source=draft.source;sourceDrafts.set(draft.source.id,restored);
 queueSourceDraftSave();render();
}
function bindProjectName(){
 const button=document.getElementById('project-name-button');if(button)button.onclick=()=>{if(busy||state.busy)return;projectNameValue=state.project!.title;projectNameEditing=true;render();const input=document.getElementById('project-name') as HTMLInputElement;input.focus();input.select();};
 const input=document.getElementById('project-name') as HTMLInputElement|null;
 if(input){input.oninput=()=>projectNameValue=input.value;input.onkeydown=event=>{if(event.isComposing)return;if(event.key==='Escape'){projectNameEditing=false;render();}if(event.key==='Enter'){event.preventDefault();void renameProject();}};}
}
async function renameProject(){
 if(projectNamePending||busy||state.busy||!state.project)return;
 if(projectNameValue.trim()===state.project.title){projectNameEditing=false;render();return;}
 projectNamePending=true;
 try{
  await draftSave;if(hasSourceMode())await flushSourceDraft();
  if(!await guardTakeTrimMove(()=>{}))return;
  player()?.pause();await endContinuous();busy=true;render();
  await rpc('project_rename',{name:projectNameValue,project_id:(state.project as any).id,base_generation:hasSourceMode()?sourceGeneration:state.project.generation});
  projectNameEditing=false;await refresh(true);
 }catch(error){state.message=String(error);}finally{projectNamePending=false;busy=false;render();}
}
let pendingExchange:ExchangePreview|null=null;
let exchangeSourceId="";
let sourceDrafts=new Map<string,SourceDraft>();
const recordingFeedbackPending=new Map<string,string>();
let sourceOrder:string[]=[];
let selectedSource="";
let deletedSourceIds=new Set<string>();
let renamingSource="";
let sourceRenamePending=false;
let sourceEpoch=0;
let sourceRoot:string|null|undefined,sourceRevision=0,sourceGeneration=-1,sourceDirty=false,sourceSaveTimer:ReturnType<typeof setTimeout>|undefined,sourcePreviewTimer:ReturnType<typeof setTimeout>|undefined,sourceSaveVersion=0,sourceSaveScheduled=false,sourceSavePromise:Promise<void>=Promise.resolve();
let sourcePreviewVersion=0,sourcePreviewPending=false,sourcePreviewError="",sourceSaveError="",sourceCommitError="";
let persistedSourceDraft='';
function sourceDraftFingerprint(){return JSON.stringify({sources:sourceOrder.map(id=>sourceDrafts.get(id)).filter((draft):draft is SourceDraft=>!!draft).map(sourcePayload),deleted:[...deletedSourceIds]});}
function hasSourceMode(){return Array.isArray((state.project as any)?.script_sources);}
function ensureScriptDraft(){
 if(!hasSourceMode()){legacyEnsureScriptDraft();return;}
 const p=state.project as any,sources=p.script_sources as ScriptSource[];
 const projectKey=p.id??state.root;if(baselineProject!==projectKey){sourceBaselines.clear();baselineProject=projectKey;}
 if(sourceRoot!==state.root||!sourceOrder.length||sources.some(source=>!sourceDrafts.has(source.id))){
  sourceEpoch++;clearTimeout(sourceSaveTimer);clearTimeout(sourcePreviewTimer);sourceSaveScheduled=false;sourcePreviewPending=false;sourcePreviewVersion++;sourceSavePromise=Promise.resolve();sourceDrafts=new Map(sources.map(source=>[source.id,makeDraft(source)]));sourceOrder=sources.map(source=>source.id);deletedSourceIds=new Set(p.pending_source_deletions??[]);selectedSource=sourceOrder.find(id=>!deletedSourceIds.has(id))??"";sourceRoot=state.root;sourceRevision=p.script_revision??0;sourceGeneration=p.generation??-1;sourceDirty=false;sourceSaveError='';sourceCommitError='';
 }else if(p.generation!==undefined&&p.generation>sourceGeneration){if(p.script_revision!==sourceRevision){sourceSaveError='確定台本が更新されています。閉じて開き直してください。';}sourceGeneration=p.generation;}
 sourceDrafts.forEach(draft=>rememberSourceBaseline(draft));
 if(!sourceDirty)persistedSourceDraft=sourceDraftFingerprint();
}
function selectedDraft(){ensureScriptDraft();return sourceDrafts.get(selectedSource);}
function sourceRows(){ensureScriptDraft();return sourceOrder.map(id=>sourceDrafts.get(id)).filter((x):x is SourceDraft=>!!x);}
function unresolvedScript(){return hasSourceMode()?sourceRows().filter(draft=>!deletedSourceIds.has(draft.source.id)).reduce((total,draft)=>total+unresolvedSource(draft),0):legacyUnresolvedScript();}
function scriptBlocked(){return hasSourceMode()?scriptAlreadyConfirmed()||sourcePreviewPending||!!sourcePreviewError||!!sourceSaveError||unresolvedScript()>0:legacyScriptBlocked();}
function scriptStatus(){return hasSourceMode()?sourceSaveError||sourceCommitError||sourcePreviewError||(scriptAlreadyConfirmed()?'台本確定済み':`未確認 ${unresolvedScript()}件${sourcePreviewPending?' ／ 読み上げ対象を更新中':' ／ ファイルごとに承認してから全体を確定します'}`):legacyScriptStatus();}
function scriptSeparator(index:number){return `<div class="script-separator" role="separator" tabindex="0" aria-label="${index+1}番目のペイン境界" aria-orientation="vertical" data-separator="${index}" aria-valuemin="15" aria-valuemax="85" aria-valuenow="50"></div>`;}
function sourceListHtml(){return `<div class="script-source-actions">${button('script_empty','新規')}${button('script_import','開く')}${button('exchange_import','WebZip取り込み')}${button('script_rename','名前変更',selectedDraft()?'':'disabled')}${button('script_delete','削除',selectedDraft()?'':'disabled')}</div><div id="script-source-list" class="script-source-list">${sourceRows().filter(draft=>!deletedSourceIds.has(draft.source.id)).map(draft=>`<div class="script-source-row">${renamingSource===draft.source.id?`<input id="script-source-name" aria-label="原稿名" value="${esc(draft.source.name)}">`:`<button draggable="false" class="script-source ${draft.source.id===selectedSource?'selected':''}" data-source-id="${esc(draft.source.id)}" data-source-index="${sourceOrder.indexOf(draft.source.id)}"><b title="${esc(draft.source.name)}">${esc(draft.source.name||'無題の原稿')}</b><span>${unresolvedSource(draft)?`未確認 ${unresolvedSource(draft)}件`:'差分確認済み'}</span></button>`}</div>`).join('')||'<p class="muted">原稿ファイルを開いてください。</p>'}</div>${deletedSourceIds.size?`<div class="script-pending-deletions">${[...deletedSourceIds].map(id=>`<p>${esc(sourceDrafts.get(id)?.source.name??'原稿')}：削除予定 <button data-source-restore="${esc(id)}">取り消す</button></p>`).join('')}</div>`:''}`;}
function currentReview(){return hasSourceMode()?(selectedDraft()?reviewRows(selectedDraft()!.source.confirmed_text,selectedDraft()!.text):[]):legacyCurrentReview();}
let fullReview=false,expandedReview=false;
function scriptDiffHtml(){if(!hasSourceMode())return legacyScriptDiffHtml();const draft=selectedDraft();if(!draft)return '<p class="muted">左で原稿を選択してください。</p>';const rows=currentReview(),changed=rows.filter(row=>row.kind!=="same");return `<div class="script-diff-mode"><button data-diff-mode="changes" aria-pressed="${!fullReview}">変更箇所のみ</button><button data-diff-mode="full" aria-pressed="${fullReview}">全文（左右比較）</button>${fullReview?`<button data-diff-expand>${expandedReview?'元の幅へ':'広く表示'}</button>`:''}</div><div class="script-review-toolbar"><p class="diff-count">追加 ${changed.filter(row=>row.kind==='added').length}行 ／ 削除 ${changed.filter(row=>row.kind==='removed').length}行</p><div class="script-review-all">${button('script_approve_all','すべて承認',`aria-pressed="${changed.length>0&&unresolvedSource(draft)===0}"`)}${button('script_clear_all','すべて解除')}</div></div>${fullReview?fullDiffHtml(draft.source.confirmed_text,draft.text,rows,key=>draft.decisions.get(key)==='accept'):changed.length?rows.map((row,index)=>row.kind==='same'?'':`<div class="diff-row diff-${row.kind}"><b>${row.kind==='added'?'＋':'−'}</b><span class="diff-text">${esc(row.text)}</span><button data-review-index="${index}" aria-pressed="${draft.decisions.get(row.key)==='accept'}">承認</button></div>`).join(''):'<p class="muted">変更はありません。</p>'}`;}
function lineToken(line:any){return String(line.line);}
function mappingDetails(draft:SourceDraft,line:any){
 if(!line.enabled)return `<select class="source-mapping" aria-label="${line.line+1}行目の対応先" disabled><option>対象外</option></select>`;
 const pending=new Set(((state.project as any)?.deletion_records??[]).filter((r:any)=>r.status==='pending').flatMap((r:any)=>[r.segment_id,...(r.segment_ids??[])]));
 const archived=((state.project as any)?.archived_segments??[]).filter((s:any)=>!pending.has(s.id));
 const mapping=sourceMapping(draft,line,state.project?.segments??[],archived);
 return `<select class="source-mapping" data-previous-id="${esc(lineToken(line))}" aria-label="${line.line+1}行目の対応先" ${mapping.matched?'disabled':''}><option value="">(新規)</option>${mapping.candidates.map(segment=>`<option value="${esc(segment.id)}" ${mapping.selected===segment.id?'selected':''}>${esc(segment.text||'空の発話')}${segment.source_line!=null?`（${segment.source_line+1}行）`:''}</option>`).join('')}</select>`;
}
function scriptTargetHtml(){if(!hasSourceMode())return legacyScriptTargetHtml();const draft=selectedDraft();return readingLines(draft?.lines??[]).filter(line=>String((line as any).text??(line as any).raw??'').trim()).map(line=>`<div class="source-target-row" data-target-line="${line.line}"><button draggable="false" class="source-line ${line.enabled?'enabled':'disabled'}" aria-pressed="${line.enabled}" data-script-line="${line.line}"><span>${line.enabled?'☑':'☐'}</span><em>${esc((line as any).text??(line as any).raw??'')}</em></button>${mappingDetails(draft!,line)}</div>`).join('')||'<p class="muted">読み上げ対象の行はありません。</p>';}
function scriptTab(){if(!hasSourceMode())return legacyScriptTab();ensureScriptDraft();return `<section class="script-tab script-workspace ${fullReview&&expandedReview?'review-expanded':''}"><div class="script-heading"><h2>台本</h2>${button('script_archives','アーカイブ管理')}</div><div class="script-columns script-four-columns" style="grid-template-columns:${scriptGrid()}"><section class="script-files ${scriptCollapsed[0]?'collapsed':''}">${scriptPaneHeading(0,'原稿を登録する')}${sourceListHtml()}</section>${scriptSeparator(0)}<section class="script-editor ${scriptCollapsed[1]?'collapsed':''}">${scriptPaneHeading(1,'原稿を閲覧／編集する')}<div class="script-restore">${button('script_restore','編集を取り消す',`title="原稿の読込時点へ戻す" ${selectedDraft()?'':'disabled'}`)}</div><textarea id="markdown-source" aria-label="選択した原稿を編集" spellcheck="false" ${selectedDraft()?'':'disabled'}>${esc(selectedDraft()?.text??'')}</textarea></section>${scriptSeparator(1)}<section class="script-review ${scriptCollapsed[2]?'collapsed':''}">${scriptPaneHeading(2,'差分を確認する')}<div id="script-difference" class="script-difference">${scriptDiffHtml()}</div></section>${scriptSeparator(2)}<section class="script-targets ${scriptCollapsed[3]?'collapsed':''}">${scriptPaneHeading(3,'読み上げ対象を選択する')}<p class="script-target-help">読み上げる必要がない文章については文字をクリックして取り消し線を引いてください</p><div id="script-target-list" class="source-list">${scriptTargetHtml()}</div></section></div><div class="script-bottom">${button('script_commit','台本確定',`class="primary" ${scriptBlocked()?'disabled':''}`)}${button('exchange_export','エクスポート',scriptOutputBlocked()?'disabled':'')}${button('script_send','アップロード',scriptOutputBlocked()?'disabled':'')}<span id="script-review-status">${scriptStatus()}</span>${pendingExchange?button('exchange_audio','取込音声を追加'):''}</div></section>`;}
let scriptWidths=[1,1,1,1];
let scriptCollapsed=[false,false,false,false];
function scriptGrid(){return scriptWidths.flatMap((width,index)=>{const column=scriptCollapsed[index]?(index===0?'var(--script-files-collapsed, 180px)':'52px'):`minmax(0, ${width}fr)`;return index<3?[column,'8px']:[column];}).join(' ');}
function scriptInfo(index:number){const messages=["現在、TXT形式とMD形式のテキストデータの読み込みに対応しています。同じ名前のファイルを読み込むと、前回との差分モードになります。","ここで変更した内容は、取り込んだ原稿のMDファイルには影響を与えません。","ここでは、台本確定された時点と、新たに読み込まれた原稿との差分を表示しています。","無効化したものは録音対象から除外できます。データは即座に削除されません。完全消去を希望する場合は、アーカイブ管理ボタンから削除を行ってください。"];return `<span class="script-info"><button type="button" data-script-info aria-label="説明" aria-expanded="false" aria-describedby="script-info-${index}">i</button><span role="tooltip" id="script-info-${index}">${messages[index]}</span></span>`;}
function scriptAlreadyConfirmed(){
 if(sourceDirty||sourceSaveScheduled||sourceDraftFingerprint()!==persistedSourceDraft||deletedSourceIds.size||!sourceOrder.length||!((state.project as any)?.script_revision??0))return false;
 const signature=(lines:ScriptSource["lines"])=>JSON.stringify(readingLines(lines).map(line=>[line.line,line.enabled]));
 return sourceOrder.every(id=>{const draft=sourceDrafts.get(id),source=(((state.project as any)?.script_sources??[]) as ScriptSource[]).find(source=>source.id===id);return !!draft&&!!source&&draft.text===source.confirmed_text&&signature(draft.lines)===signature(source.lines)&&!state.project?.segments.some(segment=>segment.source_id===id&&segment.recording_draft!=null&&segment.recording_draft!==segment.text);});
}
function scriptOutputBlocked(){return busy||state.busy||!scriptAlreadyConfirmed()||sourceSaveScheduled||sourcePreviewPending||!!sourceSaveError||!!sourceCommitError||!!sourcePreviewError||deletedSourceIds.size>0||!selectedDraft()||!(state.script_export_ready_source_ids??[]).includes(selectedSource);}
function scriptPaneHeading(index:number,title:string){return `<div class="script-pane-heading"><h3 title="${title}">${title}${scriptInfo(index)}</h3><button data-collapse-pane="${index}" aria-label="${title}を${scriptCollapsed[index]?'展開':'折りたたむ'}" aria-expanded="${!scriptCollapsed[index]}">${scriptCollapsed[index]?'›':'‹'}</button></div>`;}
function bindReviewAll(){
 root.querySelectorAll<HTMLButtonElement>('[data-diff-mode]').forEach(button=>button.onclick=()=>{fullReview=button.dataset.diffMode==='full';render();});
 const expand=root.querySelector<HTMLButtonElement>('[data-diff-expand]');if(expand)expand.onclick=()=>{expandedReview=!expandedReview;render();};
 const approve=root.querySelector<HTMLButtonElement>('[data-action=script_approve_all]');
 if(approve)approve.onclick=()=>{const draft=selectedDraft();if(!draft)return;currentReview().filter(row=>row.kind!=="same").forEach(row=>draft.decisions.set(row.key,'accept'));queueSourceDraftSave();updateScriptPanels();};
 const clear=root.querySelector<HTMLButtonElement>('[data-action=script_clear_all]');
 if(clear)clear.onclick=()=>{selectedDraft()?.decisions.clear();queueSourceDraftSave();updateScriptPanels();};
}
function queueSourcePreview(){sourceDirty=true;sourceSaveVersion++;clearTimeout(sourcePreviewTimer);sourcePreviewPending=true;sourcePreviewError='';const version=++sourcePreviewVersion,sourceId=selectedSource;updateScriptPanels();sourcePreviewTimer=setTimeout(()=>void previewSelectedSource(version,sourceId),120);}
async function previewSelectedSource(version:number,sourceId=selectedSource){
 const draft=sourceDrafts.get(sourceId);if(!draft)return;
 const text=draft.text;
 try{
  const parsed=await rpc<{lines:any[]}>('markdown_preview',{text});
  if(version!==sourcePreviewVersion||draft!==sourceDrafts.get(sourceId)||text!==draft.text)return;
  updateParsedLines(draft,parsed.lines);sourcePreviewPending=false;queueSourceDraftSave();updateScriptPanels();
 }catch(error){if(version===sourcePreviewVersion){sourcePreviewError=String(error);sourcePreviewPending=false;updateScriptPanels();}}
}
function sourcePayloads(){return sourceRows().map(sourcePayload);}
function queueSourceDraftSave(){sourceDirty=true;sourceCommitError='';sourceSaveScheduled=true;sourceSaveVersion++;clearTimeout(sourceSaveTimer);sourceSaveTimer=setTimeout(startSourceSave,450);}
function startSourceSave(){if(!sourceSaveScheduled)return;sourceSaveScheduled=false;const version=sourceSaveVersion,epoch=sourceEpoch;sourceSavePromise=sourceSavePromise.then(()=>saveSourceDraft(version,epoch));}
async function flushSourceDraft(){
 do{if(sourceSaveScheduled){clearTimeout(sourceSaveTimer);startSourceSave();}await sourceSavePromise;}while(sourceSaveScheduled);
 if(sourceSaveError)throw new Error(sourceSaveError);
}
async function saveSourceDraft(version:number,epoch:number){
 if(epoch!==sourceEpoch)return;
 try{
  const drafts=sourceRows();
  for(const draft of drafts){
   const text=draft.text,parsed=await rpc<{lines:any[]}>('markdown_preview',{text});
   if(epoch!==sourceEpoch)return;
   if(text!==draft.text){queueSourceDraftSave();return;}
   updateParsedLines(draft,parsed.lines);
  }
  if(epoch!==sourceEpoch)return;
  const payload={project_id:(state.project as any)?.id,base_revision:sourceRevision,base_generation:sourceGeneration,deleted_source_ids:[...deletedSourceIds],sources:drafts.map(sourcePayload)};
  await rpc('script_validate_draft',payload);
  const savedFingerprint=sourceDraftFingerprint();
  const result=await rpc<{generation?:number;script_revision?:number}>('script_draft',payload);
  if(epoch!==sourceEpoch)return;
  sourceGeneration=result?.generation??sourceGeneration;sourceRevision=result?.script_revision??sourceRevision;sourceSaveError='';
  persistedSourceDraft=savedFingerprint;
  if(version===sourceSaveVersion&&sourceDraftFingerprint()===savedFingerprint)sourceDirty=false;
  // 未確定でも下書きは復元できる。確定本文と採用音声は変更しない。
  updateScriptPanels();
 }catch(error){if(epoch===sourceEpoch){sourceDirty=true;sourceSaveError=String(error);notice(`下書きを保存できません: ${sourceSaveError}`,true);updateScriptPanels();}}
}
 function updateScriptPanels(){if(!hasSourceMode()){legacyUpdateScriptPanels();return;}if(tab!=="script")return;const diff=document.getElementById('script-difference');if(diff){const scroller=diff.querySelector('.full-diff-scroll'),top=scroller?.scrollTop??diff.scrollTop,left=scroller?.scrollLeft??0;diff.innerHTML=scriptDiffHtml();const next=diff.querySelector('.full-diff-scroll')??diff;next.scrollTop=top;next.scrollLeft=left;}const targets=document.getElementById('script-target-list');if(targets)targets.innerHTML=scriptTargetHtml();const status=document.getElementById('script-review-status');if(status)status.textContent=scriptStatus();const commit=root.querySelector<HTMLButtonElement>('[data-action=script_commit]');if(commit)commit.disabled=busy||state.busy||scriptBlocked();root.querySelectorAll<HTMLButtonElement>('[data-action=exchange_export],[data-action=script_send]').forEach(button=>button.disabled=scriptOutputBlocked());root.querySelectorAll<HTMLElement>('[data-source-id]').forEach(el=>{const draft=sourceDrafts.get(el.dataset.sourceId!),badge=el.querySelector('span');if(draft&&badge)badge.textContent=unresolvedSource(draft)?`未確認 ${unresolvedSource(draft)}件`:'差分確認済み';});bindScriptDecisions();bindReviewAll();}
function bindTargetOrder(){
 const list=root.querySelector<HTMLElement>('#script-target-list');
 if(list)bindPointerReorder(list,'.source-target-row',item=>item.dataset.targetLine!, (from,to)=>{const draft=selectedDraft();if(!draft)return;reorderReading(draft,Number(from),Number(to));queueSourceDraftSave();updateScriptPanels();},()=>!busy&&!state.busy&&!sourcePreviewPending);
}
function bindScriptDecisions(){bindTargetOrder();if(!hasSourceMode()){legacyBindScriptDecisions();return;}root.querySelectorAll<HTMLButtonElement>('[data-review-index]').forEach(button=>button.onclick=()=>{const draft=selectedDraft(),row=currentReview()[Number(button.dataset.reviewIndex)];if(!draft||!row)return;draft.decisions.set(row.key,'accept');queueSourceDraftSave();updateScriptPanels();});root.querySelectorAll<HTMLButtonElement>('[data-script-line]').forEach(button=>button.onclick=()=>{const draft=selectedDraft(),line=draft?.lines.find(line=>line.line===Number(button.dataset.scriptLine));if(!line)return;line.enabled=!line.enabled;queueSourceDraftSave();updateScriptPanels();});root.querySelectorAll<HTMLSelectElement>('[data-previous-id]').forEach(select=>select.onchange=()=>{const draft=selectedDraft(),line=draft?.lines.find(line=>line.line===Number(select.dataset.previousId));if(!draft||!line)return;const id=select.value||undefined;if(id&&draft.lines.some(other=>other!==line&&(other as any).previous_id===id)){notice('同じ既存発話は一度だけ対応できます',true);select.value=(line as any).previous_id??'';return;}(line as any).previous_id=id;(line as any).keep=!!id;line.force_new=!id;line.previous_line=null;queueSourceDraftSave();updateScriptPanels();});}
async function applyRegisteredFiles(files:{name:string;text:string}[]){const applied:string[]=[];for(const file of files){const existing=sourceRows().find(draft=>draft.source.name===file.name);if(existing&&existing.text!==existing.source.confirmed_text&&!window.confirm(`未確定の「${file.name}」を読み込んだ内容で置き換えますか？`))continue;const id=existing?.source.id??crypto.randomUUID();sourceDrafts.set(id,importedSource(existing,file,id));rememberSourceBaseline(sourceDrafts.get(id)!,true);deletedSourceIds.delete(id);if(!sourceOrder.includes(id))sourceOrder.push(id);applied.push(id);}for(const id of sourceOrder){selectedSource=id;const version=++sourcePreviewVersion;await previewSelectedSource(version);}selectedSource=applied.at(-1)??selectedSource;queueSourceDraftSave();render();return applied;}
async function registerScriptFiles(){try{const result=await rpc<{files?:{name:string;text:string}[];text?:string}|null>('markdown_import');if(!result)return;const files=result.files??(result.text!==undefined?[{name:'原稿.md',text:result.text}]:[]);await applyRegisteredFiles(files);}catch(error){notice(String(error),true);}}
function addEmptyScriptSource(){const existing=new Set(sourceRows().map(draft=>draft.source.name));let number=1,name='空の原稿.md';while(existing.has(name)){number++;name=`空の原稿 (${number}).md`;}const id=crypto.randomUUID();sourceDrafts.set(id,makeDraft({id,name,kind:'markdown',confirmed_text:'',draft_text:'',lines:[],draft_lines:[]}));sourceOrder.push(id);selectedSource=id;queueSourceDraftSave();render();}
function beginSourceRename(){
 if(busy||state.busy||continuousRecording||!selectedDraft())return;
 renamingSource=selectedSource;scriptCollapsed[0]=false;render();
 const input=document.getElementById('script-source-name') as HTMLInputElement|null;input?.focus();input?.select();
}
async function finishSourceRename(name:string){
 if(sourceRenamePending)return;
 const id=renamingSource,draft=sourceDrafts.get(id);if(!draft)return;
 name=name.trim();if(!name){notice('原稿名を入力してください',true);return;}
 sourceRenamePending=true;
 try{
  await flushSourceDraft();
  const existing=sourceRows().find(other=>other.source.id!==id&&other.source.name===name&&!deletedSourceIds.has(other.source.id));
  if(existing){
   if(existing.text!==existing.source.confirmed_text&&!window.confirm(`未確定の「${name}」を読み込んだ内容で置き換えますか？`))return;
   sourceDrafts.set(existing.source.id,importedSource(existing,{name,text:draft.text},existing.source.id));rememberSourceBaseline(sourceDrafts.get(existing.source.id)!,true);
   deletedSourceIds.add(id);selectedSource=existing.source.id;
  }else draft.source.name=name;
  renamingSource='';queueSourceDraftSave();render();await flushSourceDraft();
 }catch(error){notice(String(error),true);}finally{sourceRenamePending=false;}
}
function markSourceDeleted(){
 if(!selectedDraft()||busy||state.busy)return;
 deletedSourceIds.add(selectedSource);selectedSource=sourceOrder.find(id=>!deletedSourceIds.has(id))??'';renamingSource='';queueSourceDraftSave();render();
}
document.addEventListener('keydown',event=>{
 if(event.key!=='F2'||event.repeat||tab!=='script'||!hasSourceMode()||event.target instanceof HTMLInputElement||event.target instanceof HTMLTextAreaElement||event.target instanceof HTMLSelectElement||document.querySelector('[role=dialog]'))return;
 event.preventDefault();beginSourceRename();
});
function bindSourceScriptTab(){
 root.querySelectorAll<HTMLButtonElement>('[data-script-info]').forEach(button=>{const place=()=>{const tip=button.nextElementSibling as HTMLElement,rect=button.getBoundingClientRect();tip.style.left=Math.max(8,Math.min(rect.left,window.innerWidth-396))+'px';tip.style.top=Math.min(rect.bottom+6,window.innerHeight-150)+'px';};button.onpointerenter=place;button.onfocus=place;button.onclick=()=>{place();button.setAttribute('aria-expanded',String(button.getAttribute('aria-expanded')!=='true'));};button.onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();button.setAttribute('aria-expanded','false');button.blur();}};});
 if(!hasSourceMode()){legacyBindScriptTab();return;}
 const action=(name:string,handler:()=>void)=>{const element=root.querySelector<HTMLButtonElement>(`[data-action="${name}"]`);if(element)element.onclick=handler;};
 const input=document.getElementById('markdown-source') as HTMLTextAreaElement|null;
 if(input)input.oninput=()=>{const draft=selectedDraft();if(!draft)return;sourceDirty=true;draft.text=input.value;draft.decisions.clear();queueSourcePreview();};
 root.querySelectorAll<HTMLButtonElement>('[data-source-id]').forEach(button=>button.onclick=()=>{renamingSource='';selectedSource=button.dataset.sourceId!;render();});
 const sourceList=root.querySelector<HTMLElement>('#script-source-list');
 if(sourceList)bindPointerReorder(sourceList,'.script-source',item=>item.dataset.sourceId!, (from,to)=>{const a=sourceOrder.indexOf(from),b=sourceOrder.indexOf(to);if(a<0||b<0)return;sourceOrder=reorder(sourceOrder,a,b);queueSourceDraftSave();render();},()=>!busy&&!state.busy&&!renamingSource);

 action('script_restore',restoreSourceEditing);
 action('script_send',()=>void (async()=>{if(scriptOutputBlocked())return;try{await openCloudUpload({rpc,notice,confirm:confirmAction,projectId:(state.project as any)?.id,scriptRevision:sourceRevision,generation:state.project?.generation,openSettings:()=>openSettings({rpc,notice})},selectedSource,'web');}catch(e){notice(String(e),true);}})());
 action('exchange_export',()=>void (async()=>{if(scriptOutputBlocked())return;try{const result=await rpc('exchange_export',{source_id:selectedSource,project_id:(state.project as any)?.id,base_generation:state.project?.generation,base_revision:sourceRevision,exported_at:new Date().toISOString()});if(result)notice('ZIP出力が完了しました');}catch(e){notice(String(e),true);}})());
 action('exchange_import',()=>void (async()=>{try{const result=await chooseExchange(rpc);if(!result)return;const selected=selectedDraft();const name=selected?.source.name??result.manifest.sourceFileName??'Web原稿.md';const applied=await applyRegisteredFiles([{name,text:result.manifest.source}]);if(!applied.length)return;pendingExchange=result;exchangeSourceId=applied[0];selectedSource=exchangeSourceId;render();notice('差分を確認して台本確定後に音声を追加してください。');}catch(e){notice(String(e),true);}})());
 action('exchange_audio',()=>void mergeExchangeAudio());
 action('script_import',()=>void registerScriptFiles());action('script_empty',addEmptyScriptSource);
 action('script_archives',()=>void (async()=>{try{await flushSourceDraft();await refresh(true);openArchiveManager({project:state.project!,getProject:()=>state.project!,rpc,play,stop:()=>player()?.pause(),refresh:async()=>{sourceRoot=undefined;await refresh(true);},notice});}catch(error){notice(String(error),true);}})());
 action('script_rename',beginSourceRename);action('script_delete',markSourceDeleted);
 root.querySelectorAll<HTMLButtonElement>('[data-source-restore]').forEach(button=>button.onclick=()=>{const id=button.dataset.sourceRestore!;deletedSourceIds.delete(id);selectedSource=id;queueSourceDraftSave();render();});
 const nameInput=root.querySelector<HTMLInputElement>('#script-source-name');
 if(nameInput)nameInput.onkeydown=event=>{if(event.isComposing)return;if(event.key==='Enter'){event.preventDefault();void finishSourceRename(nameInput.value);}if(event.key==='Escape'){event.preventDefault();renamingSource='';render();}};
 const source=selectedDraft();const actions=root.querySelector<HTMLElement>('.script-source-actions');if(source&&actions)bindLegacySources(actions,{source:{...source.source,draft_text:source.text},segments:[...(state.project?.segments??[]),...((state.project as any)?.archived_segments??[])],rpc,flush:flushSourceDraft,base:()=>({base_revision:sourceRevision,base_generation:sourceGeneration}),refresh:async()=>{sourceDrafts.clear();sourceOrder=[];sourceRoot=undefined;await refresh(true);},notice});
 action('script_approve_all',()=>{const draft=selectedDraft();if(!draft)return;currentReview().filter(row=>row.kind!=="same").forEach(row=>draft.decisions.set(row.key,'accept'));queueSourceDraftSave();updateScriptPanels();});
 action('script_clear_all',()=>{selectedDraft()?.decisions.clear();queueSourceDraftSave();updateScriptPanels();});
 action('script_commit',()=>void (async()=>{if(scriptBlocked())return;try{sourceCommitError='';await flushSourceDraft();if(scriptBlocked())return;const result=await rpc<{generation?:number;script_revision?:number}>('script_commit',{project_id:(state.project as any)?.id,base_revision:sourceRevision,base_generation:sourceGeneration,deleted_source_ids:[...deletedSourceIds],sources:sourcePayloads(),feedback:[...recordingFeedbackPending].map(([id,text])=>({id,text}))});sourceGeneration=result?.generation??sourceGeneration;sourceRevision=result?.script_revision??sourceRevision;sourceDrafts.clear();sourceBaselines.clear();sourceOrder=[];sourceRoot=undefined;drafts.clear();renderedKey='';focusTake='';await refresh(true);tab='script';render();await mergeExchangeAudio();}catch(error){sourceCommitError=`台本確定に失敗しました: ${String(error)}`;notice(sourceCommitError,true);updateScriptPanels();}})());
 bindScriptDecisions();bindReviewAll();
 root.querySelectorAll<HTMLButtonElement>('[data-collapse-pane]').forEach(button=>button.onclick=()=>{const index=Number(button.dataset.collapsePane);scriptCollapsed[index]=!scriptCollapsed[index];render();});
 const columns=root.querySelector<HTMLElement>('.script-columns');root.querySelectorAll<HTMLElement>('[data-separator]').forEach(bar=>{const index=Number(bar.dataset.separator);const move=(delta:number)=>{if(scriptCollapsed[index]||scriptCollapsed[index+1])return;const total=scriptWidths[index]+scriptWidths[index+1],left=Math.max(.45,Math.min(total-.45,scriptWidths[index]+delta));scriptWidths[index]=left;scriptWidths[index+1]=total-left;if(columns)columns.style.gridTemplateColumns=scriptGrid();};bar.onkeydown=event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();move(event.key==='ArrowLeft'?-.08:.08);}};let previous=0;bar.onpointerdown=event=>{previous=event.clientX;bar.setPointerCapture(event.pointerId);};bar.onpointermove=event=>{if(bar.hasPointerCapture(event.pointerId)&&columns){move((event.clientX-previous)/Math.max(1,columns.clientWidth)*4);previous=event.clientX;}};bar.onpointerup=event=>{if(bar.hasPointerCapture(event.pointerId))bar.releasePointerCapture(event.pointerId);};});
}

function showDeleteModal(take:string){
 deleteRequest=take;document.querySelector('.delete-modal')?.remove();
 root.insertAdjacentHTML('beforeend',`<div class="delete-modal" role="dialog" aria-modal="true" aria-labelledby="delete-title"><section><h2 id="delete-title">テイク${(current()?.takes.findIndex(t=>t.id===take)??-1)+1}を削除しますか？</h2><p>削除すると復元できません。</p><div class="toolbar"><button id="delete-cancel">キャンセル</button><button id="delete-confirm" class="danger">削除</button></div></section></div>`);
 const modal=root.querySelector<HTMLElement>('.delete-modal')!;
 const siblings=[...root.children].filter(el=>el!==modal) as HTMLElement[];
 siblings.forEach(el=>el.inert=true);
 const close=()=>{deleteRequest='';siblings.forEach(el=>el.inert=false);modal.remove();};
 const cancel=document.getElementById('delete-cancel') as HTMLButtonElement,confirm=document.getElementById('delete-confirm') as HTMLButtonElement;
 cancel.onclick=close;confirm.onclick=()=>{const id=deleteRequest;close();void act('delete_take',{segment:selected,take:id});};
 modal.onkeydown=e=>{if(e.key==='Delete'||e.key==='Enter'){e.preventDefault();e.stopPropagation();if(!e.repeat)confirm.click();return;}if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();}if(e.key==='Tab'){e.preventDefault();(document.activeElement===cancel?confirm:cancel).focus();}};
 confirm.focus();
}
function showPurgeCurrentSegmentModal(segmentId:string){
 const segment=state.project?.segments.find(row=>row.id===segmentId);
 if(!segment||state.busy||busy)return;
 document.querySelector('.delete-modal')?.remove();
 root.insertAdjacentHTML('beforeend',`<div class="delete-modal" role="dialog" aria-modal="true" aria-labelledby="purge-current-title"><section><h2 id="purge-current-title">この発話を完全消去しますか？</h2><p>${esc(segment.text||'空の発話')}</p><p>この発話、録音、文字起こし、比較結果、保存履歴から完全に消去します。元に戻せません。</p><div class="toolbar"><button id="purge-current-cancel">キャンセル</button><button id="purge-current-confirm" class="danger">完全消去</button></div></section></div>`);
 const modal=root.querySelector<HTMLElement>('.delete-modal')!,siblings=[...root.children].filter(el=>el!==modal) as HTMLElement[];
 siblings.forEach(el=>el.inert=true);
 const close=()=>{siblings.forEach(el=>el.inert=false);modal.remove();};
 const cancel=modal.querySelector<HTMLButtonElement>('#purge-current-cancel')!,confirm=modal.querySelector<HTMLButtonElement>('#purge-current-confirm')!;
 cancel.onclick=close;
 confirm.onclick=()=>{close();void (async()=>{
  try{
   await draftSave.catch(()=>{});
   const index=state.project?.segments.findIndex(row=>row.id===segmentId)??-1;
   await rpc('archive_purge_active',{project_id:(state.project as any)?.id,base_generation:(state.project as any)?.generation,segment:segmentId,confirmed:true});
   segment.takes.forEach(take=>discardTakeTrim(take.id));
   recordingEditors.delete(`${state.root}:${segmentId}`);drafts.delete(`${segmentId}:recording`);focusTake='';await refresh(true);
   const list=activeSegments();selected=list[Math.min(Math.max(index,0),Math.max(0,list.length-1))]?.id??list[0]?.id??'';render();notice('現在の発話と録音データを完全消去しました。');
  }catch(error){notice(String(error),true);}
 })();};
 modal.onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}if(event.key==='Enter'){event.preventDefault();event.stopPropagation();confirm.click();}if(event.key==='Tab'){event.preventDefault();(document.activeElement===cancel?confirm:cancel).focus();}};
 confirm.focus();
}
function showTakeMoveModal(take:string){
 const segment=current(),sources=((state.project as any)?.script_sources??[]).filter((source:any)=>!deletedSourceIds.has(source.id));
 if(!segment?.takes.some(item=>item.id===take)){notice('移動するテイクが見つかりません',true);return;}
 if(!sources.length){notice('移動先にできる原稿がありません',true);return;}
 document.querySelector('.take-move-modal')?.remove();
 root.insertAdjacentHTML('beforeend',`<div class="delete-modal take-move-modal" role="dialog" aria-modal="true" aria-labelledby="take-move-title"><section><h2 id="take-move-title">テイクを既存発話へ移動</h2><p id="take-move-help">移動先の原稿ファイルを選択してください。次に、その原稿内の既存の読み上げ対象を選びます。新しい発話は作成しません。</p><div class="take-move-sources">${sources.map((source:any)=>`<button data-move-source="${esc(source.id)}">${esc(source.name)}</button>`).join('')}</div><div class="take-move-selected-source" id="take-move-selected-source" hidden><span>選択中の原稿</span><strong></strong></div><div class="take-move-targets" hidden></div><div class="toolbar"><button id="take-move-back" hidden>原稿ファイルを選び直す</button><button id="take-move-cancel">キャンセル</button></div></section></div>`);
 const modal=root.querySelector<HTMLElement>('.take-move-modal')!,siblings=[...root.children].filter(el=>el!==modal) as HTMLElement[];
 siblings.forEach(el=>el.inert=true);
 const close=()=>{siblings.forEach(el=>el.inert=false);modal.remove();};
 const sourceList=modal.querySelector<HTMLElement>('.take-move-sources')!,selectedSource=modal.querySelector<HTMLElement>('#take-move-selected-source')!,selectedSourceName=selectedSource.querySelector('strong')!,targetList=modal.querySelector<HTMLElement>('.take-move-targets')!,help=modal.querySelector<HTMLElement>('#take-move-help')!,back=modal.querySelector<HTMLButtonElement>('#take-move-back')!;
 modal.querySelector<HTMLButtonElement>('#take-move-cancel')!.onclick=close;
 const renderTargets=(sourceId:string)=>{
  const source=sources.find((item:any)=>item.id===sourceId);
  selectedSourceName.textContent=source?.name??'選択した原稿';selectedSource.hidden=false;
  const targets=(state.project?.segments??[]).filter((row:any)=>row.source_id===sourceId&&!row.skip&&row.id!==segment?.id);
  targetList.innerHTML=targets.length?targets.map((row:any)=>`<button class="take-move-target" data-move-target="${esc(row.id)}"><span>${String((state.project?.segments??[]).indexOf(row)+1).padStart(4,'0')}</span><span>${esc(row.text||'空の発話')}</span></button>`).join(''):'<p class="muted">この原稿に移動できる既存の読み上げ対象がありません。</p>';
  sourceList.hidden=true;targetList.hidden=false;back.hidden=false;help.textContent='移動先の既存読み上げ対象を選択してください。テイクはこの発話へ追加されます。';
  targetList.querySelector<HTMLButtonElement>('[data-move-target]')?.focus();
  targetList.querySelectorAll<HTMLButtonElement>('[data-move-target]').forEach(button=>button.onclick=()=>void (async()=>{
   try{
    button.disabled=true;await flushSourceDraft();
    const targetId=button.dataset.moveTarget!;
    await rpc('take_move_to_source',{project_id:(state.project as any)?.id,base_generation:(state.project as any)?.generation,base_revision:(state.project as any)?.script_revision,segment:segment!.id,take,target_segment_id:targetId});
    close();sourceRoot=undefined;await refresh(true);selected=targetId;render();notice('既存の読み上げ対象へテイクを移動しました。移動先では自動採用していません。');
   }catch(error){button.disabled=false;notice(String(error),true);}
  })());
 };
 back.onclick=()=>{sourceList.hidden=false;selectedSource.hidden=true;targetList.hidden=true;back.hidden=true;help.textContent='移動先の原稿ファイルを選択してください。次に、その原稿内の既存の読み上げ対象を選びます。新しい発話は作成しません。';sourceList.querySelector<HTMLButtonElement>('[data-move-source]')?.focus();};
 root.querySelectorAll<HTMLButtonElement>('[data-move-source]').forEach(button=>button.onclick=()=>void (async()=>{
  button.disabled=true;renderTargets(button.dataset.moveSource!);button.disabled=false;
 })());
 modal.onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();close();}};
 modal.querySelector<HTMLButtonElement>('[data-move-source]')?.focus();
}
async function endContinuous(){pendingRerecord="";if(continuousRecording){await invoke("continuous_hotkeys",{enabled:false});continuousRecording=false;}}
function updateRecordingWave(){
 const svg=document.getElementById('recording-wave'),time=document.getElementById('recording-elapsed');
 if(time)time.textContent=`${(state.elapsed/1000).toFixed(1)} 秒`;
 if(!svg)return;
 const peaks=state.recording_peaks??[],count=Math.min(600,peaks.length);
 const lines=Array.from({length:count},(_,i)=>{const start=Math.floor(i*peaks.length/count),end=Math.floor((i+1)*peaks.length/count);let peak=0;for(let j=start;j<end;j++)peak=Math.max(peak,peaks[j]);const height=waveAmplitude(peak)*21,x=(i+.5)/count*600;return `M${x},${22-height}v${height*2}`;}).join(' ');
 svg.innerHTML=`<path d="M0 22H600" stroke="#c8d9d0"/><path d="${lines}" stroke="#29836b" stroke-width="1"/>`;
}
function bindContinuousControls(){
 if(tab!=='recording')return;
 if(!current()){root.querySelector('#stage-extras')?.insertAdjacentHTML('beforeend',`<div class="toolbar continuous-controls">${button("script_insert_empty","空の台本行を挿入")}</div>`);return;}
 const controls=document.querySelector('.utterance-heading');if(!controls)return;
 controls.insertAdjacentHTML('beforeend',`<div class="toolbar continuous-controls">${button("script_insert_empty","空の台本行を挿入")}${button("latest_play","最新を再生（F3）",!current()?.takes.some(t=>t.status==='ready')?'disabled':'')}${button("latest_adopt","最新を採用して次へ（F4）",!current()?.takes.some(t=>t.status==='ready')?'disabled':'')}<button id="continuous-start" class="primary" ${continuousRecording?'disabled':''}>連続録音開始<br><small>（F5）</small></button><button id="continuous-stop" ${continuousRecording?'':'disabled'}>連続録音終了<br><small>（F6）</small></button>${continuousRecording?'<span class="badge">F1 取消して再録音 / F2 保存 / F3 リプレイ / F4 採用して次へ</span>':''}</div>`);
 document.getElementById('continuous-start')!.onclick=async()=>{if(continuousRecording||busy||state.busy)return;if(current()?.skip){showTransientError('この台本は読み上げ対象外です。台本画面で読み上げ対象に設定してください。');return;}try{await invoke('continuous_hotkeys',{enabled:true});continuousRecording=true;render();await startRecording();}catch(e){notice(String(e),true);}};
 document.getElementById('continuous-stop')!.onclick=async()=>{try{await endContinuous();if(state.job==='recording')await act('stop');render();}catch(e){notice(String(e),true);}};
}
async function continuousKey(key:string,local=false){
 if(!continuousRecording&&(!local||tab!=="recording"))return;
 if(document.querySelector('[role=dialog]')){const adopt=document.querySelector<HTMLButtonElement>('[data-quality-adopt]');if(key==='F4'&&adopt)adopt.click();else void playCue('invalid');return;}
 if(key==='F1'){
  if(startingRecording){void playCue('invalid');return;}
  if(busy||state.job==='saving'||pendingRerecord){if(continuousRecording)pendingRerecord=selected;else void playCue('invalid');return;}
  if(state.job==='recording'){pendingRerecord=continuousRecording?selected:'';if(!await act('cancel_record'))pendingRerecord='';}
  else if(!state.busy)await startRecording();
  else void playCue('invalid');
  return;
 }
 if(busy||state.busy&&state.job!=='recording'||pendingRerecord){void playCue('invalid');return;}
 if(key==='F2'&&state.job==='recording'&&!state.stop_scheduled){await stopRecording();return;}
 if((key==='F3'||key==='F4')&&!state.busy){
  const take=current()?.takes.filter(t=>t.status==='ready').at(-1);
  if(take){if(key==='F3')await playSavedTake(take);else await adoptTake(take.id);return;}
 }
 void playCue('invalid');
}
async function initializeUi(){
 try{const result=await rpc<{recovering?:boolean}>('ui_attach');if(result?.recovering)tab='recording';await loadDevices();await refresh(true);}
 catch(e){notice(String(e),true);}finally{uiReady=true;if(desktop){await managementInstalled;await invoke('management_ui_ready',{}).catch(error=>notice(String(error),true));}}
}if(desktop){void listen<string>('scriptsync-hotkey',event=>{void continuousKey(event.payload);}).catch(e=>notice(String(e),true));}render();if(desktop){void initializeUi();setInterval(()=>{if(uiReady)void refresh();},700);setInterval(()=>{if(uiReady&&state.busy&&state.job==='recording')void refresh();},100);setInterval(()=>{if(uiReady)void rpc<{interrupted?:boolean}>('ui_heartbeat').then(async result=>{if(result?.interrupted){uiReady=false;await endContinuous();await initializeUi();}}).catch(()=>{});},1000);window.addEventListener('pagehide',()=>{void rpc('ui_detach').catch(()=>{});});}else if(browserMode){void initializeUi();setInterval(()=>{if(uiReady)void refresh();},300);window.addEventListener('pagehide',()=>{void rpc('ui_detach').catch(()=>{});});}else{notice('画面プレビューです。録音・保存はデスクトップアプリで使用できます。');}

function testGuide(){
 if(!state.project)return;
 const hint=readingTestHint(current()?.text??"");
 if(hint&&(tab==="recording"||tab==="reading"))document.querySelector('main .section-head')?.insertAdjacentHTML('afterend',`<details class="panel"><summary>この発話の読み上げテスト手順</summary><p>${esc(hint.check)}</p><p>意図する読み：${esc(hint.reading)}</p><p class="muted">これは録音の手引きです。実際の音声と異なる場合は録り直し、試聴してから正解読みを確定してください。比較・採点中はこの手引きを表示しません。</p></details>`);
}
// 開発時だけ、検証用プロジェクトを読み取り専用で表示する。
if(import.meta.env.DEV&&!desktop){const preview=new URLSearchParams(location.search).get("preview");if(preview?.startsWith("output/tests/")&&!preview.includes("..")){void fetch(`/${preview}/project.json`).then(r=>r.json()).then(project=>{state={project,root:preview,busy:false,job:"",message:"" ,peak:0,elapsed:0};selected=project.segments[0]?.id??"";render();});}}

async function playSavedTake(take:Take){
 if(stopTakePlayback(take.id))return;
 const start=take.trim_start??0,end=take.trim_end||take.duration;
 if(start===0&&end===take.duration){await play(take.file,take.hash,take.id);return;}
 try{const clip=await rpc<{file:string;hash:string}>('preview_take_trim',{segment:selected,take:take.id,start,end});await play(clip.file,clip.hash,take.id,start,end-start);}catch(e){notice(String(e),true);}
}
function bindTrimNavigation(){
 root.querySelectorAll<HTMLButtonElement>('[data-segment],[data-tab],[data-action=previous_segment],[data-action=next_segment]').forEach(button=>{
  const handler=button.onclick;if(!handler)return;
  button.onclick=async event=>{await guardTakeTrimMove(async()=>{await handler.call(button,event);});};
 });
}

function showQualityConfirmation(take:string,warning:string){
 if(!current()?.takes.some(t=>t.id===take)){qualityRequest=null;return;}
 if(document.querySelector('[data-quality-adopt]'))return;
 qualityRequest={take,warning};
 const modal=document.createElement('div');modal.className='take-trim-modal';modal.setAttribute('role','dialog');modal.setAttribute('aria-modal','true');
 modal.innerHTML=`<section><h2>録音品質を確認してください</h2><p style="white-space:pre-wrap">${esc(qualityMessage(warning))}</p><div class="toolbar quality-actions"><button data-quality-cancel>戻って試聴する</button><button data-quality-adopt class="primary">採用(F4)</button></div></section>`;
 const siblings=[...root.children] as HTMLElement[];siblings.forEach(x=>x.inert=true);root.append(modal);
 const close=()=>{qualityRequest=null;siblings.forEach(x=>x.inert=false);modal.remove();};
 const cancel=modal.querySelector<HTMLButtonElement>('[data-quality-cancel]')!,adopt=modal.querySelector<HTMLButtonElement>('[data-quality-adopt]')!;
 cancel.onclick=close;adopt.onclick=()=>{close();void adoptTake(take,true);};
 modal.onkeydown=e=>{if(e.key==='Enter'||e.key==='F4'){e.preventDefault();e.stopPropagation();if(!e.repeat)adopt.click();}if(e.key==='Escape'){e.preventDefault();close();}if(e.key==='Tab'){e.preventDefault();(document.activeElement===cancel?adopt:cancel).focus();}};adopt.focus();
}

// 編集欄にフォーカスがある場合も発話移動として扱う。
document.addEventListener('keydown',e=>{
 if(e.repeat||e.isComposing||e.ctrlKey||e.altKey||e.metaKey||!['PageUp','PageDown'].includes(e.key)||!['recording','reading','evaluation'].includes(tab)||document.querySelector('[role=dialog]'))return;
 e.preventDefault();if(busy||state.busy)return;
 void guardTakeTrimMove(async()=>{try{await draftSave;await saveScriptDraft();navigateSegment(e.key==='PageUp'?-1:1);}catch(e){notice(String(e),true);}});
},{signal:keyOwner.recordingKeys.signal});

async function applyRecordingFeedback(){
 if(!hasSourceMode()){if(state.project?.segments.some(s=>s.recording_draft!=null))throw new Error('台本の修正案を保持しています。プロジェクトを開き直して旧形式の移行後に差分を確認してください。');return;}
 await flushSourceDraft();await refresh(true);
 const pending=state.project!.segments.filter(s=>s.recording_draft!=null&&recordingFeedbackPending.get(s.id)!==s.recording_draft);if(!pending.length)return;
 ensureScriptDraft();const changed=structuredClone(sourceRows());const feedback:{id:string;text:string}[]=[];
 for(const draft of changed){
  const result=feedbackSource(draft,pending);if(!result.feedback.length)continue;
  draft.text=result.text;draft.decisions.clear();
  const parsed=await rpc<{lines:any[]}>('markdown_preview',{text:draft.text});updateParsedLines(draft,parsed.lines);
  for(const mapping of result.mappings){const line=draft.lines.find(l=>l.line===mapping.line);if(line){line.previous_id=mapping.id;line.keep=true;if(mapping.reading_order!==undefined)line.reading_order=mapping.reading_order;}}
  feedback.push(...result.feedback);
 }
 if(feedback.length!==pending.length)throw new Error('修正元の原稿ファイルが見つかりません');
 sourceDrafts=new Map(changed.map(d=>[d.source.id,d]));sourceOrder=changed.map(d=>d.source.id);
 for(const item of feedback)recordingFeedbackPending.set(item.id,item.text);
 sourceDirty=true;drafts.clear();renderedKey='';
}

async function mergeExchangeAudio(){if(!pendingExchange||sourceDirty)return;try{const rows=state.project!.segments.filter(s=>s.source_id===exchangeSourceId);const mappings=await mapExchange(pendingExchange,rows);if(!mappings)return;const result=await rpc<{added:number;duplicates:number}>("exchange_merge",{token:pendingExchange.token,script_revision:(state.project as any).script_revision,mappings});pendingExchange=null;await refresh(true);notice(`音声${result.added}件を追加、重複${result.duplicates}件を除外しました`);}catch(e){notice(String(e),true);}}

async function improveRecordingText(){
 const segment=current();
 if(improvingText||aiReview||busy||state.busy||!segment)return;if(!recordingEditors.has(recordingEditorKey())){recordingEditors.add(recordingEditorKey());render();}if(!value('text').trim()){showTransientError('改善する台本を入力してください。');return;}
 try{await saveScriptDraft();}catch(error){showTransientError(String(error));return;}
 const projectRoot=state.root,segmentId=segment.id,original=value('text'),editVersion=recordingEditVersion,viewVersion=recordingViewVersion,raw=original;
 improvingText=true;render();
 try{
  const improved=await rpc<{text:string;prepared_input?:string}>('text_improve',{text:raw,confirmed_text:segment.text});
  if(recordingViewVersion!==viewVersion||recordingEditVersion!==editVersion||state.root!==projectRoot||selected!==segmentId||tab!=='recording'||value('text')!==original){notice('台本または選択が変更されたため、改善結果は反映しませんでした。',true);return;}
  if(!improved.text?.trim())throw new Error('Codex CLIの改善結果が空です');
  aiReview={key:recordingEditorKey(),before:original,after:improved.text,prepared:improved.prepared_input??original,editVersion,viewVersion,candidates:improvementDiff(improved.prepared_input??original,improved.text).candidates,checked:[]};
  render();notice('AI改善結果を比較し、承認してください。');
 }catch(error){showTransientError('Codex CLIによる文章改善に失敗しました。\n'+String(error));}finally{improvingText=false;root.querySelectorAll<HTMLButtonElement>('[data-action=improve_text]').forEach(button=>{button.disabled=busy||state.busy||!!aiReview;});root.querySelectorAll('.improve-status').forEach(el=>el.remove());}
}

function arrangeTakeControls(){
 root.querySelectorAll<HTMLElement>('.take').forEach(card=>{
  const actions=card.querySelector<HTMLElement>('.take-actions');
  const remove=actions?.querySelector<HTMLButtonElement>('[data-action=delete_take]');
  if(actions&&remove&&!actions.querySelector('[data-action=move_take]')){
   remove.insertAdjacentHTML('afterend',button('move_take','移動',`data-id="${remove.dataset.id}"`));
   const move=actions.querySelector<HTMLButtonElement>('[data-action=move_take]')!;
   move.onclick=()=>void guardTakeTrimMove(()=>showTakeMoveModal(move.dataset.id!));
  }
 });
}

let recordingSidebarWidth=0,recordingSplit=.5;
function bindRecordingResize(){
 const layout=root.querySelector<HTMLElement>('.navigation-layout'),workspace=root.querySelector<HTMLElement>('.recording-workspace');if(!layout||!workspace)return;
 const bind=(bar:HTMLElement,change:(x:number)=>void)=>{bar.tabIndex=0;bar.setAttribute('role','separator');bar.setAttribute('aria-orientation','vertical');let prior=0;bar.onpointerdown=e=>{prior=e.clientX;bar.setPointerCapture(e.pointerId);e.preventDefault();};bar.onpointermove=e=>{if(bar.hasPointerCapture(e.pointerId)){change(e.clientX-prior);prior=e.clientX;}};bar.onpointerup=e=>{if(bar.hasPointerCapture(e.pointerId))bar.releasePointerCapture(e.pointerId);};bar.onkeydown=e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();change(e.key==='ArrowLeft'?-16:16);}};};
 const aside=layout.querySelector<HTMLElement>('aside');if(aside){const bar=document.createElement('div');bar.className='recording-resizer';bar.setAttribute('aria-label','台本フィルタの幅');aside.after(bar);const apply=()=>{layout.style.gridTemplateColumns=recordingSidebarWidth+'px 8px minmax(0,1fr)';};if(!recordingSidebarWidth)recordingSidebarWidth=aside.getBoundingClientRect().width||240;apply();bind(bar,delta=>{recordingSidebarWidth=Math.max(150,Math.min(layout.clientWidth-360,recordingSidebarWidth+delta));apply();});}
 const bar=document.createElement('div');bar.className='recording-resizer';bar.setAttribute('aria-label','台本とテイクの幅');workspace.firstElementChild?.after(bar);const apply=()=>{workspace.style.gridTemplateColumns='minmax(0,'+recordingSplit+'fr) 8px minmax(0,'+(1-recordingSplit)+'fr)';};apply();bind(bar,delta=>{recordingSplit=Math.max(.2,Math.min(.8,recordingSplit+delta/Math.max(1,workspace.clientWidth)));apply();});
}

function syncAsrApplyButtons(){const segment=current(),text=(document.getElementById('text') as HTMLTextAreaElement|null)?.value??segment?.recording_draft??segment?.text;root.querySelectorAll<HTMLButtonElement>('[data-action=apply_recording_asr]').forEach(button=>{const raw=segment?.transcriptions?.find(result=>result.id===button.dataset.asr)?.raw;button.hidden=!raw||raw===text;});}

// 未確定と未保存を分ける。復元できる下書きは終了を妨げない。
function hasUnsavedProject(){
 if(hasUnsavedSettings())return true;
 if(!state.project)return false;
 if(projectNameEditing&&projectNameValue.trim()!==state.project.title)return true;
 if(hasSourceMode()&&(sourcePreviewPending||sourceSaveScheduled||!!sourceSaveError||sourceDraftFingerprint()!==persistedSourceDraft))return true;
 const s=current(),field=document.getElementById('text') as HTMLTextAreaElement|null;
 if(s&&field&&field.value!==(s.recording_draft??s.text))return true;
 if(s&&[...document.querySelectorAll<HTMLTextAreaElement>('[data-take-memo]')].some(input=>input.value!==(s.take_notes?.[input.dataset.takeMemo!]?.memo??'')))return true;
 return hasUnsavedExportDraft();
}
async function savePendingProject(){
 await saveOpenSettings();
 if(!state.project)return;
 draftSave=Promise.resolve();await saveScriptDraft();
 if(hasSourceMode()){
  if(sourcePreviewPending){clearTimeout(sourcePreviewTimer);await previewSelectedSource(sourcePreviewVersion);}
  if(sourceDraftFingerprint()!==persistedSourceDraft||sourceSaveError){sourceSaveError='';queueSourceDraftSave();}
  await flushSourceDraft();
 }
 for(const field of document.querySelectorAll<HTMLTextAreaElement>('[data-take-memo]'))await saveTakeMemo(field);
 if(projectNameEditing&&projectNameValue.trim()!==state.project.title)await renameProject();
 await saveExportDraft({project:state.project,selected,select:id=>{selected=id;},rpc,play,notice});
 await rpc('save_project');
 if(hasUnsavedProject())throw new Error('未保存の変更が残っています。各欄の保存状態を確認してください。');
}
let exitInProgress=false,exitApplication=false;
const guardedExit=createCloseGuard({
 settle:async()=>{await Promise.all([...pendingProjectWrites]);await draftSave;if(hasSourceMode()){if(sourcePreviewPending){clearTimeout(sourcePreviewTimer);await previewSelectedSource(sourcePreviewVersion);}await flushSourceDraft();}},
 dirty:hasUnsavedProject,save:savePendingProject,
 close:async()=>{if(!await guardTakeTrimMove(()=>{}))return;await endContinuous();player()?.pause();
  if(exitApplication){await invoke('close_application');return;}
  if(await act('close_project')){resetExportDraft();drafts.clear();renderedKey='';sourceBaselines.clear();recordingFeedbackPending.clear();pendingExchange=null;}
 },error:message=>showTransientError(message)
});
async function requestExit(application:boolean){
 if(exitInProgress)return;
 if(busy||state.busy){showTransientError('録音や処理が終了してから閉じてください。');return;}
 exitInProgress=true;exitApplication=application;try{await guardedExit();}finally{exitInProgress=false;}
}
async function requestProjectClose(){await requestExit(false);}
if(desktop)void listen('app-close-requested',()=>void requestExit(true)).catch(error=>notice(String(error),true));
if(desktop)managementInstalled=installManagement({listen,invoke,
 blocked:()=>!uiReady||exitInProgress||busy||state.busy||continuousRecording||startingRecording||improvingText||approvingAi||!!aiReview||pendingProjectWrites.size>0||hasUnsavedProject()||!!state.project?.segments.some(segment=>segment.takes.some(take=>isTakeTrimDirty(take.id))),
 freeze:closing=>{managedClosing=closing;root.inert=closing;}
});
document.addEventListener('keydown',event=>{if(managedClosing){event.preventDefault();event.stopImmediatePropagation();}},true);

async function approveAiReview(){
 const review=aiReview;if(!review||approvingAi)return;
 const valid=()=>aiReview===review&&review.key===recordingEditorKey()&&tab==='recording'&&review.editVersion===recordingEditVersion&&review.viewVersion===recordingViewVersion&&value('text')===review.before;
 if(!valid()){aiReview=null;render();showTransientError('台本が変更されたため、AI改善をやり直してください。');return;}
 approvingAi=true;let dictionarySaved=false;
 try{
  const chosen=review.checked.map(index=>review.candidates[index]).filter(Boolean);
  if(chosen.length){
   const snapshot=await rpc<{settings:import('./settingsView').MachineSettings}>('machine_settings');
   const entries=[...(snapshot.settings.word_replacements??[])];
   for(const pair of chosen){const existing=entries.find(entry=>entry.from===pair.from);if(existing&&existing.to!==pair.to)throw new Error(`辞書に「${pair.from}」の別の置換先があります。設定画面で変更してください。`);if(!existing)entries.push(pair);}
   if(!valid())throw new Error('台本が変更されたため、承認を取り消しました。');
   await rpc('settings_save',{settings:{...snapshot.settings,word_replacements:entries}});dictionarySaved=true;
  }
  if(!valid())throw new Error('台本が変更されたため、承認を取り消しました。');
  const input=document.getElementById('text') as HTMLTextAreaElement;input.value=review.after;
  try{await saveScriptDraft();}catch(error){input.value=review.before;throw error;}
  aiReview=null;recordingEditVersion++;drafts.delete(selected+':recording');render();notice('承認したAI改善結果を修正案へ反映しました。');
 }catch(error){showTransientError(String(error)+(dictionarySaved?'\n選択した単語の辞書登録は保存済みです。':''));}finally{approvingAi=false;}
}
