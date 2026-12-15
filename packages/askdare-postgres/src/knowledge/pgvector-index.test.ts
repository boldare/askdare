import { createHash, randomBytes } from 'node:crypto';
import type { Embedder, KnowledgeDocument } from '@boldare/askdare';
import { fakeEmbedder, knowledgeDocument, knowledgeIndexContract } from '@boldare/askdare/testing';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PostgresPool } from '../connection';
import { migrate, pgvectorIndex } from '../index';
import { migrateParts } from '../schema/migrate';
import { createTestSchema, TEST_DATABASE_URL, type TestSchema } from '../testing/database';
import { fullTextQuery, hnswIndexName, vectorExpression } from './pgvector-index';
import { DOCUMENTS_TABLE, INDEXES_TABLE, KNOWLEDGE_SCHEMA } from './schema';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

function doc(path: string, title: string, text: string): KnowledgeDocument {
  return knowledgeDocument({
    path,
    sha256: sha256(`${title}\n${text}`),
    title,
    url: undefined,
    text,
  });
}

describe('pgvectorIndex without a database', () => {
  const embedder = fakeEmbedder();

  it('refuses an index ID that is not a plain name', () => {
    for (const indexId of [
      "a'; drop table askdare_knowledge_chunks; --",
      '',
      'a b',
      'x'.repeat(129),
    ]) {
      expect(() => pgvectorIndex({ url: 'postgres://localhost/x', embedder, indexId })).toThrow(
        'Invalid indexId',
      );
    }
  });

  it('refuses dimensions pgvector cannot store', () => {
    for (const dimensions of [0, 1.5, 16_001]) {
      expect(() =>
        pgvectorIndex({ url: 'postgres://localhost/x', embedder: { ...embedder, dimensions } }),
      ).toThrow("The embedder's dimensions");
    }
  });

  it('builds a full-text query that cannot be malformed', () => {
    expect(fullTextQuery("What's the X-Brightloop-Signature? a & b | !c")).toBe(
      "'what' | 'the' | 'x-brightloop-signature'",
    );
    expect(fullTextQuery('?? a b')).toBe('');
  });

  it('indexes up to 4,000 dimensions with HNSW, and names the index within 63 bytes', () => {
    expect(vectorExpression(1536).opclass).toBe('vector_cosine_ops');
    expect(vectorExpression(3072).opclass).toBe('halfvec_cosine_ops');
    expect(vectorExpression(4096).opclass).toBe(undefined);
    expect(hnswIndexName('x'.repeat(128), 16_000).length).toBeLessThanOrEqual(63);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('pgvectorIndex against Postgres', () => {
  let schema: TestSchema;

  beforeAll(async () => {
    schema = await createTestSchema();
    await migrate({ pool: schema.pool });
  });

  afterAll(async () => {
    await schema.drop();
  });

  knowledgeIndexContract(
    'pgvectorIndex',
    ({ indexId, embedder }) => pgvectorIndex({ pool: schema.pool, indexId, embedder }),
    { describe, it, expect },
  );

  const open = (indexId: string, embedder: Embedder = fakeEmbedder()) =>
    pgvectorIndex({ pool: schema.pool, indexId, embedder });

  it("finds a small index's passages next to a large one (no results lost to filtering)", async () => {
    const large = open('large');
    const small = open('small');
    const many = Array.from({ length: 30 }, (_, i) =>
      doc(
        `many-${i}.md`,
        `Webhooks ${i}`,
        Array.from(
          { length: 10 },
          (_, j) => `# Webhook part ${j}\n\nWebhook delivery ${i}.${j} retries with a signature.`,
        ).join('\n\n'),
      ),
    );
    await large.sync(many);
    await small.sync([doc('only.md', 'Only', 'A webhook carries a signature header.')]);
    const results = await small.search('webhook signature', { maxResults: 5 });
    expect(results.map((result) => result.path)).toEqual(['only.md']);
    await large.clear();
    await small.clear();
  });

  it('searches an index through its own HNSW index', async () => {
    const index = open('planned');
    await index.sync([doc('a.md', 'A', 'Refunds are possible within 14 days.')]);
    const name = hnswIndexName('planned', 64);
    const client = await schema.pool.connect();
    try {
      await client.query('set enable_seqscan = off');
      await client.query('set enable_sort = off');
      const vector = `[${Array.from({ length: 64 }, (_, i) => (i === 0 ? 1 : 0)).join(',')}]`;
      const plan = await client.query(
        `explain (format json) select source_id from askdare_knowledge_chunks
         where index_id = $1 and ${vectorExpression(64).predicate}
         order by ${vectorExpression(64).column} <=> $2::vector(64) limit 5`,
        ['planned', vector],
      );
      expect(JSON.stringify(plan.rows)).toContain(name);
      // A sync puts back an HNSW index that went missing.
      await client.query(`drop index ${name}`);
      await index.sync([doc('a.md', 'A', 'Refunds are possible within 30 days.')]);
      const found = await client.query('select to_regclass($1) as found', [name]);
      expect(found.rows[0]?.found).toBe(name);
    } finally {
      await client.query('reset all');
      client.release();
      await index.clear();
    }
  });

  it('works for embedders of any size, switching sizes on a sync', async () => {
    const documents = [doc('a.md', 'A', '# Refunds\n\nRefunds are possible within 14 days.')];
    for (const dimensions of [2048, 4100, 16]) {
      const index = open('sizes', fakeEmbedder({ dimensions }));
      const report = await index.sync(documents);
      expect(report.added).toEqual(['a.md']);
      expect(report.embeddedChunks).toBe(1);
      expect((await index.search('refunds', { maxResults: 3 }))[0]?.path).toBe('a.md');
    }
    // The index now holds 16-dimension vectors; a bot still on another embedder is told to sync.
    await expect(
      open('sizes', fakeEmbedder({ dimensions: 2048 })).search('refunds', { maxResults: 3 }),
    ).rejects.toThrow('was built with another embedder');
    await open('sizes').clear();
  });

  it('returns a chunk found in two documents once, from the first path', async () => {
    const index = open('twins');
    const text = 'Support answers within one business day.';
    await index.sync([doc('b.md', 'Support', text), doc('B.md', 'Support', text)]);
    const results = await index.search('support business day', { maxResults: 5 });
    expect(results.map((result) => result.path)).toEqual(['B.md']);
    const id = results[0]?.sourceId ?? '';
    expect((await index.passage(id))?.path).toBe('B.md');
    await index.clear();
  });

  it('searches with a query that has no full-text words, or tsquery syntax', async () => {
    const index = open('syntax');
    await index.sync([doc('a.md', 'A', 'Refunds are possible within 14 days.')]);
    expect(await index.search('?! a', { maxResults: 3 })).toHaveLength(1);
    expect(await index.search("refunds' & !(days | :*", { maxResults: 3 })).toHaveLength(1);
    expect(await index.search('   ', { maxResults: 3 })).toEqual([]);
    expect(await index.search('refunds', { maxResults: Number.POSITIVE_INFINITY })).toHaveLength(1);
    await index.clear();
  });

  it('runs one sync of an index at a time', async () => {
    const documents = [
      doc('a.md', 'A', 'Refunds are possible within 14 days.'),
      doc('b.md', 'B', 'Invoices go out monthly.'),
    ];
    const reports = await Promise.all([open('race').sync(documents), open('race').sync(documents)]);
    expect(reports.map((report) => report.embeddedChunks).sort()).toEqual([0, 2]);
    expect(reports.map((report) => report.unchanged).sort()).toEqual([0, 2]);
    await open('race').clear();
  });

  it('reports the database, the extension, the schema and the index', async () => {
    const index = open('diagnosed');
    await index.sync([doc('a.md', 'A', 'Refunds are possible within 14 days.')]);
    const checks = Object.fromEntries((await index.diagnose()).map((check) => [check.id, check]));
    expect(checks['knowledge.reachable']?.ok).toBe(true);
    expect(checks['knowledge.pgvector']?.detail).toMatch(/^pgvector \d+\.\d+/);
    expect(checks['knowledge.schema']).toEqual({
      id: 'knowledge.schema',
      ok: true,
      detail: 'Schema version 2.',
    });
    expect(checks['knowledge.synced']).toEqual({
      id: 'knowledge.synced',
      ok: true,
      detail: '1 documents, 1 chunks',
    });
    expect(checks['knowledge.embedder']?.ok).toBe(true);
    await index.clear();
  });

  it("lets a user that doesn't own the tables sync once the owner made the index", async () => {
    const role = `askdare_test_app_${randomBytes(6).toString('hex')}`;
    await schema.pool.query(`create role ${role} login`);
    const url = new URL(schema.url);
    url.username = role;
    const app = new Pool({ connectionString: url.toString() });
    try {
      await schema.pool.query(`grant usage on schema ${schema.name} to ${role}`);
      await schema.pool.query(
        `grant select, insert, update, delete on all tables in schema ${schema.name} to ${role}`,
      );
      const documents = [doc('a.md', 'A', 'Refunds are possible within 14 days.')];
      const asApp = pgvectorIndex({ pool: app, indexId: 'owned', embedder: fakeEmbedder() });
      await expect(asApp.sync(documents)).rejects.toThrow('sync as the database user that runs');
      await open('owned').sync(documents);
      const edited = [doc('a.md', 'A', 'Refunds are possible within 30 days.')];
      expect((await asApp.sync(edited)).changed).toEqual(['a.md']);
      expect((await asApp.search('refunds', { maxResults: 1 }))[0]?.text).toContain('30 days');
      await open('owned').clear();
    } finally {
      await app.end();
      await schema.pool.query(`drop owned by ${role}`);
      await schema.pool.query(`drop role ${role}`);
    }
  });

  it('says to migrate when the tables are missing', async () => {
    const bare = await createTestSchema();
    try {
      const index = pgvectorIndex({ pool: bare.pool, embedder: fakeEmbedder() });
      await expect(index.sync([])).rejects.toThrow('run `npx askdare-postgres migrate`');
      await expect(index.search('x', { maxResults: 1 })).rejects.toThrow('migrate');
      const checks = await index.diagnose();
      expect(checks.find((check) => check.id === 'knowledge.schema')).toMatchObject({
        ok: false,
        detail: 'Schema version 0 of 2: run `npx askdare-postgres migrate`.',
      });
      expect(checks.find((check) => check.id === 'knowledge.synced')?.ok).toBe(false);
    } finally {
      await bare.drop();
    }
  });

  /** The test pool, with `before` and `after` run around each statement a sync sends. */
  const watched = (hooks: {
    readonly before?: (text: string) => void;
    readonly after?: (text: string) => void;
  }): PostgresPool => ({
    query: (text, values) =>
      schema.pool.query(text, values === undefined ? undefined : [...values]),
    connect: async () => {
      const client = await schema.pool.connect();
      return {
        query: async (text, values) => {
          hooks.before?.(text);
          const result = await client.query(text, values === undefined ? undefined : [...values]);
          hooks.after?.(text);
          return result;
        },
        release: (destroy) => client.release(destroy),
      };
    },
  });

  /** A sync through it stops right after it wrote its first document. */
  const stopping = (controller: AbortController): PostgresPool =>
    watched({
      after: (text) => {
        if (text.includes(`insert into ${DOCUMENTS_TABLE}`)) controller.abort();
      },
    });

  const folder = (days: string): KnowledgeDocument[] => [
    doc('a.md', 'A', `Refunds are possible within ${days} days.`),
    doc('b.md', 'B', `Invoices go out every ${days} days.`),
  ];

  it('has no revision after a sync that failed midway, until a sync completes', async () => {
    const index = open('midway');
    await index.sync(folder('14'));
    const before = await index.revision?.();
    expect(before).toMatch(/^[0-9a-f]{64}$/);

    const controller = new AbortController();
    const stopped = pgvectorIndex({
      pool: stopping(controller),
      indexId: 'midway',
      embedder: fakeEmbedder(),
    });
    await expect(stopped.sync(folder('30'), { signal: controller.signal })).rejects.toThrow();
    // Half the folder is in: the index holds content no revision describes.
    const stored = await schema.pool.query<{ path: string; sha256: string }>(
      `select path, sha256 from ${DOCUMENTS_TABLE} where index_id = 'midway' order by path`,
    );
    expect(stored.rows.map((row) => row.sha256)).toEqual([
      folder('30')[0]?.sha256,
      folder('14')[1]?.sha256,
    ]);
    expect(await index.revision?.()).toBe(undefined);

    await index.sync(folder('30'));
    const after = await index.revision?.();
    expect(after).toMatch(/^[0-9a-f]{64}$/);
    expect(after).not.toBe(before);
    await index.clear();
  });

  it('has no revision after a first sync, or one with another embedder, that failed midway', async () => {
    const fresh = new AbortController();
    await expect(
      pgvectorIndex({
        pool: stopping(fresh),
        indexId: 'midway-new',
        embedder: fakeEmbedder(),
      }).sync(folder('14'), { signal: fresh.signal }),
    ).rejects.toThrow();
    expect(await open('midway-new').revision?.()).toBe(undefined);

    const index = open('midway-restart');
    await index.sync(folder('14'));
    expect(await index.revision?.()).toMatch(/^[0-9a-f]{64}$/);
    const switched = new AbortController();
    await expect(
      pgvectorIndex({
        pool: stopping(switched),
        indexId: 'midway-restart',
        embedder: fakeEmbedder({ dimensions: 16 }),
      }).sync(folder('14'), { signal: switched.signal }),
    ).rejects.toThrow();
    expect(await index.revision?.()).toBe(undefined);
    await open('midway-new').clear();
    await index.clear();
  });

  it('has no revision after a sync that only removed documents and failed before it finished', async () => {
    const index = open('midway-removal');
    await index.sync(folder('14'));
    expect(await index.revision?.()).toMatch(/^[0-9a-f]{64}$/);
    // The connection drops at the sync's last statement, the one that writes the revision.
    const dropping = watched({
      before: (text) => {
        if (text.includes('set synced_at')) throw new Error('The connection dropped.');
      },
    });
    const failing = pgvectorIndex({
      pool: dropping,
      indexId: 'midway-removal',
      embedder: fakeEmbedder(),
    });
    await expect(failing.sync(folder('14').slice(0, 1))).rejects.toThrow('The connection dropped.');
    const stored = await schema.pool.query<{ path: string }>(
      `select path from ${DOCUMENTS_TABLE} where index_id = 'midway-removal'`,
    );
    expect(stored.rows).toEqual([{ path: 'a.md' }]);
    expect(await index.revision?.()).toBe(undefined);
    await index.clear();
  });

  it('has no revision right after the migration, until the next sync', async () => {
    const index = open('migrated');
    const documents = [doc('a.md', 'A', 'Refunds are possible within 14 days.')];
    await index.sync(documents);
    const revision = await index.revision?.();
    expect(revision).toMatch(/^[0-9a-f]{64}$/);
    // As knowledge migration 2 leaves an index that an older version synced.
    await schema.pool.query(`update ${INDEXES_TABLE} set revision = null where index_id = $1`, [
      'migrated',
    ]);
    expect(await index.revision?.()).toBe(undefined);
    expect((await index.sync(documents)).unchanged).toBe(1);
    expect(await index.revision?.()).toBe(revision);
    await index.clear();
    expect(await index.revision?.()).toBe(undefined);
  });

  it('reports an unreachable database as a failed check', async () => {
    const index = pgvectorIndex({
      url: 'postgres://askdare@127.0.0.1:1/askdare',
      embedder: fakeEmbedder(),
    });
    const checks = await index.diagnose();
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ id: 'knowledge.reachable', ok: false });
  });
});

describe.skipIf(!TEST_DATABASE_URL)('the knowledge part on a 0.8 database', () => {
  let schema: TestSchema;
  const embedder = fakeEmbedder();

  beforeAll(async () => {
    schema = await createTestSchema();
    // The knowledge part as 0.8 shipped it, with an index 0.8's sync made.
    const released = { ...KNOWLEDGE_SCHEMA, migrations: KNOWLEDGE_SCHEMA.migrations.slice(0, 1) };
    await migrateParts(schema.pool, [released]);
    await schema.pool.query(
      `insert into ${INDEXES_TABLE} (index_id, embedder, dimensions) values ('old', $1, $2)`,
      [embedder.id, embedder.dimensions],
    );
  });

  afterAll(async () => {
    await schema.drop();
  });

  it('refuses to sync before migrate, embedding and writing nothing, and still searches', async () => {
    let embedded = 0;
    const counting: Embedder = {
      id: embedder.id,
      dimensions: embedder.dimensions,
      embed: (texts, options) => {
        embedded += texts.length;
        return embedder.embed(texts, options);
      },
    };
    const index = pgvectorIndex({ pool: schema.pool, indexId: 'old', embedder: counting });
    const documents = [doc('a.md', 'A', 'Refunds are possible within 14 days.')];
    await expect(index.sync(documents)).rejects.toThrow(
      "The knowledge index's schema is behind: run `npx askdare-postgres migrate`.",
    );
    await expect(
      pgvectorIndex({ pool: schema.pool, indexId: 'new', embedder: counting }).sync(documents),
    ).rejects.toThrow('schema is behind');
    // Refused before the embedder was paid for anything.
    expect(embedded).toBe(0);
    const written = await schema.pool.query(`select 1 from ${DOCUMENTS_TABLE}`);
    expect(written.rowCount).toBe(0);
    expect(await index.search('refunds', { maxResults: 3 })).toEqual([]);
    await expect(index.revision?.()).rejects.toThrow('schema is behind');

    const report = await migrate({ pool: schema.pool, parts: ['knowledge'] });
    expect(report.applied).toEqual([
      { part: 'knowledge', version: 2, name: 'add the index revision' },
    ]);
    expect(await index.revision?.()).toBe(undefined);
    expect((await index.sync(documents)).added).toEqual(['a.md']);
    expect(await index.revision?.()).toMatch(/^[0-9a-f]{64}$/);
  });
});
