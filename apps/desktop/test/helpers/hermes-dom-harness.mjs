import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);

/** Bundles the real panel against stubbed IPC and installs a DOM as the test globals. */
export async function createHermesHarness() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-hermes-ui-'));
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  Object.defineProperty(dom.window.document, 'hidden', { value: false, configurable: true });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'NodeFilter', 'Element', 'Node', 'DocumentFragment', 'MutationObserver', 'Event', 'MouseEvent', 'CustomEvent']) {
    Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
  }
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  // Radix Switch observes its hidden form input; JSDOM has no layout observer.
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  dom.window.HTMLElement.prototype.scrollIntoView = function () {};
  dom.window.HTMLElement.prototype.hasPointerCapture = function () { return false; };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // Match the repo's DOM harness: Node MessageChannel keeps React's scheduler
  // alive after unmount, whereas a browser channel belongs to the page lifetime.
  globalThis.MessageChannel = class {
    constructor() {
      this.port1 = { onmessage: null };
      this.port2 = { postMessage: (data) => queueMicrotask(() => this.port1.onmessage?.({ data })) };
    }
  };
  const output = path.join(temp, 'harness.cjs');
  await build({
    stdin: { contents: `import React, {act} from 'react'; import {createRoot} from 'react-dom/client';
      import {HermesPanel} from '@/components/chat-app/hermes/HermesPanel';
      import {ChatApp} from '@/pages/ChatApp';
      export {act}; export function mount(container, wholePage=false) { const root=createRoot(container);
        act(()=>root.render(wholePage ? React.createElement(ChatApp,{onOpenSessionLink:(link)=>globalThis.__openSessionLink?.(link)}) : React.createElement(HermesPanel))); return root; }`,
      loader: 'tsx', resolveDir: desktop },
    outfile: output, bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', logLevel: 'silent',
    loader: { '.svg': 'dataurl', '.png': 'dataurl' },
    plugins: [{ name: 'Hermes DOM boundary', setup(builder) {
      builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'ipc', namespace: 'hermes-stub' }));
      // The transcript has its own tests; here it only has to receive the right messages.
      builder.onResolve({ filter: /^@\/components\/workspace\/WorkspaceConversationDetail$/ }, () => ({ path: 'transcript', namespace: 'hermes-stub' }));
      builder.onResolve({ filter: /^@\/components\/history\/ModelIcon$/ }, () => ({ path: 'model-icon', namespace: 'hermes-stub' }));
      builder.onResolve({ filter: /^@\/locales$/ }, () => ({ path: 'locale', namespace: 'hermes-stub' }));
      builder.onResolve({ filter: /^@\/hooks\/useTauriCommands$/ }, () => ({ path: 'hooks', namespace: 'hermes-stub' }));
      builder.onResolve({ filter: /^@\/lib\/gsapMotion$/ }, () => ({ path: 'motion', namespace: 'hermes-stub' }));
      builder.onResolve({ filter: /^@\/components\/chat-app\/(telegram|wecom|weixin)\// }, (args) => ({ path: args.path.split('/').at(-1), namespace: 'hermes-stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'hermes-stub' }, (args) => {
        if (args.path === 'ipc') return { contents: 'export const invoke=(name,args)=>globalThis.__hermesInvoke(name,args); export class Channel { constructor(){throw new Error("Unexpected streaming IPC in Hermes DOM test")} }', loader: 'js' };
        if (args.path === 'locale') return { contents: `export function useLocale(){return {lang:'en',t:(key,params={})=>globalThis.__hermesTranslate?.(key,params)??({'hermes.platformWecom':'WeCom','hermes.platformFeishu':'Feishu'}[key]??key)+Object.values(params).map(value=>' '+value).join('')}}`, loader: 'js' };
        if (args.path === 'model-icon') return { contents: 'export const ModelIcon=()=>null;', loader: 'js' };
        if (args.path === 'transcript') return { contents: `import React from 'react'; export function WorkspaceConversationDetail({messages,isLoadingMessages}){return React.createElement('div',{'data-transcript':isLoadingMessages?'loading':'ready'},messages.map((m)=>m.content[0].text).join('|'))}`, loader: 'js', resolveDir: desktop };
        if (args.path === 'hooks') return { contents: `const methods={getPlatformCapabilities:async()=>({tmuxSupported:false,tmuxInstalled:false})}; export function useTauriCommands(){return methods}`, loader: 'js' };
        if (args.path === 'motion') return { contents: `export const ccemMotion={};export const clearMotionProps=()=>{};export const getMotionTargets=()=>[];export const gsap={};export const shouldReduceMotion=()=>true;export const useGSAP=()=>{};`, loader: 'js' };
        return { contents: `import React from 'react'; export function ${args.path}(){return React.createElement('div',{'data-legacy-panel':true,'data-legacy-platform':'${args.path}'},'Existing platform')}`, loader: 'js', resolveDir: desktop };
      });
      builder.onResolve({ filter: /^@\// }, async (args) => {
        const base = path.join(desktop, 'src', args.path.slice(2));
        for (const suffix of ['', '.ts', '.tsx', '/index.tsx']) {
          try { if ((await fs.stat(base + suffix)).isFile()) return { path: base + suffix }; } catch {}
        }
        return { errors: [{ text: `Missing source ${args.path}` }] };
      });
    } }],
  });
  return { temp, dom, harness: require(output) };
}
