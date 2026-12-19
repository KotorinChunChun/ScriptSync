import type { Segment, Snapshot, Take } from "./models";

import { escapeHtml as esc } from "./html";

import { aiReviewHtml, type AiReview } from "./aiReview";

export const button = (action: string, label: string, attrs = "") => `<button data-action="${action}" ${attrs}>${label}</button>`;

export const statusName = (s: string) => ({ ready: "録音済み", recording: "録音中", failed: "失敗", interrupted: "中断", cancelled: "取消", pending: "待機", running: "生成中", succeeded: "生成済み" }[s] ?? esc(s));

export function qualityMessage(warning: string) {
    return (warning ?? "").replace("欠落した発話は復元できません。試聴して再録音を検討してください", "").trim();
}

export function recordingAsr(segment: Segment, take: Take, provider?: string) {
    const result = (segment.transcriptions ?? []).filter(item => item.take_id === take.id || (item.file === take.file && item.audio_hash === take.hash)).at(-1);
    const serverSelected = provider === 'transcription_server';
    if (result?.raw && result.status !== 'stale' && !result.error) {
        const apply = button("apply_recording_asr", "修正案へ反映", `data-asr="${result.id}" ${result.raw === (segment.recording_draft ?? segment.text) ? "hidden" : ""}`);
        const retry = serverSelected ? button('recording_asr', '再度文字起こしをする', `data-take="${take.id}"`) : '';
        return `<span class="take-transcription">${esc(result.raw)}</span>${apply}${retry}`;
    }
    const error = result?.provider === 'transcription_server' && result.error ? `<span class="warning" role="status">${esc(result.error)}</span>` : '';
    const pending = result?.status === 'queued' || result?.status === 'running';
    return error + button('recording_asr', '文字起こしをする', `data-take="${take.id}" ${pending ? 'disabled' : ''}`);
}

export function asrPanel(s: Segment, file: string, hash: string, target: string) {
    const result = s.transcriptions?.filter(t => t.audio_hash === hash).at(-1);
    return `<div class="asr">${button("asr", "ローカル認識", `data-file="${esc(file)}" data-hash="${hash}"`)}${result ? `<details open><summary>認識結果（要確認）</summary><p>${esc(result.error ?? result.raw)}</p><p>${esc(result.kana)}</p><p class="warning">${esc(result.warning)}</p>${result.kana ? button("adopt_asr", "読みの下書きへ", `data-asr="${result.id}" data-target="${target}"`) : ""}<p class="muted">時刻は認識上の推定区間です。発音の正しさを保証しません。</p>${result.words?.map(w => button("interval", `${esc(w.text)} ${w.start.toFixed(2)}–${w.end.toFixed(2)}秒`, `data-file="${esc(file)}" data-hash="${hash}" data-start="${w.start}" data-end="${w.end}"`)).join("") ?? ""}</details>` : ""}</div>`;
}

function diff(a: string, b: string) {
    const normalize = (s: string) => [...s].filter(c => !/[\s。、！？,.!?「」]/u.test(c)).map(c => c >= 'ァ' && c <= 'ヶ' ? String.fromCodePoint(c.codePointAt(0)! - 0x60) : c).join("");
    return normalize(a) === normalize(b) ? "確認したかな列は一致しています。アクセントは試聴で評価してください。" : `読みが異なります。正解：${esc(a)} ／ 実音声：${esc(b)}`;
}

function renderTakeCard(segment: Segment, t: Take, i: number, lastReadyId: string | undefined) {
    const last = t.id === lastReadyId;
    const duration = t.status === "ready" ? `${t.duration.toFixed(2)} 秒` : statusName(t.status);
    const score = segment.take_notes?.[t.id]?.score;
    const options = Array.from({ length: 11 }, (_, n) => n * 10).map(value => `<option value="${value}" ${score === value ? "selected" : ""}>${value}点</option>`).join("");
    const ready = t.status === "ready" ? `<div class="take-wave-wrap"><svg class="take-wave" id="take-wave-${t.id}" viewBox="0 0 100 24" preserveAspectRatio="none" role="img" aria-label="Take ${i + 1}の音声レベル波形"></svg><i id="take-playhead-${t.id}"></i></div><div class="take-actions">${button("play", "視聴", `data-file="${esc(t.file)}" data-hash="${t.hash}" data-take="${t.id}" aria-pressed="false"`)}${button("select", "採用", `class="primary" data-shortcut-active="${last}" data-id="${t.id}"`)}${button("delete_take", "削除", `data-id="${t.id}"`)}</div><div class="take-transcription-row"><span class="take-transcription-label">文字起こし</span><span data-take-duration="${t.id}">${duration}</span></div><div class="take-annotation">${button("download_take", "DL", `data-id="${t.id}" class="button-small take-download"`)}<textarea class="take-memo" id="memo-${t.id}" data-take-memo="${t.id}" rows="1" aria-label="テイクメモ" placeholder="メモ">${esc(segment.take_notes?.[t.id]?.memo ?? "")}</textarea><label class="take-score"><select data-take-score="${t.id}" aria-label="テイク評価"><option value="" ${score == null ? "selected" : ""}>未評価</option>${options}</select></label></div>` : "";
    return `<article class="take ${segment.selected === t.id ? "chosen" : ""}"><div class="take-summary"><strong>Take ${i + 1} ${segment.selected === t.id ? "／採用中" : ""}</strong><span class="take-duration">${duration}</span><p class="take-diagnostic">${esc(qualityMessage(t.warning))}</p></div>${ready}</article>`;
}

