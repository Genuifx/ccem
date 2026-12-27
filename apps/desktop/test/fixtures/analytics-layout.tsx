import '../../src/index.css';
import { mockIPC } from '@tauri-apps/api/mocks';

// Reuse the delayed IPC replies of the standalone Recharts fixture.
mockIPC((command, args) => (window as any).__analyticsFixture.invoke(command, args));
void import('./analytics-insights');
