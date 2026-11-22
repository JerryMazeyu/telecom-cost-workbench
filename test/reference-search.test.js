import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openStore } from '../src/server/store.js';
import { createReferences, referenceUpload } from '../src/server/references.js';

test('retains source files and stable page anchors for vector search', async (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const store = openStore(':memory:', {});
  t.after(() => store.close());
  const embed = async (items) => items.map(() => {
    const vector = new Float32Array(384);
    vector[0] = 1;
    return new Uint8Array(vector.buffer);
  });
  const refs = createReferences({ root, store, embed });
  const raw = '合成验收资料。本系统可按工单编号查询装维工单的处理状态。';
  const file = await referenceUpload({ originalname: 'sample.txt', buffer: Buffer.from(raw) });
  const id = store.saveKnowledge(null, { title: '验收材料', kind: '项目知识', source: '', locator: '', content: '', enabled: true }, file);
  const entry = store.knowledgeEntry(id);
  assert.equal((await refs.list(entry))[0].id, file.id);
  const material = await refs.asset(entry, file.id);
  assert.equal(material.data.toString('utf8'), raw);
  for (let i = 0; i < 2; i += 1) assert.equal((await refs.index(material)).chunks, 1);
  const [hit] = await refs.search('查询工单');
  assert.equal(hit.knowledgeId, id);
  assert.equal(hit.materialId, file.id);
  assert.equal(hit.page, 1);
  assert.equal(hit.text, raw);
  assert.equal((await refs.page(material, hit.page)).text, raw);

  const browse = (layer = '') => store.browseKnowledgeIndex({ knowledgeId: id, layer, page: 2 });
  const result = browse('text');
  assert.equal(result.totalChunks, 1);
  assert.equal(result.total, 1);
  assert.equal(result.page, 1);
  assert.equal(result.fragments[0].text, hit.text);
  assert.equal(result.fragments[0].digest, hit.digest);
  assert.equal(result.fragments[0].materialId, hit.materialId);
  assert.equal(browse('ocr').total, 0);

  store.saveKnowledge(id, { ...entry, enabled: false });
  assert.deepEqual(await refs.search('查询工单'), []);
  assert.equal(browse().documents[0].enabled, 0);
  store.deleteKnowledge(id);
  assert.equal(store.indexedChunkCount(id), 0);
  assert.deepEqual(browse().fragments, []);
});
