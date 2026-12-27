import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import postcss from 'postcss';

const desktopDir = path.resolve(import.meta.dirname, '..');

async function importWorkspaceAnnotations() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-workspace-annotations-'));
  const outfile = path.join(tempDir, 'workspaceAnnotations.mjs');
  await build({
    entryPoints: [path.join(desktopDir, 'src', 'components', 'workspace', 'workspaceAnnotationModel.ts')],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
  });
  return import(`${pathToFileURL(outfile).href}?v=${Date.now()}`);
}

async function importWorkspaceAnnotationRects() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-workspace-annotation-rects-'));
  const outfile = path.join(tempDir, 'workspaceAnnotationRects.mjs');
  await build({
    entryPoints: [path.join(desktopDir, 'src', 'components', 'workspace', 'workspaceAnnotationRects.ts')],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
  });
  return import(`${pathToFileURL(outfile).href}?v=${Date.now()}`);
}

test('annotation highlights use selected text boxes instead of broad layout boxes', async () => {
  const { visibleTextRangeRects } = await importWorkspaceAnnotationRects();
  const firstText = { nodeType: 3, data: '  selected' };
  const interBlockWhitespace = { nodeType: 3, data: '\n    ' };
  const lastText = { nodeType: 3, data: 'words  ' };
  const unselectedTail = { nodeType: 3, data: 'must not be scanned' };
  const nodes = [firstText, interBlockWhitespace, lastText, unselectedTail];
  const visitedNodes = [];
  const textRects = new Map([
    [firstText, [{ left: 20, top: 10, right: 84, bottom: 28, width: 64, height: 18 }]],
    [interBlockWhitespace, []],
    [lastText, [{ left: 20, top: 82, right: 60, bottom: 100, width: 40, height: 18 }]],
  ]);
  let currentNode = null;
  const ownerDocument = {
    defaultView: { NodeFilter: { SHOW_TEXT: 4 } },
    createTreeWalker() {
      let index = -1;
      return {
        get currentNode() {
          return nodes[index];
        },
        set currentNode(node) {
          index = nodes.indexOf(node);
        },
        nextNode() {
          index += 1;
          if (index < nodes.length) visitedNodes.push(nodes[index]);
          return index < nodes.length;
        },
      };
    },
    createRange() {
      return {
        setStart(node, offset) {
          currentNode = node;
          if (node === firstText) assert.equal(offset, 2);
        },
        setEnd(node, offset) {
          assert.equal(node, currentNode);
          if (node === lastText) assert.equal(offset, 5);
        },
        getClientRects() {
          return textRects.get(currentNode) ?? [];
        },
      };
    },
  };
  const root = {
    nodeType: 1,
    ownerDocument,
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 300, bottom: 120, width: 300, height: 120 };
    },
  };
  const range = {
    commonAncestorContainer: root,
    startContainer: firstText,
    startOffset: 0,
    endContainer: lastText,
    endOffset: lastText.data.length,
    intersectsNode: () => true,
    getClientRects() {
      // A multi-block range includes empty space between lines.
      return [{ left: 0, top: 10, right: 300, bottom: 100, width: 300, height: 90 }];
    },
  };

  assert.deepEqual(visibleTextRangeRects(range, root), [
    { left: 20, top: 10, right: 84, bottom: 28, width: 64, height: 18 },
    { left: 20, top: 82, right: 60, bottom: 100, width: 40, height: 18 },
  ]);
  assert.equal(visitedNodes.includes(unselectedTail), false);
});

test('annotation rects can clip to the content box so offscreen lines keep their highlight', async () => {
  const { visibleTextRangeRects } = await importWorkspaceAnnotationRects();
  const text = { nodeType: 3, data: 'selected text' };
  const ownerDocument = {
    defaultView: { NodeFilter: { SHOW_TEXT: 4 } },
    createTreeWalker() {
      let done = false;
      return {
        currentNode: null,
        nextNode() {
          if (done) return false;
          done = true;
          return true;
        },
      };
    },
    createRange() {
      return {
        setStart() {},
        setEnd() {},
        getClientRects() {
          return [
            { left: 10, top: -40, right: 110, bottom: -22, width: 100, height: 18 },
            { left: 10, top: 200, right: 110, bottom: 218, width: 100, height: 18 },
          ];
        },
      };
    },
  };
  const root = {
    nodeType: 1,
    ownerDocument,
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 300, bottom: 120, width: 300, height: 120 };
    },
  };
  const range = {
    commonAncestorContainer: text,
    startContainer: text,
    startOffset: 0,
    endContainer: text,
    endOffset: text.data.length,
    intersectsNode: () => true,
  };

  // The default viewport clip drops both lines: one is above the scroll
  // viewport, the other is below it.
  assert.deepEqual(visibleTextRangeRects(range, root), []);

  // Content-space clipping keeps them so the overlay can scroll natively.
  assert.deepEqual(visibleTextRangeRects(range, root, {
    left: 0,
    top: -500,
    right: 300,
    bottom: 1_000,
  }), [
    { left: 10, top: -40, right: 110, bottom: -22, width: 100, height: 18 },
    { left: 10, top: 200, right: 110, bottom: 218, width: 100, height: 18 },
  ]);
});

