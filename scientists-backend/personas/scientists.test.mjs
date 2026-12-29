// Unit tests for PERS1 (grounded vetted bios) and PERSANA (anti-anachronism
// policy) in personas/scientists.mjs. Zero network, zero Ollama.
// Run: node personas/scientists.test.mjs

import assert from 'node:assert/strict';
import SCIENTISTS, { getScientist, buildSystemPrompt } from './scientists.mjs';

// 1. Vetted bio fixes for Herschel and Cannon.
const herschel = getScientist('herschel');
assert.ok(herschel, 'herschel persona must exist');
assert.ok(
  !herschel.details.zh.achievements.includes('重力波'),
  'Herschel zh bio must not falsely tie infrared to gravitational waves'
);

const cannon = getScientist('cannon');
assert.ok(cannon, 'cannon persona must exist');
assert.ok(
  !cannon.details.zh.expertise.includes('無與痕比'),
  'Cannon zh bio typo 無與痕比 must be fixed'
);
assert.ok(
  !cannon.details.en.life.includes('Deaf since youth'),
  'Cannon en bio must not claim deaf since youth'
);

// 2. PERS1: buildSystemPrompt injects vetted biographical facts for every scientist.
for (const s of SCIENTISTS) {
  const prompt = buildSystemPrompt(s);
  assert.ok(
    prompt.includes('Biographical facts'),
    `${s.id}: system prompt should include grounded Biographical facts block`
  );
  if (s.details?.en?.achievements) {
    assert.ok(
      prompt.includes(s.details.en.achievements.slice(0, 30)),
      `${s.id}: system prompt should ground achievements from details.en`
    );
  }
  // 3. PERSANA: explicit anti-anachronism guidance present.
  assert.ok(
    prompt.includes('beyond your lifetime') || prompt.includes('after your lifetime'),
    `${s.id}: system prompt should include explicit anti-anachronism rule`
  );
}

console.log(`PASS  scientists.test.mjs (${SCIENTISTS.length} personas verified for PERS1 + PERSANA)`);