type Position = {
    ordinal: number;
    first: boolean;
    last: boolean;
};

function heading(position: Position) {
    return `<div class="section-head"><div class="utterance-heading"><h2>発話 ${position.ordinal}</h2>${button("previous_segment", "← 前へ<br><small>（PageUp）</small>", position.first ? "disabled" : "")}${button("next_segment", "次へ →<br><small>（PageDown）</small>", position.last ? "disabled" : "")}</div>`;
}

export function reviewView(s: Segment, tab: string, position: Position) {
    const base = heading(position) + `<span class="badge">${s.confirmed ? "正解読み確定" : "読み未確定"}</span></div>`;
    if (tab === "reading")
        return base + `<p class="script">${esc(s.text)}</p><p class="muted">採用音声を聴いて、実際に発音した読みをひらがなで入力します。認識誤りや言い間違いは修正し、確認してから確定してください。</p>${s.selected ? button("selected_audio", "採用音声を試聴") : ""}<label>正解の読み<textarea id="kana" rows="3">${esc(s.kana)}</textarea></label>${button("reference", "この読みを正解として確定", 'class="primary"')}<h3>原文の範囲を指定して補正</h3><p class="muted">原文欄で補正したい語を選択すると位置が入ります。同じ語も出現位置ごとに扱います。</p><textarea id="range-text" readonly rows="2">${esc(s.text)}</textarea><div class="fields"><label>開始（0始まり）<input id="start" type="number" min="0" value="0"></label><label>終了（含まない）<input id="end" type="number" min="1" value="${[...s.text].length}"></label><label>正しい読み<input id="replacement" placeholder="いちば"></label></div>${button("correction", "補正候補を追加")}<div>${s.corrections.map(c => `<article class="take"><div>${esc(c.original)} → <strong>${esc(c.replacement)}</strong><p class="muted">位置 ${c.start}–${c.end} ／ ${c.decision === "accepted" ? "採用" : c.decision === "rejected" ? "却下" : "保留"}</p></div><div>${button("accept", "採用", `data-id="${c.id}"`)}${button("reject", "却下", `data-id="${c.id}"`)}${button("hold", "保留", `data-id="${c.id}"`)}</div></article>`).join("")}</div><p>合成後は「比較・採点」で各音声を試聴し、実際の読みとの違いを確認できます。</p>`;
    return base + `<p class="script">${esc(s.text)}</p><p>原文・全文かな・採用した局所補正を、共通の声条件で生成します。</p><p class="muted">Codexへ台本を送信します。VoiSona Talkを起動してAPIを有効にしてください。声は既定を使用します。</p>${button("compare", "3種類の比較音声を生成", 'class="primary"')}${button("stop", "生成をキャンセル")}${s.comparisons.slice().reverse().map(r => `<section class="panel"><h3>比較 ${esc(r.id.slice(0, 8))}</h3>${button("reveal", "候補名を開示", `data-run="${r.id}"`)}<div class="comparison">${r.order.map((vid, i) => {
        const v = r.variants.find(x => x.id === vid)!;
        return `<article><h4>${r.revealed ? esc({ A: "原文", B: "全文かな", C: "局所補正", P0: "読点変更前", P1: "読点変更後" }[v.label] ?? v.label) : `音声 ${i + 1}`}</h4><p>${statusName(v.status)}</p><p class="warning">${esc(v.error)}</p>${v.status === "succeeded" ? `${button("play", "試聴", `data-file="${esc(v.file)}" data-hash="${v.hash}"`)}<details><summary>実際の読みを確認</summary><label>聴こえた読み<textarea id="transcript-${v.id}">${esc(v.transcript)}</textarea></label>${button("transcript", "読みを保存", `data-run="${r.id}" data-id="${v.id}"`)}<p>${v.transcript ? diff(s.kana, v.transcript) : "音声を聴いて読みを確認してください"}</p></details><div class="ratings">${[["accuracy", "読みの正確さ"], ["naturalness", "自然さ"], ["accent", "アクセント"], ["rhythm", "抑揚・間"], ["emotion", "感情"]].map(([k, l]) => `<label>${l}<select id="${k}-${v.id}"><option value="">未採点</option>${[1, 2, 3, 4, 5].map(n => `<option ${v.rating?.[k] === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>`).join("")}</div><label>所見<textarea id="comment-${v.id}">${esc(v.rating?.comment ?? "")}</textarea></label>${button("rate", "採点を保存", `data-run="${r.id}" data-id="${v.id}"`)}` : ""}</article>`;
    }).join("")}</div></section>`).join("")}`;
}

type RecordingView = {
    state: Pick<Snapshot, "busy" | "job" | "recording_error" | "stop_scheduled">;
    continuousRecording: boolean;
    stopExtension: number;
    scriptFontSize: number;
    improvingText: boolean;
    aiReview: AiReview | null;
    editing: boolean;
    durationHtml: string;
};

export function recordingView(s: Segment, position: Position, view: RecordingView) {
    const { state, continuousRecording, stopExtension, scriptFontSize, improvingText, aiReview, editing, durationHtml } = view;
    const lastReadyId = s.takes.filter(take => take.status === "ready").at(-1)?.id;
    const base = heading(position) + `<div class="recording-heading-actions">${durationHtml}${button("unselect_take", "採用取り消し", s.selected ? '' : 'disabled')}${button("purge_current_segment", "この発話を完全消去", 'class="danger"')}</div></div>`;
    const recording = state.busy && state.job === "recording";
    return base + `<div class="recording-workspace"><section class="recording-script"><section class="panel record-controls"><h3>録音</h3>${state.recording_error ? `<p class="recording-error" role="alert">${esc(state.recording_error)}</p>` : ""}<div class="toolbar">${recording ? button("cancel_record", "取り消し(F1)", continuousRecording ? "disabled" : "") : button("record", "● 録音開始(F1)", `class="primary" ${continuousRecording ? "disabled" : ""}`)}${button("stop", state.stop_scheduled ? "延長収録中…" : "■ 停止して保存(F2)", recording && !continuousRecording && !state.stop_scheduled ? "" : "disabled")}<label class="stop-extension">延長：<input id="stop-extension" type="number" min="0" max="60" step="0.1" value="${stopExtension}" aria-label="停止後の延長秒数"> 秒</label><label class="input-level-label">入力レベル <meter id="input-level" min="0" max="100" value="0"></meter><span id="input-level-value">0%</span></label></div><div class="live-recording"><svg id="recording-wave" viewBox="0 0 600 44" preserveAspectRatio="none" role="img" aria-label="録音中の入力波形"></svg><output id="recording-elapsed" aria-label="録音経過時間">0.0 秒</output></div></section><section class="panel recording-original"><div class="section-head"><h3>台本</h3><div class="toolbar">${button("font_minus", "−", `aria-label="台本文字を小さく" ${scriptFontSize <= 16 ? "disabled" : ""}`)}${button("font_plus", "＋", `aria-label="台本文字を大きく" ${scriptFontSize >= 40 ? "disabled" : ""}`)}${button("improve_text", "AIで文章改善", improvingText || aiReview ? "disabled" : "")}${button("edit_script", "編集", editing ? "disabled" : "")}</div></div>${editing ? `<label class="script-pane" ${aiReview ? 'hidden' : ''}>修正案（未確定）<textarea id="text" class="script-input" rows="3" aria-label="台本の修正案" data-recording-segment="${esc(s.id)}">${esc(s.recording_draft ?? s.text)}</textarea></label>` : ""}${aiReview ? aiReviewHtml(aiReview) : ""}<label class="script-pane">確定台本（読み取り専用）<textarea class="script-input" rows="3" readonly aria-label="確定台本">${esc(s.text)}</textarea></label></section></section><section class="panel take-column"><div class="section-head"><h3>テイク ${s.takes.length} 件</h3></div><div class="takes">${s.takes.map((take, index) => renderTakeCard(s, take, index, lastReadyId)).join("") || `<p class="muted">まだ録音がありません。</p>`}</div></section></div>`;
}