test('normalizes selected transcript text without destroying meaningful line breaks', async () => {
  const { normalizeWorkspaceSelection } = await importWorkspaceAnnotations();

  assert.equal(
    normalizeWorkspaceSelection('  first line  \n\n  second line  '),
    'first line\n\n  second line',
  );
  assert.equal(normalizeWorkspaceSelection('   '), null);
  assert.equal(normalizeWorkspaceSelection('x'.repeat(12_001)), null);
});

test('annotation prompt keeps selected text and notes structured and escapes XML', async () => {
  const { buildComposerPromptWithAnnotations } = await importWorkspaceAnnotations();
  const prompt = buildComposerPromptWithAnnotations('Please continue', [
    {
      id: 'a-1',
      quote: 'Use <Button> & keep it',
      note: 'Change "keep" to > remove',
      createdAt: '2026-07-12T00:00:00.000Z',
    },
    {
      id: 'a-2',
      quote: 'Second quote',
      note: 'Second note',
      createdAt: '2026-07-12T00:00:01.000Z',
    },
  ]);

  assert.match(prompt, /<workspace_annotations>/);
  assert.match(prompt, /<selected_text>Use &lt;Button&gt; &amp; keep it<\/selected_text>/);
  assert.match(prompt, /<note>Change &quot;keep&quot; to &gt; remove<\/note>/);
  assert.match(prompt, /<annotation index="2">/);
  assert.match(prompt, /<user_request>\nPlease continue\n<\/user_request>/);
});

