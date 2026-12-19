import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import path from 'node:path';

const result = await build({
  entryPoints: [path.resolve(import.meta.dirname, '../src/components/workspace/sharedMemory.ts')],
  format: 'esm', bundle: true, write: false, platform: 'node',
});
const { recall, reference } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
const memory = (id, kind, text, enabled = true) => ({ id, revision: 3, kind, text, enabled, updatedAt: 0 });

test('fresh workspace prompt ranks matched lessons and excludes paused or unrelated notes', () => {
  const notes = [
    memory(1, 'preference', '请使用中文'),
    memory(2, 'project', 'pnpm build'),
    memory(3, 'experience', '部署时先核对服务版本'),
    memory(4, 'experience', 'SQLite WAL'),
    memory(5, 'task', '部署', false),
  ];
  assert.deepEqual(recall(notes, '检查部署流程').map(reference), [3,1,2].map(id => ({ id, revision: 3 })));
  assert.deepEqual(recall(notes, 'inspect sqlite').map(m => m.id), [4,1,2]);
  assert.deepEqual(recall(notes, '  /ccem-cron 部署'), []);
});

test('prompt selection is bounded, stable and only sends id and revision', () => {
  const notes = Array.from({length: 12}, (_, id) => memory(id, 'task', '内容 ' + id));
  assert.deepEqual(recall(notes, 'hi').map(reference), notes.slice(0,6).map(({id}) => ({ id, revision: 3 })));
  assert.deepEqual(recall([], 'hi'), []);
});
