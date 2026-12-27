// Use the real production tree, public advisory APIs and the CI high/critical decision.
import { execFileSync } from 'node:child_process';
import {
  PNPM_PRODUCTION_LIST_ARGS, parsePnpmProductionList, buildProductionDependencyIndex,
  auditProductionDependenciesWithFallback, evaluateAuditReport,
} from '../check-prod-audit.mjs';
import { loadExpectedWorkspacePaths } from '../prod-audit-workspaces.mjs';

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw new Error('Only run this comparison on hosted Actions runners');
}
const [cwd, ...names] = process.argv.slice(2);
const list = execFileSync('pnpm', PNPM_PRODUCTION_LIST_ARGS, {
  cwd, encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024,
  env: { PATH: process.env.PATH, HOME: process.env.HOME, CI: 'true',
    npm_config_manage_package_manager_versions: 'false', npm_config_ignore_scripts: 'true' },
});
const index = buildProductionDependencyIndex(
  parsePnpmProductionList(list), cwd, await loadExpectedWorkspacePaths(cwd),
);
// Isolate the dependency that changed so later advisories in unrelated packages cannot score.
const packages = new Map(names.map(name => [name, index.get(name)]));
for (const [name, versions] of packages) {
  if (!versions?.size) throw new Error('Not in production tree: ' + name);
}
const report = await auditProductionDependenciesWithFallback(packages);
const blocking = report.advisories.filter(a => ['high', 'critical'].includes(a.severity));
const failures = evaluateAuditReport(report, []);
console.log(JSON.stringify({
  versions: Object.fromEntries([...packages].map(([k, v]) => [k, [...v.keys()]])),
  blocked: blocking.map(a => [a.module_name, a.github_advisory_id ?? a.id]),
}));
if (failures.length) process.exitCode = 1;
