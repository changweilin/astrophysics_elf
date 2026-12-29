import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateTokens,
  shouldSummarize,
  splitHistoryForTieredMemory,
} from './context.mjs';

test('estimateTokens distinguishes CJK from Latin script', () => {
  const en = estimateTokens('General relativity predicts gravitational waves.');
  const zh = estimateTokens('廣義相對論預測了重力波的存在與傳播。');
  assert.ok(en > 0 && en < 25, `expected moderate Latin estimate, got ${en}`);
  assert.ok(zh >= 10, `expected higher CJK density estimate, got ${zh}`);
});

test('shouldSummarize triggers on heuristic or real lastPromptTokens anchor', () => {
  const model = { contextTokens: 2048 };
  const shortHistory = [
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello there.' },
  ];
  assert.equal(shouldSummarize(model, 'System', shortHistory, 'Next?', 0), false);
  // Real prompt_eval_count anchor near limit must trigger even if heuristic is low.
  assert.equal(shouldSummarize(model, 'System', shortHistory, 'Next?', 1900), true);
});

test('splitHistoryForTieredMemory keeps recent verbatim tail and aligns on user turn', () => {
  const history = [
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'u3' },
    { role: 'assistant', content: 'a3' },
  ];
  const { toSummarize, toKeep } = splitHistoryForTieredMemory(history, 4);
  assert.equal(toSummarize.length, 2);
  assert.equal(toKeep.length, 4);
  assert.equal(toKeep[0].role, 'user');
  assert.equal(toKeep[0].content, 'u2');

  // Odd keep count landing on an assistant message shifts back by 1 to start on user.
  const odd = splitHistoryForTieredMemory(history, 3);
  assert.equal(odd.toKeep[0].role, 'user');
  assert.equal(odd.toSummarize.length + odd.toKeep.length, history.length);
  assert.ok(odd.toSummarize.length > 0);
});

test('splitHistoryForTieredMemory falls back to full compression when history <= keep or keep=0', () => {
  const history = [
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: 'a1' },
  ];
  const short = splitHistoryForTieredMemory(history, 4);
  assert.equal(short.toSummarize.length, 2);
  assert.equal(short.toKeep.length, 0);

  const zero = splitHistoryForTieredMemory(history, 0);
  assert.equal(zero.toSummarize.length, 2);
  assert.equal(zero.toKeep.length, 0);

  const empty = splitHistoryForTieredMemory([], 4);
  assert.deepEqual(empty, { toSummarize: [], toKeep: [] });
});
