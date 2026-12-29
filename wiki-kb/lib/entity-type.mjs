// KG2: Materialize `entities.entity_type` from dominant Wikidata P31/P279 edges
// (with label/description fallback), replacing binary person-vs-topic typing.
//
// Zero external dependencies; deterministic and idempotent.

const QID_BUCKETS = [
  ['person', new Set(['Q5'])],
  ['compact_object', new Set([
    'Q589',      // black hole
    'Q40392',    // supermassive black hole
    'Q1047034',  // stellar black hole
    'Q4202',     // neutron star
    'Q4360',     // pulsar
    'Q190426',   // magnetar
    'Q5871',     // white dwarf
  ])],
  ['galaxy_structure', new Set([
    'Q318',      // galaxy
    'Q2488',     // spiral galaxy
    'Q184348',   // elliptical galaxy
    'Q83373',    // quasar
    'Q46587',    // active galactic nucleus
    'Q221221',   // blazar
    'Q42372',    // nebula
    'Q168845',   // star cluster
    'Q204107',   // galaxy cluster
    'Q11276',    // globular cluster
  ])],
  ['celestial_body', new Set([
    'Q523',      // star
    'Q634',      // planet
    'Q44559',    // exoplanet
    'Q2537',     // natural satellite
    'Q3863',     // asteroid
    'Q3559',     // comet
    'Q2199',     // dwarf planet
    'Q6999',     // astronomical object
    'Q17444909', // astronomical object type
  ])],
  ['instrument_mission', new Set([
    'Q4213',     // telescope
    'Q148578',   // space telescope
    'Q62832',    // observatory
    'Q40218',    // spacecraft
    'Q2133344',  // space mission
    'Q26529',    // space probe
    'Q185698',   // interferometer
  ])],
  ['institution_award', new Set([
    'Q3918',     // university
    'Q31855',    // research institute
    'Q618779',   // award
    'Q7191',     // Nobel Prize
    'Q43229',    // organization
  ])],
  ['theory_concept', new Set([
    'Q17737',    // theory
    'Q41719',    // physical law
    'Q1293220',  // physical phenomenon
    'Q17320256', // physical concept
    'Q11348',    // equation
    'Q18343',    // dark energy
    'Q79925',    // dark matter
    'Q190035',   // gravitational wave
  ])],
];

const KEYWORD_RULES = [
  ['compact_object', /\b(black hole|neutron star|white dwarf|pulsar|magnetar|singularity)\b/i],
  ['galaxy_structure', /\b(galaxy|galaxies|quasar|blazar|nebula|cluster|agn|active galactic|milky way)\b/i],
  ['celestial_body', /\b(star|planet|exoplanet|moon|asteroid|comet|constellation|solar system)\b/i],
  ['instrument_mission', /\b(telescope|observatory|spacecraft|probe|mission|interferometer|detector|ligo|jwst|hubble)\b/i],
  ['institution_award', /\b(university|institute|prize|medal|society|academy)\b/i],
  ['theory_concept', /\b(relativity|theorem|equation|metric|radiation|effect|horizon|orbit|cosmology|quantum|mechanics|thermodynamics|wave|law|limit)\b/i],
];

export function classifyEntityType({ kind, p31Ids = [], p279Ids = [], labelEn = '', description = '' } = {}) {
  if (kind === 'person') return 'person';
  const allIds = [...p31Ids, ...p279Ids];
  for (const [bucket, qset] of QID_BUCKETS) {
    if (allIds.some((q) => qset.has(q))) return bucket;
  }
  const text = `${labelEn || ''} ${description || ''}`;
  for (const [bucket, re] of KEYWORD_RULES) {
    if (re.test(text)) return bucket;
  }
  return 'other';
}

export function backfillEntityTypes(db) {
  const entities = db
    .prepare('SELECT qid, kind, label_en, description FROM entities')
    .all();

  const p31Map = new Map();
  const p279Map = new Map();
  for (const row of db.prepare("SELECT src, rel, dst FROM edges WHERE rel IN ('P31','P279')").all()) {
    const target = row.rel === 'P31' ? p31Map : p279Map;
    let list = target.get(row.src);
    if (!list) { list = []; target.set(row.src, list); }
    list.push(row.dst);
  }

  const update = db.prepare('UPDATE entities SET entity_type=? WHERE qid=?');
  const counts = {};

  db.exec('BEGIN');
  try {
    for (const e of entities) {
      const t = classifyEntityType({
        kind: e.kind,
        p31Ids: p31Map.get(e.qid) ?? [],
        p279Ids: p279Map.get(e.qid) ?? [],
        labelEn: e.label_en,
        description: e.description,
      });
      update.run(t, e.qid);
      counts[t] = (counts[t] || 0) + 1;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { total: entities.length, counts };
}
