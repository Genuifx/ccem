// A timeout on the test driver alone leaves its worker processes running.
// Bound the whole group on POSIX, including external memory outside V8's heap.
import { execFileSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const posix = process.platform !== 'win32';
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];

export function groupRssKiB(pgid, rows) {
  let total = 0;
  for (const row of rows.trim().split('\n')) {
    const [group, rss] = row.trim().split(/\s+/).map(Number);
    if (group === pgid) total += rss;
  }
  if (!Number.isFinite(total)) throw new Error('Invalid process memory sample');
  return total;
}

function sample() {
  return execFileSync('ps', ['-A', '-o', 'pgid=', '-o', 'rss='], {
    encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export async function runNode(args, { maxKiB = 2 * 1024 * 1024, timeoutMs = 20 * 60_000 } = {}) {
  // Fail before dispatching any tests if process inspection is unavailable.
  if (posix) sample();
  const child = spawn(process.execPath, args, { detached: posix, stdio: 'inherit' });
  if (!child.pid) return new Promise((_, reject) => child.once('error', reject));
  const pgid = child.pid;
  let failure;
  let peakKiB = 0;
  let terminated = false;
  function endGroup() {
    if (terminated) return;
    try {
      if (posix) {
        // macOS can report EPERM for an empty group awaiting reaping.
        // Never signal an already exhausted group or send the signal twice.
        if ((child.exitCode !== null || child.signalCode !== null) && !groupRssKiB(pgid, sample())) return;
        process.kill(-pgid, 'SIGKILL');
      } else if (child.exitCode === null && child.signalCode === null) {
        execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000 });
      }
      terminated = true;
    } catch (error) {
      if (error.code === 'ESRCH') return;
      if (posix && error.code === 'EPERM' && !groupRssKiB(pgid, sample())) return;
      throw error;
    }
  }
  function stop(reason) {
    failure ??= new Error('Stopped test run: ' + reason);
    console.error(failure.message);
    endGroup();
  }
  const onSignal = () => stop('interrupted');
  for (const signal of signals) process.once(signal, onSignal);
  process.once('exit', endGroup);
  const deadline = setTimeout(() => stop('wall time limit exceeded'), timeoutMs);
  const monitor = posix && setInterval(() => {
    try {
      const rss = groupRssKiB(pgid, sample());
      peakKiB = Math.max(peakKiB, rss);
      if (rss > maxKiB) stop(`group RSS ${rss} KiB exceeded ${maxKiB} KiB`);
    } catch (error) {
      stop('cannot monitor test processes: ' + error.message);
    }
  }, 250);
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    if (failure) throw failure;
    return code ?? 1;
  } finally {
    clearInterval(monitor);
    clearTimeout(deadline);
    for (const signal of signals) process.off(signal, onSignal);
    process.off('exit', endGroup);
    // A worker can outlive even a *successful* driver.
    endGroup();
    if (process.env.CI && peakKiB) console.log(`Test group peak RSS sampled at ${Math.ceil(peakKiB / 1024)} MiB`);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const files = process.argv.slice(2);
  // The browser process also compiles the UI with Vite. Give that one
  // worker more heap within the same total group budget.
  const browser = files.length > 0 && files.every(file => file.endsWith('.browser.mjs'));
  process.exitCode = await runNode([
    browser ? '--max-old-space-size=1536' : '--max-old-space-size=640',
    '--test', '--test-concurrency=1', '--test-timeout=90000',
    ...files,
  ]);
}
