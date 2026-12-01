import { VECTOR_MODEL, VECTOR_SIZE } from './embeddings.js';
import { extractRelations } from './knowledge-graph.js';

export function referenceStore(db, transaction) {
  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const migrateGraph = !one("SELECT 1 FROM settings WHERE key='knowledge_graph_v1'");

  db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_files (
      id TEXT PRIMARY KEY, knowledgeId TEXT NOT NULL REFERENCES knowledge(id) ON DELETE CASCADE,
      name TEXT NOT NULL, format TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS knowledge_indexes (
      knowledgeId TEXT NOT NULL REFERENCES knowledge(id) ON DELETE CASCADE,
      materialId TEXT NOT NULL, digest TEXT NOT NULL, model TEXT NOT NULL,
      pages INTEGER NOT NULL, textPages INTEGER NOT NULL, ocrPages INTEGER NOT NULL, indexedAt TEXT NOT NULL,
      PRIMARY KEY (knowledgeId, materialId)
    );
    CREATE TABLE IF NOT EXISTS knowledge_ocr_pages (
      knowledgeId TEXT NOT NULL REFERENCES knowledge(id) ON DELETE CASCADE,
      materialId TEXT NOT NULL, digest TEXT NOT NULL, page INTEGER NOT NULL, text TEXT NOT NULL,
      PRIMARY KEY (knowledgeId, materialId, page)
    );
    CREATE TABLE IF NOT EXISTS knowledge_interpretations (
      knowledgeId TEXT NOT NULL REFERENCES knowledge(id) ON DELETE CASCADE,
      materialId TEXT NOT NULL, digest TEXT NOT NULL, page INTEGER NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (knowledgeId, materialId, digest, page)
    );
    CREATE TABLE IF NOT EXISTS knowledge_fragments (
      id INTEGER PRIMARY KEY, knowledgeId TEXT NOT NULL REFERENCES knowledge(id) ON DELETE CASCADE,
      materialId TEXT NOT NULL, digest TEXT NOT NULL, page INTEGER NOT NULL, layer TEXT NOT NULL,
      fileName TEXT NOT NULL, format TEXT NOT NULL, sourceUrl TEXT NOT NULL,
      text TEXT NOT NULL, model TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS knowledge_fragments_material ON knowledge_fragments(knowledgeId, materialId, page);
    CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_vectors USING vec0(embedding float[${VECTOR_SIZE}] distance_metric=cosine);
    CREATE TABLE IF NOT EXISTS knowledge_edges (
      fragmentId INTEGER NOT NULL REFERENCES knowledge_fragments(id) ON DELETE CASCADE,
      subject TEXT NOT NULL, relation TEXT NOT NULL, object TEXT NOT NULL, evidence TEXT NOT NULL,
      PRIMARY KEY (fragmentId, subject, relation, object)
    );
    CREATE INDEX IF NOT EXISTS knowledge_edges_subject ON knowledge_edges(subject);
    CREATE INDEX IF NOT EXISTS knowledge_edges_object ON knowledge_edges(object);
  `);

  function writeEdges(fragmentId, text) {
    for (const { subject, relation, object, evidence } of extractRelations(text)) {
      run('INSERT OR IGNORE INTO knowledge_edges VALUES (?,?,?,?,?)', fragmentId, subject, relation, object, evidence);
    }
  }
  if (migrateGraph) transaction(() => {
    for (const { id, text } of all('SELECT id,text FROM knowledge_fragments')) writeEdges(id, text);
    run("INSERT OR IGNORE INTO settings VALUES ('knowledge_graph_v1','true')");
  });

  const availableFragments = `FROM knowledge_fragments f JOIN knowledge k ON k.id=f.knowledgeId
    WHERE f.model=? AND k.enabled=1 AND (? OR k.kind<>'模拟案例')`;
  const fragmentFields = `f.id AS fragmentId,f.knowledgeId,f.materialId,f.digest,f.page,f.layer,f.fileName,
    f.format,f.text,f.sourceUrl,k.title,k.kind,k.source`;

  function deleteFragments(filter, ...params) {
    const rows = all(`SELECT id FROM knowledge_fragments WHERE ${filter}`, ...params);
    for (const { id } of rows) run('DELETE FROM knowledge_vectors WHERE rowid = ?', BigInt(id));
    run(`DELETE FROM knowledge_fragments WHERE ${filter}`, ...params);
  }

  function writeFragment(material, item, vector) {
    const { knowledgeId, id, digest, name, format, sourceUrl } = material;
    const row = run(`
      INSERT INTO knowledge_fragments(knowledgeId,materialId,digest,page,layer,fileName,format,sourceUrl,text,model)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `, knowledgeId, id, digest, item.page, item.layer, name, format, sourceUrl, item.text, VECTOR_MODEL);
    if (vector) run('INSERT INTO knowledge_vectors(rowid,embedding) VALUES (?,?)', BigInt(row.lastInsertRowid), vector);
    writeEdges(row.lastInsertRowid, item.text);
  }

  return {
    knowledgeFiles: (id) => all('SELECT id,name,format,mime FROM knowledge_files WHERE knowledgeId=? ORDER BY rowid', id),
    knowledgeFile: (id, asset) => one('SELECT * FROM knowledge_files WHERE knowledgeId=? AND id=?', id, asset),
    putKnowledgeFile(id, file) {
      run('INSERT INTO knowledge_files VALUES (?,?,?,?,?,?)', file.id, id, file.name, file.format, file.mime, file.data);
    },
    knowledgeIndex(material) {
      const args = [material.knowledgeId, material.id, material.digest];
      const index = one('SELECT * FROM knowledge_indexes WHERE knowledgeId=? AND materialId=? AND digest=? AND model=?', ...args, VECTOR_MODEL);
      const chunks = one('SELECT COUNT(*) AS total FROM knowledge_fragments WHERE knowledgeId=? AND materialId=? AND digest=? AND model=?', ...args, VECTOR_MODEL).total;
      const analyses = one('SELECT COUNT(*) AS total FROM knowledge_interpretations WHERE knowledgeId=? AND materialId=? AND digest=?', ...args).total;
      const vectors = one(`SELECT COUNT(*) AS total FROM knowledge_fragments f JOIN knowledge_vectors v ON v.rowid=f.id
        WHERE f.knowledgeId=? AND f.materialId=? AND f.digest=? AND f.model=?`, ...args, VECTOR_MODEL).total;
      return { index: index || null, chunks, analyses, vectors };
    },
    indexedChunkCount(knowledgeId) {
      return one(`SELECT COUNT(*) AS total FROM knowledge_fragments f JOIN knowledge_vectors v ON v.rowid=f.id
        WHERE f.knowledgeId=? AND f.model=?`, knowledgeId, VECTOR_MODEL).total;
    },
    browseKnowledgeIndex({ knowledgeId, layer, page }) {
      const pageSize = 20;
      const indexed = `
        FROM knowledge_vectors v JOIN knowledge_fragments f ON v.rowid=f.id
        JOIN knowledge k ON k.id=f.knowledgeId WHERE f.model=?
      `;
      const documents = all(`
        SELECT k.id, k.title, k.enabled, COUNT(*) AS chunks
        ${indexed} GROUP BY k.id ORDER BY k.rowid
      `, VECTOR_MODEL);
      const filtered = `${indexed} AND (?='' OR f.knowledgeId=?) AND (?='' OR f.layer=?)`;
      const args = [VECTOR_MODEL, knowledgeId, knowledgeId, layer, layer];
      const { total } = one(`SELECT COUNT(*) AS total ${filtered}`, ...args);
      const current = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
      const fragments = all(`
        SELECT f.id, f.knowledgeId, f.materialId, f.fileName, f.format, f.digest,
               f.page, f.layer, f.text, k.title, k.enabled
        ${filtered}
        ORDER BY k.rowid, f.fileName, f.materialId, f.page, f.id LIMIT ? OFFSET ?
      `, ...args, pageSize, (current - 1) * pageSize);
      const totalChunks = documents.reduce((sum, item) => sum + item.chunks, 0);
      return { model: VECTOR_MODEL, dimensions: VECTOR_SIZE, documents, totalChunks, total, page: current, pageSize, fragments };
    },
    rebuildKnowledgeIndex(material, stats, chunks, vectors) {
      transaction(() => {
        const args = [material.knowledgeId, material.id];
        deleteFragments("knowledgeId=? AND materialId=? AND (layer<>'vision' OR digest<>?)", ...args, material.digest);
        chunks.forEach((chunk, index) => writeFragment(material, chunk, vectors[index]));
        run('DELETE FROM knowledge_ocr_pages WHERE knowledgeId=? AND materialId=?', ...args);
        for (const { page, text } of stats.ocr) run('INSERT INTO knowledge_ocr_pages VALUES (?,?,?,?,?)', ...args, material.digest, page, text);
        run('INSERT OR REPLACE INTO knowledge_indexes VALUES (?,?,?,?,?,?,?,?)',
          ...args, material.digest, VECTOR_MODEL, stats.pages, stats.textPages, stats.ocr.length, new Date().toISOString());
      });
    },
    ocrPage(material, page) {
      return one('SELECT text FROM knowledge_ocr_pages WHERE knowledgeId=? AND materialId=? AND digest=? AND page=?',
        material.knowledgeId, material.id, material.digest, page)?.text || '';
    },
    knowledgeInterpretation(material, page) {
      const row = one('SELECT result FROM knowledge_interpretations WHERE knowledgeId=? AND materialId=? AND digest=? AND page=?',
        material.knowledgeId, material.id, material.digest, page);
      return row ? JSON.parse(row.result) : null;
    },
    saveKnowledgeInterpretation(material, page, result, chunk, vector) {
      transaction(() => {
        const args = [material.knowledgeId, material.id, material.digest, page];
        deleteFragments("knowledgeId=? AND materialId=? AND page=? AND layer='vision'", args[0], args[1], page);
        run('INSERT OR REPLACE INTO knowledge_interpretations VALUES (?,?,?,?,?)', ...args, JSON.stringify(result));
        writeFragment(material, { page, layer: 'vision', text: chunk }, vector);
      });
    },
    clearKnowledgeVectors(knowledgeId) {
      deleteFragments('knowledgeId=?', knowledgeId);
    },
    hasKnowledgeVectors(includeDemo) {
      return Boolean(one(`
        SELECT 1 FROM knowledge_fragments f JOIN knowledge k ON k.id=f.knowledgeId
        JOIN knowledge_vectors v ON v.rowid=f.id
        WHERE f.model=? AND k.enabled=1 AND (? OR k.kind<>'模拟案例') LIMIT 1
      `, VECTOR_MODEL, Number(includeDemo)));
    },
    knowledgePassages(includeDemo) {
      return all(`SELECT ${fragmentFields} ${availableFragments} ORDER BY f.id`, VECTOR_MODEL, Number(includeDemo));
    },
    knowledgeNeighbors(names, includeDemo) {
      const marks = names.map(() => '?').join(',');
      return all(`SELECT * FROM knowledge_edges WHERE fragmentId IN (SELECT f.id ${availableFragments})
        AND (subject IN (${marks}) OR object IN (${marks})) ORDER BY relation='同段出现', fragmentId LIMIT 64`,
      VECTOR_MODEL, Number(includeDemo), ...names, ...names);
    },
    nearestKnowledge(vector, includeDemo) {
      return all(`
        SELECT ${fragmentFields},
               vec_distance_cosine(v.embedding, ?) AS distance
        FROM knowledge_vectors v JOIN knowledge_fragments f ON v.rowid=f.id
        JOIN knowledge k ON k.id=f.knowledgeId
        WHERE f.model=? AND k.enabled=1 AND (? OR k.kind<>'模拟案例')
        ORDER BY distance, f.id LIMIT 24
      `, vector, VECTOR_MODEL, Number(includeDemo));
    },
  };
}