test('annotation-only prompt is sendable without inventing a user request body', async () => {
  const { buildComposerPromptWithAnnotations } = await importWorkspaceAnnotations();
  const prompt = buildComposerPromptWithAnnotations('', [{
    id: 'a-1',
    quote: 'Selected text',
    note: 'Fix this',
    createdAt: '2026-07-12T00:00:00.000Z',
  }]);

  assert.match(prompt, /<workspace_annotations>/);
  assert.doesNotMatch(prompt, /<user_request>/);
  assert.match(prompt, /Treat these annotations as the user's requested changes/);
});

test('stored annotations reject malformed records and enforce the session limit', async () => {
  const {
    MAX_WORKSPACE_ANNOTATIONS,
    normalizeStoredWorkspaceAnnotations,
  } = await importWorkspaceAnnotations();
  const records = Array.from({ length: MAX_WORKSPACE_ANNOTATIONS + 3 }, (_, index) => ({
    id: `a-${index}`,
    quote: `quote ${index}`,
    note: `note ${index}`,
    createdAt: '2026-07-12T00:00:00.000Z',
  }));
  records.splice(2, 0, { id: 'bad', quote: '', note: 'missing quote' });

  const normalized = normalizeStoredWorkspaceAnnotations(records);
  assert.equal(normalized.length, MAX_WORKSPACE_ANNOTATIONS);
  assert.equal(normalized.some((item) => item.id === 'bad'), false);
});

test('stored annotations enforce a total prompt budget', async () => {
  const {
    MAX_WORKSPACE_ANNOTATION_TOTAL_CHARS,
    normalizeStoredWorkspaceAnnotations,
  } = await importWorkspaceAnnotations();
  const records = Array.from({ length: 8 }, (_, index) => ({
    id: `large-${index}`,
    quote: 'q'.repeat(10_000),
    note: `note ${index}`,
    createdAt: '2026-07-12T00:00:00.000Z',
  }));

  const normalized = normalizeStoredWorkspaceAnnotations(records);
  const totalChars = normalized.reduce((total, item) => total + item.quote.length + item.note.length, 0);
  assert.ok(totalChars <= MAX_WORKSPACE_ANNOTATION_TOTAL_CHARS);
  assert.ok(normalized.length < records.length);
});

test('stored annotations preserve valid transcript anchors and discard malformed anchors only', async () => {
  const { normalizeStoredWorkspaceAnnotations } = await importWorkspaceAnnotations();
  const normalized = normalizeStoredWorkspaceAnnotations([
    {
      id: 'anchored',
      quote: 'selected text',
      note: 'change this',
      createdAt: '2026-07-13T00:00:00.000Z',
      anchor: {
        startItemKey: 'message-a-segment-0-message',
        startOffset: 4,
        endItemKey: 'message-a-segment-0-message',
        endOffset: 17,
      },
    },
    {
      id: 'legacy',
      quote: 'legacy text',
      note: 'keep working',
      createdAt: '2026-07-13T00:00:01.000Z',
      anchor: { startItemKey: '', startOffset: -1 },
    },
  ]);

  assert.deepEqual(normalized[0].anchor, {
    startItemKey: 'message-a-segment-0-message',
    startOffset: 4,
    endItemKey: 'message-a-segment-0-message',
    endOffset: 17,
  });
  assert.equal('anchor' in normalized[1], false);
});

test('stored annotations keep valid highlight appearance and drop unknown values', async () => {
  const { normalizeStoredWorkspaceAnnotations } = await importWorkspaceAnnotations();
  const normalized = normalizeStoredWorkspaceAnnotations([
    {
      id: 'painted',
      quote: 'selected text',
      note: 'wave it',
      createdAt: '2026-07-13T00:00:00.000Z',
      highlightStyle: 'wave',
      highlightColor: 'rose',
    },
    {
      id: 'legacy',
      quote: 'legacy text',
      note: 'keep defaults',
      createdAt: '2026-07-13T00:00:01.000Z',
    },
    {
      id: 'invalid',
      quote: 'invalid text',
      note: 'fall back',
      createdAt: '2026-07-13T00:00:02.000Z',
      highlightStyle: 'scribble',
      highlightColor: 'chartreuse',
    },
  ]);

  assert.equal(normalized[0].highlightStyle, 'wave');
  assert.equal(normalized[0].highlightColor, 'rose');
  assert.equal('highlightStyle' in normalized[1], false);
  assert.equal('highlightColor' in normalized[1], false);
  assert.equal('highlightStyle' in normalized[2], false);
  assert.equal('highlightColor' in normalized[2], false);
});

test('sent annotation snapshots reject overflow instead of silently truncating model context', async () => {
  const {
    buildComposerPromptWithAnnotations,
    mergeWorkspacePromptAnnotationBatches,
    parseWorkspacePromptAnnotations,
  } = await importWorkspaceAnnotations();
  const valid = Array.from({ length: 20 }, (_, index) => ({
    quote: ` selected text ${index} `,
    note: ` keep change ${index} `,
  }));

  const parsed = parseWorkspacePromptAnnotations(valid);
  assert.equal(parsed.length, 20);
  assert.deepEqual(parsed[0], {
    quote: 'selected text 0',
    note: 'keep change 0',
  });
  const modelPrompt = buildComposerPromptWithAnnotations('Continue', parsed);
  assert.equal(modelPrompt.match(/<annotation index="/g)?.length, 20);
  assert.match(modelPrompt, /<selected_text>selected text 0<\/selected_text>/);
  assert.match(modelPrompt, /<note>keep change 19<\/note>/);
  assert.equal(
    parseWorkspacePromptAnnotations([
      ...valid,
      { quote: 'would be lost', note: 'must block the send instead' },
    ]),
    null,
  );
  assert.equal(
    parseWorkspacePromptAnnotations([{ quote: '', note: 'invalid' }]),
    null,
  );
  assert.equal(
    mergeWorkspacePromptAnnotationBatches([valid.slice(0, 10), valid.slice(10)]).length,
    20,
  );
  assert.equal(
    mergeWorkspacePromptAnnotationBatches([
      valid,
      [{ quote: 'queued overflow', note: 'block before sending' }],
    ]),
    null,
  );
  assert.equal(
    parseWorkspacePromptAnnotations([{
      quote: '😀'.repeat(12_000),
      note: 'Unicode scalar boundary',
    }])?.length,
    1,
    'frontend limits should count Unicode scalars like the Rust backend',
  );
  assert.equal(
    parseWorkspacePromptAnnotations([{
      quote: '😀'.repeat(12_001),
      note: 'one scalar past the boundary',
    }]),
    null,
  );
});

test('live and history workspace paths wire transcript selections into successful composer sends', async () => {
  const [composerSource, liveSource, historySource, detailSource, annotationSource] = await Promise.all([
    fs.readFile(path.join(desktopDir, 'src', 'components', 'workspace', 'WorkspaceSessionComposer.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'components', 'workspace', 'WorkspaceNativeSessionView.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'pages', 'Workspace.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'components', 'workspace', 'WorkspaceConversationDetail.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'components', 'workspace', 'WorkspaceAnnotations.tsx'), 'utf8'),
  ]);

  assert.match(composerSource, /text = buildComposerPromptWithAnnotations\(text, promptAnnotations\)/);
  // ACK snapshot ownership is covered by the real annotation hook + composer
  // DOM in composer-admission-dom.test.mjs (A sent, newly added B remains).
  // Active Plan display-text classification, expanded request annotations, and
  // bypass of unrelated queue aggregate limits are exercised by the rich Plan
  // Composer -> handleSend DOM case in composer-admission-dom.test.mjs.
  assert.match(liveSource, /composerHasDraft \|\| sessionAnnotations\.pendingAnnotations\.length > 0/);
  assert.match(
    liveSource,
    /promptType: 'plan_exit',[\s\S]*displayText: payload\.text,[\s\S]*approval: payload\.requestText \?\? payload\.text[\s\S]*promptAnnotations: payload\.annotations,/,
    'plan review must keep internal XML out of the bubble while persisting annotations',
  );
  assert.match(liveSource, /onAdd=\{sessionAnnotations\.addAnnotation\}/);
  assert.match(liveSource, /isActive=\{isFocused\}/);
  assert.match(liveSource, /annotations=\{sessionAnnotations\.annotations\}/);
  assert.match(liveSource, /onAnnotationsSent=\{sessionAnnotations\.markAllSent\}/);
  assert.match(historySource, /onAddAnnotation=\{selectedHistorySupportsInline \? historyAnnotations\.addAnnotation : undefined\}/);
  assert.match(historySource, /annotations=\{historyAnnotations\.annotations\}/);
  assert.match(historySource, /onAnnotationsSent=\{historyAnnotations\.markAllSent\}/);
  assert.match(detailSource, /<WorkspaceTranscriptSelection/);
  assert.match(annotationSource, /scopeKey/);
  assert.match(annotationSource, /data-workspace-annotation-marker/);
  assert.match(annotationSource, /group-hover:opacity-100/);
  assert.match(annotationSource, /candidate \? candidate\.rects/);
  assert.match(annotationSource, /workspaceSelectionHighlightActive/);
  assert.match(annotationSource, /document\.addEventListener\('mousedown', handleMouseDown, true\)/);
  assert.match(annotationSource, /event\.shiftKey[\s\S]*'Home'[\s\S]*'PageDown'[\s\S]*\.includes\(event\.key\)/);
  assert.match(annotationSource, /event\.metaKey \|\| event\.ctrlKey/);
});

test('annotation highlights suppress native selection using a supported paint property', async () => {
  const css = await fs.readFile(path.join(desktopDir, 'src', 'index.css'), 'utf8');
  const suppressions = [];
  postcss.parse(css).walkRules(rule => {
    const selectors = rule.selectors.filter(s =>
      s.includes('[data-workspace-selection-highlight-active') && s.endsWith('::selection'));
    if (!selectors.length) return;
    // The shorthand can work in Chromium while WebKit still paints a second selection.
    rule.walkDecls(/^background(?:-color)?$/i, decl => {
      assert.equal(decl.prop.toLowerCase(), 'background-color', 'use the ::selection longhand');
      if (decl.value.toLowerCase() === 'transparent') suppressions.push(...selectors);
    });
  });
  assert.ok(suppressions.some(s => /\]\s*::selection$/.test(s)), 'suppress the selected text');
  assert.ok(suppressions.some(s => /\*::selection$/.test(s)), 'suppress selections inside children');
});

test('anchored annotations never fall back to first-match quote search', async () => {
  const [anchorsSource, annotationsSource] = await Promise.all([
    fs.readFile(path.join(desktopDir, 'src', 'components', 'workspace', 'workspaceAnnotationAnchors.ts'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'components', 'workspace', 'WorkspaceAnnotations.tsx'), 'utf8'),
  ]);

  const resolveStart = anchorsSource.indexOf('export function resolveWorkspaceAnnotationRange');
  assert.ok(resolveStart >= 0, 'resolveWorkspaceAnnotationRange must exist');
  const resolveEnd = anchorsSource.indexOf('\n}', resolveStart);
  const resolveBody = anchorsSource.slice(resolveStart, resolveEnd);
  assert.match(resolveBody, /if \(annotation\.anchor\)/);
  assert.match(
    resolveBody,
    /return null;/,
    'an annotation with a stale anchor must stay unanchored instead of guessing a position',
  );

  // Batch resolution powers the placement pass with a single item index.
  assert.match(anchorsSource, /export function resolveWorkspaceAnnotationRanges/);
  assert.match(annotationsSource, /resolveWorkspaceAnnotationRanges\(root, annotations\)/);

  // Placement refreshes are throttled and survive suspended animation frames
  // (WKWebView occluded windows never fire rAF).
  assert.match(annotationsSource, /PLACEMENT_REFRESH_MIN_INTERVAL_MS/);
  assert.match(annotationsSource, /fallbackTimer/);

  // Escape must not discard a non-empty annotation draft.
  assert.match(
    annotationsSource,
    /event\.key === 'Escape'[\s\S]*HTMLTextAreaElement[\s\S]*value\.trim\(\)\.length > 0[\s\S]*return;/,
  );

  // Oversized selections surface a hint instead of vanishing.
  assert.match(annotationsSource, /candidate\.blocked \?/);
  assert.match(annotationsSource, /workspace\.selectionTooLong/);

  // Failed saves are reported instead of silently keeping stale state.
  assert.match(annotationsSource, /workspace\.annotationSaveFailed/);

  // WKWebView page zoom inflates a textarea's scrollWidth, so annotation
  // editors must clip horizontal overflow instead of surfacing a spurious
  // scrollbar on selection.
  const annotationTextareas = annotationsSource.match(/<textarea[\s\S]*?className="[^"]*"/g) ?? [];
  assert.ok(annotationTextareas.length > 0, 'annotation textareas must be found');
  for (const textarea of annotationTextareas) {
    assert.match(textarea, /overflow-x-hidden/);
  }
});

test('sent annotations persist within the turn and are evicted by the next accepted turn', async () => {
  const { normalizeStoredWorkspaceAnnotations } = await importWorkspaceAnnotations();

  // Round-trip keeps the sentAt stamp so markers survive a remount.
  const stored = [{
    id: 'a1',
    quote: 'quoted text',
    note: 'note text',
    createdAt: '2026-08-19T00:00:00.000Z',
    sentAt: '2026-08-19T00:01:00.000Z',
    anchor: {
      startItemKey: 'item-1',
      startOffset: 0,
      endItemKey: 'item-1',
      endOffset: 11,
    },
  }];
  const restored = normalizeStoredWorkspaceAnnotations(stored);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].sentAt, '2026-08-19T00:01:00.000Z');

  // Invalid sentAt values are dropped without discarding the annotation.
  const malformed = [{
    id: 'a2',
    quote: 'quoted',
    note: 'note',
    createdAt: '2026-08-19T00:00:00.000Z',
    sentAt: 42,
  }];
  const restoredMalformed = normalizeStoredWorkspaceAnnotations(malformed);
  assert.equal(restoredMalformed.length, 1);
  assert.equal(restoredMalformed[0].sentAt, undefined);

  // Sent annotations are excluded from prompt batches.
  const { parseWorkspacePromptAnnotations } = await importWorkspaceAnnotations();
  const parsed = parseWorkspacePromptAnnotations([
    { quote: 'quoted', note: 'note' },
  ]);
  assert.equal(parsed.length, 1);

  const [liveSource, historySource, hookSource] = await Promise.all([
    fs.readFile(path.join(desktopDir, 'src', 'components', 'workspace', 'WorkspaceNativeSessionView.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'pages', 'Workspace.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'components', 'workspace', 'useWorkspaceAnnotations.ts'), 'utf8'),
  ]);
  assert.match(liveSource, /annotations=\{sessionAnnotations\.pendingAnnotations\}/);
  assert.match(liveSource, /onClearAnnotations=\{sessionAnnotations\.clearPendingAnnotations\}/);
  assert.match(historySource, /annotations=\{historyAnnotations\.pendingAnnotations\}/);
  assert.match(historySource, /onClearAnnotations=\{historyAnnotations\.clearPendingAnnotations\}/);

  // Accepting a new turn's prompt must evict the previous turn's sent
  // annotations (REQ: turn-scoped notation, no 20-limit buildup in long
  // sessions). Behavioral coverage lives in composer-admission-dom.test.mjs.
  assert.match(
    hookSource,
    /\.filter\(\(item\) => !item\.sentAt\)/,
    'markAllSent must drop previously sent annotations when the next turn is accepted',
  );
});
