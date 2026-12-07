import { EVENTS_TABLE, type TableDef } from '../core/chronicle.js';
import { iso } from '../core/time.js';
import { parseCsv } from '../core/archive.js';
import type { Connector, RunStats } from './types.js';
import { addStats } from './util.js';

/**
 * 23andMe raw genotype data (Settings > 23andMe data > Download raw data),
 * a tab-separated text file: rsid, chromosome, position, genotype, after a
 * block of "#" comment lines that name the chip and reference build.
 *
 * Every variant goes into the genome table for your own queries (like
 * Dogsheep's genome-to-sqlite); only one summary row is indexed for search,
 * since half a million genotypes aren't useful search results. Nothing is
 * interpreted. Re-importing a newer download updates calls in place.
 *
 * Two other downloads from the same page are read too: the Ancestry
 * Composition segments CSV (ancestry_composition_<confidence>.zip) into the
 * ancestry_segments table, and the family tree JSON into family_tree, with
 * one search entry for each relative who has a name.
 *
 * From the account data download (Settings > 23andMe data > Profile Data),
 * phenotype_data_<name>.csv gives your survey answers, kept in the
 * survey_answers table with one summary entry for search, and
 * order_history_<name>.csv gives one entry per kit you bought (product,
 * price and date only; the email and phone on the order are left out).
 * Its other files (logins, consents, clickstream, empty DNA chat and lab
 * values) aren't read.
 */

export const GENOME_TABLE: TableDef = {
  name: 'genome',
  key: 'rsid',
  columns: ['rsid', 'chromosome', 'position', 'genotype'],
};

export const ANCESTRY_TABLE: TableDef = {
  name: 'ancestry_segments',
  key: 'id',
  columns: ['id', 'ancestry', 'copy', 'chromosome', 'start', 'end', 'confidence'],
};

export const FAMILY_TABLE: TableDef = {
  name: 'family_tree',
  key: 'id',
  columns: [
    'id',
    'tree',
    'node_id',
    'first_name',
    'last_name',
    'sex',
    'relationship',
    'parent_ids',
    'partner_ids',
    'num_shared',
    'verified',
    'url',
  ],
};

export const SURVEY_TABLE: TableDef = {
  name: 'survey_answers',
  key: 'id',
  columns: ['id', 'concept', 'answer', 'survey', 'source_type', 'status', 'answered_at'],
};

/** 23andMe's account-data times: "2016-05-29 09:23:08" (UTC), sometimes with "+00:00". */
export function profileTime(v: string | undefined): string | null {
  const t = v?.trim();
  if (!t || t === 'None') return null;
  const withT = t.replace(' ', 'T');
  return iso(/[zZ]|[+-]\d{2}:?\d{2}$/.test(withT) ? withT : `${withT}Z`);
}

const present = (v: string | undefined) => (v && v !== 'None' ? v.trim() : '');

export function parseSurveyAnswers(text: string) {
  const rows = parseCsv(text)
    .filter((r) => present(r['concept id']))
    .map((r) => {
      const answered_at = profileTime(r.timestamp) ?? profileTime(r['time updated']) ?? profileTime(r['time created']);
      // A question answered again later keeps both answers.
      return {
        id: `${present(r['source id']) || present(r['concept id'])}@${answered_at ?? ''}`,
        concept: present(r['concept id']),
        answer: present(r.data),
        survey: present(r['survey id']) || null,
        source_type: present(r['source type']) || null,
        status: present(r.status) || null,
        answered_at,
      };
    });
  // The download can list the same answer twice.
  return [...new Map(rows.map((r) => [r.id, r])).values()];
}

export function orderRows(text: string) {
  return parseCsv(text)
    .filter((r) => present(r['product name']) && present(r['time created']))
    .map((r) => ({
      source_id: `23andme-order-${present(r['order id']) || present(r['time created'])}`,
      type: 'CreateAction',
      source: '23andme',
      additionalType: 'Order',
      name: `23andMe order: ${present(r['product name'])}`,
      text: [present(r.price), present(r.personalization) && `for ${present(r.personalization)}`].filter(Boolean).join(' '),
      startTime: profileTime(r['time created']),
      object: { product: present(r['product name']), price: present(r.price) || null },
    }));
}

export function parseAncestry(text: string, confidence: string | null) {
  return parseCsv(text)
    .filter((r) => r.Ancestry && r.Chromosome)
    .map((r) => ({
      id: `${confidence ?? ''}:${r.Copy}:${r.Chromosome}:${r['Start Point']}:${r.Ancestry}`,
      ancestry: r.Ancestry,
      copy: r.Copy,
      chromosome: r.Chromosome,
      start: Number(r['Start Point']),
      end: Number(r['End Point']),
      confidence,
    }));
}

const humanize = (v: unknown) => (typeof v === 'string' ? v.replace(/[_-]+/g, ' ').trim() : v == null ? null : String(v));
const fullName = (n: any) => [n.first_name, n.last_name].filter((x) => typeof x === 'string' && x.trim()).join(' ').trim();

