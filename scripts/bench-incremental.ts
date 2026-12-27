/**
 * What a second push costs, with and without incremental review.
 *
 * Synthetic: the pull request and the model are in memory (tests/helpers), so
 * this counts the input PRism would send, not what a provider would bill, and
 * says nothing about review quality. Run with `npm run bench:incremental`.
 */
import assert from "node:assert/strict";
import { fakeModel, fakePull, file, push, reviewOnce, type FakeFile } from "../tests/helpers/fake-review.js";

interface Shape {
  label: string;
  files: number;
  lines: number;
  added: number;
  changed: number;
}

const SHAPES: Shape[] = [
  { label: "20 files, 2 changed", files: 20, lines: 300, added: 40, changed: 2 },
  { label: "20 files, all changed", files: 20, lines: 300, added: 40, changed: 20 },
  { label: "3 files, 1 changed", files: 3, lines: 100, added: 30, changed: 1 },
  { label: "3 new files, 1 changed", files: 3, lines: 100, added: 100, changed: 1 },
];

const pathOf = (i: number): string => `src/module${i % 4}/file${i}.ts`;

async function secondPush(shape: Shape, incremental: boolean) {
  const at = (i: number, version: number): FakeFile => file(pathOf(i), version, shape.lines, shape.added);
  const state = fakePull(Array.from({ length: shape.files }, (_, i) => at(i, 1)));
  const model = fakeModel();
  // Findings in two files that change (where two do) and in the last one.
  model.flag.add(pathOf(0)).add(pathOf(1)).add(pathOf(shape.files - 1));
  const review = () => reviewOnce(state, model, { inputs: { incremental } });
  await review();

  push(state, ...Array.from({ length: shape.changed }, (_, i) => at(i, 2)));
  const before = { tokens: model.inputTokens(), calls: model.calls.length };
  const result = await review();
  const open = [...result.survivors, ...result.carried.findings].map((f) => f.file).sort();
  return { tokens: model.inputTokens() - before.tokens, calls: model.calls.length - before.calls, open };
}

console.log("Input of the second push (synthetic PR, fake model, cl100k token estimate)\n");
console.log("pull request                      off tokens  calls     on tokens  calls   ratio");
for (const shape of SHAPES) {
  const full = await secondPush(shape, false);
  const incremental = await secondPush(shape, true);
  assert.deepEqual(incremental.open, full.open, "both ways must leave the same findings open");
  console.log(
    shape.label.padEnd(28) +
      String(full.tokens).padStart(12) +
      String(full.calls).padStart(7) +
      String(incremental.tokens).padStart(14) +
      String(incremental.calls).padStart(7) +
      `${(full.tokens / incremental.tokens).toFixed(1)}x`.padStart(8),
  );
}
