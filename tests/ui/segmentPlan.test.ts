import { describe, expect, it } from "vitest";
import { originalPosition, valid, same } from "../../src/takeRange";
import { starts, blockAt, loaded, cleanFilenameText } from "../../src/exportPlan";
import { recordingAsr } from "../../src/segmentView";
import type { Segment, Take } from "../../src/models";

describe("テイクの編集位置", () => {
 const range = { start: 2, end: 10, cutStart: 4, cutEnd: 7 };
 it("途中削除の境界で元音声の再開位置に進み、末尾を越えない", () => {
  expect([0, 1, 2, 5, 6].map(t => originalPosition(range, t))).toEqual([2, 3, 7, 10, 10]);
  expect(originalPosition({ start: 2, end: 10 }, 2)).toBe(4);
 });
 it("片側だけの指定や端点の削除を許さず、変更判定の精度を保つ", () => {
  expect(valid(range, 10)).toBe(true);
  expect(valid({...range, cutStart: undefined}, 10)).toBe(false);
  expect(valid({...range, cutEnd: 10}, 10)).toBe(false);
  expect(same(range, {...range, start: 2.000001})).toBe(true);
 });
});

describe("出力計画", () => {
 const project = {segments: ["a","b","c","d"].map((id, i) => ({id, text:id, hierarchy:[1,i < 2 ? 1 : 2]}))};
 it("章と手動境界を区別し、末尾を含むブロックを返す", () => {
  expect(starts(loaded({unit:"chapter"}),project)).toEqual([0,2]);
  const plan = loaded({unit:"custom", boundaries:["d","missing","b"]});
  expect(starts(plan,project)).toEqual([0,1,3]);
  expect(blockAt(plan,project,2)).toEqual({start:3,end:4});
  expect(cleanFilenameText("a:b? .")).toBe("ab");
 });
 it("旧形式の部分設定を補完し、元の設定を変更しない", () => {
  const prior = {global_gaps:{normal:1}};
  const next = loaded(prior);
  expect(next.global_gaps.head).toBe(.1);
  next.global_gaps.normal=2;
  expect(prior.global_gaps.normal).toBe(1);
 });
});

it("認識結果は最新を表示し、サーバー選択時だけ再実行を表示する", () => {
 const take = {id:"t", file:"one.wav", hash:"a"} as Take;
 const segment = {text:"原稿", transcriptions:[
  {take_id:"t", raw:"古い結果"}, {file:"one.wav",audio_hash:"a",raw:"<最新>",id:"second"}
 ]} as Segment;
 const html=recordingAsr(segment,take,"local");
 expect(html).toContain("&lt;最新&gt;");
 expect(html).not.toContain("古い結果");
 expect(html).not.toContain("再度文字起こし");
 expect(recordingAsr(segment,take,"transcription_server")).toContain("再度文字起こし");
});
