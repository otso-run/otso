#!/usr/bin/env node
// A stand-in for the otso CLI in tests/api-v1.spec.ts (OTSO_CLI='["node","tests/fake-otso.mjs"]').
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
const [cmd, ...args] = process.argv.slice(2);
// Only ever a throwaway folder: never the real ~/Library/LaunchAgents.
if (!process.env.OTSO_LAUNCH_AGENTS) {
  console.error('✗ Set OTSO_LAUNCH_AGENTS to a temporary folder');
  process.exit(1);
}
const plist = join(process.env.OTSO_LAUNCH_AGENTS, 'run.otso.sync.plist');
if (cmd === 'sync') {
  console.log(`Syncing ${args.length ? args.join(', ') : 'the chosen sources'}`);
  setTimeout(() => { console.log('\x1b[32m✓\x1b[0m notes: 3 new'); process.exit(args.includes('broken') ? 1 : 0); }, 400);
} else if (cmd === 'schedule' && args[0] === 'install') {
  const every = Number(args[args.indexOf('--every') + 1]);
  const sources = args.slice(1).filter((a, i, all) => !a.startsWith('-') && all[i] !== String(every));
  mkdirSync(join(plist, '..'), { recursive: true });
  const strings = ['/usr/bin/bun', '/x/otso.ts', 'sync', ...sources, ...args.filter((a) => a === '--index' || a === '--no-index')];
  const env = ['OTSO_CONFIG_DIR', 'OTSO_DATA_DIR', 'OTSO_SOURCES_DIR'].filter((k) => process.env[k]).map((k) => `<key>${k}</key>\n<string>${process.env[k]}</string>`).join('\n');
  writeFileSync(plist, `<plist><dict><key>EnvironmentVariables</key>\n<dict>\n${env}\n</dict>\n<key>ProgramArguments</key>\n<array>\n${strings.map((s) => `<string>${s}</string>`).join('\n')}\n</array>\n<key>StartInterval</key>\n<integer>${every * 60}</integer></dict></plist>`);
  console.log(`✓ Syncing every ${every} minutes`);
} else if (cmd === 'schedule' && args[0] === 'uninstall') {
  rmSync(plist, { force: true });
  console.log('✓ Scheduled sync removed');
} else {
  console.error('✗ unknown command');
  process.exit(1);
}
