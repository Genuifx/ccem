import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-next-steps-'));
const outfile = path.join(temp, 'next-steps.mjs');
await build({
  entryPoints: [fileURLToPath(new URL('../src/nextStepsQuery.ts', import.meta.url))],
  outfile, bundle: true, platform: 'node', format: 'esm', target: 'node20', logLevel: 'silent',
  plugins: [{
    name: 'mock-sdk',
    setup(build) {
      build.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: 'sdk', namespace: 'test' }));
      build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
        contents: 'export const query = (request) => globalThis.mockNextStepsQuery(request)',
      }));
    },
  }],
});
const { generateNextSteps } = await import(pathToFileURL(outfile).href);
test.after(() => fs.rm(temp, { recursive: true, force: true }));

const command = { context: '用户原话', instructions: 'predict and suggest', working_dir: '/tmp', model: 'small' };

test('blank context short-circuits without a model call', async () => {
  assert.equal(await generateNextSteps({ ...command, context: '  ' }), '');
});

test('one non-persistent tool-free query forwards both fields to the shared parser', async (t) => {
  const output = '{"composerPrompt":"有截图吗","suggestions":[]}';
  const requests = [];
  let closed = false;
  globalThis.mockNextStepsQuery = (request) => {
    requests.push(request);
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'result', subtype: 'success', result: output };
      },
      close() { closed = true; },
    };
  };
  t.after(() => { delete globalThis.mockNextStepsQuery; });
  assert.equal(await generateNextSteps(command), output);
  assert.ok(closed);
  assert.equal(requests.length, 1);
  const { prompt, options } = requests[0];
  assert.equal(prompt, command.context);
  assert.equal(options.systemPrompt, command.instructions);
  assert.equal(options.model, command.model);
  assert.equal(options.persistSession, false);
  assert.equal(options.maxTurns, 1);
  assert.deepEqual(options.tools, []);
  assert.deepEqual(options.settingSources, []);
});

test('timeout closes the query without retrying', async (t) => {
  let closed = 0;
  globalThis.mockNextStepsQuery = () => ({
    async *[Symbol.asyncIterator]() { await new Promise(() => {}); },
    close() { closed++; },
  });
  t.after(() => { delete globalThis.mockNextStepsQuery; });
  await assert.rejects(generateNextSteps(command, 5), /timed out/);
  assert.equal(closed, 1);
});
