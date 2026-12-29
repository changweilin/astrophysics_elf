import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.mjs';
import { extractYear, extractTemporalClaims, reconcileWikidataEdges } from './graph.mjs';

test('extractYear parses positive and negative (BCE) Wikidata dates', () => {
  assert.equal(extractYear('1915-11-25'), 1915);
  assert.equal(extractYear('0964-00-00'), 964);
  assert.equal(extractYear('-0240-00-00'), -240);
  assert.equal(extractYear(null), null);
  assert.equal(extractYear('unknown'), null);
});

test('extractTemporalClaims extracts P569/P570 for humans and P571/P575 for topics', () => {
  const humanClaims = {
    P569: [{ mainsnak: { datavalue: { value: { time: '+1879-03-14T00:00:00Z' } } } }],
    P570: [{ mainsnak: { datavalue: { value: { time: '+1955-04-18T00:00:00Z' } } } }],
  };
  const h = extractTemporalClaims(humanClaims, true);
  assert.equal(h.birth, '1879-03-14');
  assert.equal(h.death, '1955-04-18');
  assert.equal(h.inception, null);
  assert.equal(h.discovery, null);
  assert.equal(h.eraYear, 1879);

  const topicClaims = {
    P571: [{ mainsnak: { datavalue: { value: { time: '+1990-04-24T00:00:00Z' } } } }],
    P575: [{ mainsnak: { datavalue: { value: { time: '+1967-11-28T00:00:00Z' } } } }],
  };
  const t = extractTemporalClaims(topicClaims, false);
  assert.equal(t.birth, null);
  assert.equal(t.inception, '1990-04-24');
  assert.equal(t.discovery, '1967-11-28');
  assert.equal(t.eraYear, 1967);
});

test('reconcileWikidataEdges prunes retracted wikidata edges while preserving manual/list/llm edges', () => {
  const db = openDb(':memory:');
  try {
    const ins = db.prepare(
      'INSERT INTO edges(src,rel,rel_label,dst,source,updated_at) VALUES(?,?,?,?,?,?)'
    );
    ins.run('Q1', 'P31', 'instance of', 'Q10', 'wikidata', '2026-01-01T00:00:00Z');
    ins.run('Q1', 'P31', 'instance of', 'Q11', 'wikidata', '2026-01-01T00:00:00Z');
    ins.run('Q1', 'P737', 'influenced by', 'Q20', 'manual', '2026-01-01T00:00:00Z');
    ins.run('Q1', 'P527', 'has part', 'Q21', 'list', '2026-01-01T00:00:00Z');
    ins.run('Q1', 'P361', 'part of', 'Q22', 'llm', '2026-01-01T00:00:00Z');

    // Reconcile Q1 with Q10 kept, Q11 retracted, Q12 added.
    const res = reconcileWikidataEdges(db, 'Q1', { P31: ['Q10', 'Q12'] }, '2026-06-01T00:00:00Z');
    assert.equal(res.upserted, 2);
    assert.equal(res.pruned, 1);

    const rows = db.prepare('SELECT rel, dst, source FROM edges WHERE src=? ORDER BY source, dst').all('Q1');
    const bySource = Object.fromEntries(
      ['list', 'llm', 'manual', 'wikidata'].map((s) => [
        s,
        rows.filter((r) => r.source === s).map((r) => `${r.rel}:${r.dst}`),
      ])
    );
    assert.deepEqual(bySource.wikidata, ['P31:Q10', 'P31:Q12']);
    assert.deepEqual(bySource.manual, ['P737:Q20']);
    assert.deepEqual(bySource.list, ['P527:Q21']);
    assert.deepEqual(bySource.llm, ['P361:Q22']);

    // Verify KG7 schema columns & index exist.
    const cols = db.prepare('PRAGMA table_info(entities)').all().map((c) => c.name);
    assert.ok(cols.includes('inception'));
    assert.ok(cols.includes('discovery'));
    assert.ok(cols.includes('era_year'));
  } finally {
    db.close();
  }
});
