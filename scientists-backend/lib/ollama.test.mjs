// Unit tests for ORCH4 streaming <think> filter in lib/ollama.mjs.
// Zero network, zero Ollama.
// Run: node lib/ollama.test.mjs

import assert from 'node:assert/strict';
import { createThinkFilter } from './ollama.mjs';

function runStream(chunks) {
  const f = createThinkFilter();
  let out = '';
  for (const c of chunks) out += f.push(c);
  out += f.flush();
  return out;
}

assert.equal(
  runStream(['Hello ', 'world!']),
  'Hello world!',
  'plain text passes through untouched'
);

assert.equal(
  runStream(['<think>internal reasoning</think>\n\nFinal answer.']),
  'Final answer.',
  'single-chunk think block is stripped along with leading whitespace'
);

assert.equal(
  runStream(['<th', 'ink>step 1\n', 'step 2</thi', 'nk>  The radius is 2GM/c^2.']),
  'The radius is 2GM/c^2.',
  'tags split across arbitrary chunk boundaries are stripped cleanly'
);

assert.equal(
  runStream(['Before ', '<think>hidden</think>', ' middle ', '<THINK>more</THINK>', 'after']),
  'Before  middle after',
  'multiple case-insensitive think blocks are stripped'
);

assert.equal(
  runStream(['Answer start.<think>truncated mid-thought']),
  'Answer start.',
  'unclosed think block at EOF is discarded'
);

assert.equal(
  runStream(['x < y and a <t']),
  'x < y and a <t',
  'non-tag < prefix is flushed cleanly at EOF'
);

console.log('PASS  ollama.test.mjs (ORCH4 streaming think filter passed)');
