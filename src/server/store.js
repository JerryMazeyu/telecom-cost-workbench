import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { applyTurnEvent } from '../run-events.js';
import { load as loadVectorExtension } from 'sqlite-vec';
import { canContinueAudit } from '../domain.js';
import { InputError } from './config.js';
import { referenceStore } from './reference-store.js';
import { SEED_KNOWLEDGE } from './seed.js';

const now = () => new Date().toISOString();
const encode = (value) => JSON.stringify(value);
const decode = (value) => JSON.parse(value);

export function openStore(filename, defaults) {
  const updates = new EventEmitter();
  const db = new DatabaseSync(filename, { allowExtension: true });
  loadVectorExtension(db);
  db.enableLoadExtension(false);
  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const transaction = (action) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
      useMemory INTEGER NOT NULL DEFAULT 1, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      prompt TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL, snapshot TEXT NOT NULL,
      createdAt TEXT NOT NULL, finishedAt TEXT
    );
    CREATE INDEX IF NOT EXISTS runs_by_project ON runs(projectId, createdAt DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_per_project ON runs(projectId) WHERE status = 'running';
    CREATE TABLE IF NOT EXISTS run_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, runId TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_by_run ON run_events(runId, seq);
    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      name TEXT NOT NULL, mime TEXT NOT NULL, sections TEXT NOT NULL, data BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS knowledge (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL,
      locator TEXT NOT NULL, content TEXT NOT NULL, enabled INTEGER NOT NULL, updatedAt TEXT NOT NULL
    );
  `);
  const references = referenceStore(db, transaction);

  const set = (key, value) => run('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)', key, encode(value));
  if (!one("SELECT 1 FROM settings WHERE key = 'knowledge_seeded'")) {
    transaction(() => {
      for (const entry of SEED_KNOWLEDGE) {
        run('INSERT OR IGNORE INTO knowledge VALUES (?,?,?,?,?,?,1,?)',
          entry.id, entry.title, entry.kind, entry.source, entry.locator, entry.content, now());
      }
      set('knowledge_seeded', true);
    });
  }

  function insertEvent(id, payload) {
    const { lastInsertRowid } = run('INSERT INTO run_events(runId,payload) VALUES (?,?)', id, encode(payload));
    return { ...payload, seq: Number(lastInsertRowid) };
  }

  function eventsAfter(id, seq) {
    return all('SELECT seq,payload FROM run_events WHERE runId=? AND seq>? ORDER BY seq', id, seq)
      .map((row) => ({ ...decode(row.payload), seq: row.seq }));
  }

  function saveRun(id, status, snapshot, payload) {
    const event = transaction(() => {
      const finishedAt = status === 'running' ? null : now();
      run('UPDATE runs SET status=?, snapshot=?, finishedAt=? WHERE id=?', status, encode(snapshot), finishedAt, id);
      if (finishedAt) {
        run('UPDATE projects SET updatedAt=? WHERE id=(SELECT projectId FROM runs WHERE id=?)', finishedAt, id);
      }
      return insertEvent(id, payload || { type: 'finish', status });
    });
    updates.emit(id, event);
  }

  for (const entry of all("SELECT id,mode,snapshot FROM runs WHERE status = 'running'")) {
    const snapshot = decode(entry.snapshot);
    snapshot.error = '服务在评估期间重新启动。可以使用原需求发起新一轮评估。';
    if (canContinueAudit({ ...snapshot, status: 'interrupted', mode: entry.mode })) {
      snapshot.error = '';
      snapshot.audit.notice = '服务在审计期间重启。可从已保存的草案继续审计。';
    }
    if (snapshot.audit) snapshot.audit.phase = null;
    for (const stage of snapshot.stages) {
      if (stage.status === 'running') stage.status = 'interrupted';
    }
    saveRun(entry.id, 'interrupted', snapshot);
  }

  const projectRow = (id) => one('SELECT * FROM projects WHERE id=?', id);
  const projectView = (entry) => ({ ...entry, useMemory: Boolean(entry.useMemory) });
  const runSummaries = `
    SELECT runs.id, projectId, projects.title, substr(prompt,1,200) AS preview, mode, status, runs.createdAt, finishedAt,
      coalesce(json_extract(snapshot,'$.workflow'),'serial') AS workflow,
      CASE WHEN json_type(snapshot,'$.audit')='object' THEN 1 ELSE 0 END AS strictAudit,
      json_extract(snapshot,'$.report.cost.base') AS cost,
      json_extract(snapshot,'$.report.cost.points') AS points
    FROM runs JOIN projects ON projects.id = runs.projectId
  `;

  return {
    ...references,
    close: () => db.close(),
    config() {
      const stored = one("SELECT value FROM settings WHERE key='config'");
      return stored ? decode(stored.value) : structuredClone(defaults);
    },
    saveConfig: (config) => set('config', config),
    projects: () => all(`
      SELECT projects.id, projects.title, projects.updatedAt, COUNT(runs.id) AS runCount
      FROM projects LEFT JOIN runs ON runs.projectId=projects.id
      GROUP BY projects.id ORDER BY projects.updatedAt DESC, projects.rowid DESC
    `),
    project(id) {
      const row = projectRow(id);
      if (!row) return null;
      const runs = all(`${runSummaries} WHERE projectId=? ORDER BY runs.rowid DESC`, id);
      return { ...projectView(row), runs };
    },
    updateProject(id, values) {
      const row = projectRow(id);
      if (!row) throw new InputError('项目不存在。', 404);
      const project = { ...projectView(row), ...values, updatedAt: now() };
      run('UPDATE projects SET title=?,notes=?,useMemory=?,updatedAt=? WHERE id=?',
        project.title, project.notes, Number(project.useMemory), project.updatedAt, id);
    },
    deleteProject(id) {
      if (one("SELECT 1 FROM runs WHERE projectId=? AND status='running'", id)) {
        throw new InputError('该项目有进行中的评估。', 409);
      }
      if (!run('DELETE FROM projects WHERE id=?', id).changes) throw new InputError('项目不存在。', 404);
    },
    listRuns: () => all(`${runSummaries} ORDER BY runs.rowid DESC`),
    getRun(id) {
      const entry = one('SELECT * FROM runs WHERE id=?', id);
      if (!entry) return null;
      const { snapshot, ...metadata } = entry;
      const attachments = all('SELECT id,name,mime,length(data) AS size FROM attachments WHERE runId=? ORDER BY rowid', id);
      const view = { workflow: 'serial', ...metadata, ...decode(snapshot), attachments, cursor: 0, turns: [] };
      for (const event of eventsAfter(id, 0)) {
        applyTurnEvent(view.turns, event);
        view.cursor = event.seq;
      }
      for (const stage of view.stages) {
        const turn = view.turns.findLast((item) => item.id === stage.id);
        if (turn?.output) stage.output = turn.output;
        if (turn?.structuredOutput) stage.structuredOutput = turn.structuredOutput;
      }
      return view;
    },
    file(runId, id) {
      return one('SELECT name,mime,data FROM attachments WHERE id=? AND runId=?', id, runId);
    },
    beginRun({ projectId, title, prompt, mode, snapshot, attachments }) {
      return transaction(() => {
        const started = now();
        if (projectId && !projectRow(projectId)) throw new InputError('项目不存在。', 404);
        if (projectId && one("SELECT 1 FROM runs WHERE projectId=? AND status='running'", projectId)) {
          throw new InputError('已有一轮评估正在运行，请稍候。', 409);
        }
        if (!projectId) {
          projectId = randomUUID();
          run('INSERT INTO projects(id,title,createdAt,updatedAt) VALUES (?,?,?,?)', projectId, title, started, started);
        } else {
          run('UPDATE projects SET updatedAt=? WHERE id=?', started, projectId);
        }
        const id = randomUUID();
        run("INSERT INTO runs(id,projectId,prompt,mode,status,snapshot,createdAt) VALUES (?,?,?,?,'running',?,?)",
          id, projectId, prompt, mode, encode(snapshot), started);
        for (const file of attachments) {
          run('INSERT INTO attachments VALUES (?,?,?,?,?,?)', file.id, id, file.name, file.mime, encode(file.sections), file.data);
        }
        return { id, projectId, createdAt: started };
      });
    },
    resumeAudit(id) {
      let event;
      const result = transaction(() => {
        const row = one('SELECT id,projectId,mode,status,prompt,snapshot FROM runs WHERE id=?', id);
        if (!row) throw new InputError('评估记录不存在。', 404);
        const snapshot = decode(row.snapshot);
        if (!canContinueAudit({ ...snapshot, mode: row.mode, status: row.status })) {
          throw new InputError('当前记录无法继续审计。', 409);
        }
        if (one("SELECT 1 FROM runs WHERE projectId=? AND status='running'", row.projectId)) {
          throw new InputError('该项目有进行中的评估，请稍候。', 409);
        }
        delete snapshot.error;
        snapshot.audit.notice = '';
        snapshot.audit.phase = null;
        run("UPDATE runs SET status='running',snapshot=?,finishedAt=NULL WHERE id=?", encode(snapshot), id);
        run('UPDATE projects SET updatedAt=? WHERE id=?', now(), row.projectId);
        event = insertEvent(id, { type: 'resume' });
        return { record: { id, projectId: row.projectId }, snapshot, prompt: row.prompt };
      });
      updates.emit(id, event);
      return result;
    },
    saveRun,
    eventsAfter,
    runStatus: (id) => one('SELECT status FROM runs WHERE id=?', id)?.status,
    appendText(id, stageId, text, structured) {
      updates.emit(id, insertEvent(id, { type: 'delta', stageId, text, structured }));
    },
    subscribe(id, listener) {
      updates.on(id, listener);
      return () => updates.off(id, listener);
    },
    history(projectId) {
      return all("SELECT id, createdAt, prompt, mode, snapshot FROM runs WHERE projectId=? AND status='completed' ORDER BY rowid DESC LIMIT 24", projectId)
        .map(({ snapshot, ...row }) => ({ ...row, ...decode(snapshot) }));
    },
    knowledge(activeOnly = false) {
      const filter = activeOnly ? 'WHERE enabled=1' : '';
      return all(`SELECT * FROM knowledge ${filter} ORDER BY rowid`).map((entry) => ({ ...entry, enabled: Boolean(entry.enabled) }));
    },
    knowledgeEntry(id) {
      const row = one('SELECT * FROM knowledge WHERE id=?', id);
      return row ? { ...row, enabled: Boolean(row.enabled) } : null;
    },
    saveKnowledge(id, entry, file) {
      return transaction(() => {
        const values = [entry.title, entry.kind, entry.source, entry.locator, entry.content, Number(entry.enabled), now()];
        if (id) {
          if (!run('UPDATE knowledge SET title=?,kind=?,source=?,locator=?,content=?,enabled=?,updatedAt=? WHERE id=?',
            ...values, id).changes) throw new InputError('资料不存在。', 404);
        } else {
          id = randomUUID();
          run('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)', id, ...values);
        }
        if (file) references.putKnowledgeFile(id, file);
        return id;
      });
    },
    deleteKnowledge(id) {
      transaction(() => {
        references.clearKnowledgeVectors(id);
        if (!run('DELETE FROM knowledge WHERE id=?', id).changes) throw new InputError('资料不存在。', 404);
      });
    },
  };
}