export function parseFamilyTree(data: any) {
  const trees: any[] = Array.isArray(data?.trees) ? data.trees : [];
  return trees.flatMap((tree, t) => {
    const nodes: any[] = Array.isArray(tree?.nodes) ? tree.nodes : Array.isArray(tree) ? tree : [];
    const treeId = String(tree?.id ?? t);
    return nodes
      .filter((n) => n && n.id != null)
      .map((n) => ({
        id: `${treeId}:${n.id}`,
        tree: treeId,
        node_id: String(n.id),
        first_name: n.first_name ?? null,
        last_name: n.last_name ?? null,
        sex: n.sex ?? null,
        relationship: humanize(n.relationship_id),
        parent_ids: JSON.stringify(n.parent_ids ?? []),
        partner_ids: JSON.stringify(n.partner_ids ?? []),
        num_shared: n.num_shared ?? null,
        verified: n.verified ?? null,
        url: n.url ?? null,
      }));
  });
}

export interface Genome {
  build: string | null;
  generated: string | null;
  rows: { rsid: string; chromosome: string; position: number; genotype: string }[];
}

export function parseGenome(text: string): Genome {
  const rows: Genome['rows'] = [];
  let build: string | null = null;
  let generated: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('#')) {
      build ??= line.match(/build (\d+)|GRCh(\d+)/i)?.slice(1).find(Boolean) ?? null;
      generated ??= iso(line.match(/generated by 23andMe at:\s*(.+)$/i)?.[1]?.trim() ?? '');
      continue;
    }
    const [rsid, chromosome, position, genotype] = line.split('\t');
    if (!rsid || !position || rsid === 'rsid') continue;
    rows.push({ rsid, chromosome, position: Number(position), genotype: (genotype ?? '').trim() });
  }
  return { build, generated, rows };
}

export const twentyThreeAndMe: Connector = {
  id: '23andme',
  displayName: '23andMe',
  description: 'Raw genotype data, as a table to query',
  kind: 'export',
  dbPath: '23andme/chronicle/chronicle.db',
  tables: [EVENTS_TABLE, GENOME_TABLE, ANCESTRY_TABLE, FAMILY_TABLE, SURVEY_TABLE],
  exportGuide: {
    url: 'https://you.23andme.com/tools/data/download/',
    steps: [
      'Sign in and open Settings > 23andMe data > View, then "Download raw data"',
      'Confirm the request; 23andMe emails when the file is ready',
      'Download the zip (genome_<name>_v5_Full_<date>.zip) and run otso ingest 23andme <the zip>',
      'Optionally also download Ancestry Composition (the segments zip) and your family tree (JSON) from the same page, and pass them too',
    ],
    filePatterns: ['genome_*.zip', 'genome_*.txt', '*ancestry_composition*.zip', '*ancestry_composition*.csv', '*family_tree*.json', 'phenotype_data_*.csv', 'order_history_*.csv'],
    wait: 'a few hours to a few days',
  },
  async ingest({ store, log }, archive) {
    const files = archive.find(/\.txt$/i);
    const stats: RunStats = {};
    let found = 0;
    const generated = iso(new Date());

    for (const file of archive.find(/ancestry_composition[^/]*\.csv$/i)) {
      const confidence = file.match(/_(\d(?:\.\d+)?)\.csv$/)?.[1] ?? null;
      const rows = parseAncestry(await archive.readText(file), confidence);
      if (!rows.length) continue;
      found++;
      // A newer download at the same confidence replaces the old segments.
      const keep = new Set(rows.map((r) => r.id));
      const stale = (
        store.db.query('SELECT id FROM ancestry_segments WHERE confidence IS ?').all(confidence) as { id: string }[]
      )
        .map((r) => r.id)
        .filter((id) => !keep.has(id));
      store.deleteKeys(ANCESTRY_TABLE, stale);
      addStats(stats, 'ancestry_segments', store.upsert(ANCESTRY_TABLE, rows));
      const lengths = new Map<string, number>();
      for (const r of rows) lengths.set(r.ancestry, (lengths.get(r.ancestry) ?? 0) + Math.max(0, r.end - r.start));
      const labels = [...lengths.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
      addStats(
        stats,
        'events',
        store.upsert(EVENTS_TABLE, [
          {
            source_id: `23andme-ancestry-${confidence ?? 'default'}`,
            type: 'CreateAction',
            source: '23andme',
            additionalType: 'Ancestry composition',
            name: `23andMe ancestry composition: ${rows.length.toLocaleString('en-US')} segments`,
            text: `${labels.join(', ')}${confidence ? ` (confidence ${confidence})` : ''}. Query the ancestry_segments table by chromosome.`,
            startTime: generated,
            object: { segments: rows.length, ancestries: labels.length, confidence },
          },
        ])
      );
      log(`${rows.length.toLocaleString()} ancestry segments`);
    }

    for (const file of archive.find(/family_tree[^/]*\.json$/i)) {
      const people = parseFamilyTree(await archive.readJson(file));
      if (!people.length) continue;
      found++;
      // The download is the whole tree: drop people and entries no longer in it.
      const named = people.filter((p) => fullName(p));
      const keepPeople = new Set(people.map((p) => p.id));
      store.deleteKeys(
        FAMILY_TABLE,
        (store.db.query('SELECT id FROM family_tree').all() as { id: string }[]).map((r) => r.id).filter((id) => !keepPeople.has(id))
      );
      const keepEntries = new Set(named.map((p) => `23andme-family-${p.id}`));
      store.deleteKeys(
        EVENTS_TABLE,
        (store.db.query("SELECT source_id FROM events WHERE source_id LIKE '23andme-family-%' AND source_id != '23andme-family-tree'").all() as { source_id: string }[])
          .map((r) => r.source_id)
          .filter((id) => !keepEntries.has(id))
      );
      addStats(stats, 'family_tree', store.upsert(FAMILY_TABLE, people));
      addStats(
        stats,
        'events',
        store.upsert(EVENTS_TABLE, [
          {
            source_id: '23andme-family-tree',
            type: 'CreateAction',
            source: '23andme',
            additionalType: 'Family tree',
            name: `23andMe family tree: ${people.length.toLocaleString('en-US')} people`,
            text: `${named.length.toLocaleString('en-US')} with a name. Query the family_tree table.`,
            startTime: generated,
            object: { people: people.length, named: named.length },
          },
          ...named.map((p) => ({
            source_id: `23andme-family-${p.id}`,
            type: 'CreateAction',
            source: '23andme',
            additionalType: 'Relative',
            name: fullName(p),
            text: ['Family tree', p.relationship].filter(Boolean).join(': '),
            startTime: generated,
            object: { relationship: p.relationship, num_shared: p.num_shared, url: p.url },
          })),
        ])
      );
      log(`${people.length.toLocaleString()} people in the family tree`);
    }

    for (const file of archive.find(/phenotype_data[^/]*\.csv$/i)) {
      const answers = parseSurveyAnswers(await archive.readText(file));
      if (!answers.length) continue;
      found++;
      addStats(stats, 'survey_answers', store.upsert(SURVEY_TABLE, answers));
      const dates = answers.map((a) => a.answered_at).filter(Boolean).sort() as string[];
      const year = (d?: string) => d?.slice(0, 4);
      const span = dates.length ? (year(dates[0]) === year(dates.at(-1)) ? year(dates[0]) : `${year(dates[0])} to ${year(dates.at(-1))}`) : null;
      addStats(
        stats,
        'events',
        store.upsert(EVENTS_TABLE, [
          {
            source_id: '23andme-survey-answers',
            type: 'CreateAction',
            source: '23andme',
            additionalType: 'Survey answers',
            name: `23andMe survey answers: ${answers.length.toLocaleString('en-US')}`,
            text: `${span ? `Answered ${span}. ` : ''}Query the survey_answers table by concept.`,
            startTime: dates.at(-1) ?? generated,
            object: { answers: answers.length, first: dates[0] ?? null, last: dates.at(-1) ?? null },
          },
        ])
      );
      log(`${answers.length.toLocaleString()} survey answers`);
    }

    for (const file of archive.find(/order_history[^/]*\.csv$/i)) {
      const orders = orderRows(await archive.readText(file));
      if (!orders.length) continue;
      found++;
      addStats(stats, 'events', store.upsert(EVENTS_TABLE, orders));
      log(`${orders.length} ${orders.length === 1 ? 'order' : 'orders'}`);
    }

    for (const file of files) {
      const g = parseGenome(await archive.readText(file));
      if (g.rows.length < 1000) continue;
      found++;
      addStats(stats, 'genome', store.upsert(GENOME_TABLE, g.rows));
      const chromosomes = new Set(g.rows.map((r) => r.chromosome));
      const called = g.rows.filter((r) => r.genotype && r.genotype !== '--').length;
      addStats(
        stats,
        'events',
        store.upsert(EVENTS_TABLE, [
          {
            source_id: '23andme-raw-data',
            type: 'CreateAction',
            source: '23andme',
            additionalType: 'Raw data',
            name: `23andMe raw data: ${g.rows.length.toLocaleString('en-US')} variants`,
            text: `${called.toLocaleString('en-US')} genotyped, ${chromosomes.size} chromosomes${g.build ? `, reference build ${g.build}` : ''}. Query the genome table by rsid.`,
            startTime: g.generated ?? iso(new Date()),
            object: { variants: g.rows.length, called, build: g.build },
          },
        ])
      );
      log(`${g.rows.length.toLocaleString()} variants`);
    }
    if (!found)
      throw new Error(
        'No 23andMe data found (raw data .txt with rsid, chromosome, position, genotype; ancestry_composition CSV; family_tree JSON; or phenotype_data / order_history CSV)'
      );
    return stats;
  },
};
