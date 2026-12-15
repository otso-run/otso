#!/usr/bin/env bun

import { program } from 'commander';

// A bare `otso` in a terminal opens the app; every command is under --help.
if (process.argv.length <= 2 && process.stdin.isTTY && process.stdout.isTTY) {
  await (await import('../src/commands/cli.js')).appCommand();
  process.exit(process.exitCode ?? 0);
}

program
  .name('otso')
  .description('Otso - Own your digital trails')
  .version('0.1.0')
  .addHelpText(
    'after',
    `
Run otso with no arguments to open the app (sources, sync, import, status, settings).

Typical flow:
  otso sources                     list what can be imported and how
  otso auth arena                  connect an API source (token saved to ~/.otso/config)
  otso sync arena                  fetch new data (safe to repeat; run it on a schedule)
  otso ingest spotify ~/Downloads/my_spotify_data.zip
  otso ingest apple-music ~/Downloads/Apple\\ Media\\ Services*.zip
  otso sync safari                 read a local macOS database
  otso index                       rebuild the search index from data/sources
  otso schedule install --every 60 sync every hour from this Mac (launchd)
  otso config sources              choose what a bare otso sync runs on this Mac
  otso status                      what's connected and how much is stored
  otso archive foursquare          stop syncing a source you no longer use (its data stays)
  otso pair                        connect the Otso app on your phone to search on this Mac
  otso search sourdough            search your archive; otso day 2019-07-04 for one day
  otso mcp token                   connect Claude or another AI client to your archive
  otso pair --open                 connect the Otso app on this Mac
  otso log                         recent runs, and slow or failing sources`
  );

program
  .command('import')
  .description('Guided setup in the terminal UI')
  .option('-r, --resume', 'Resume previous session')
  .option('-s, --source <name>', 'Import specific source only')
  .option('-c, --config <path>', 'Path to sources.toml', 'data/config/sources.toml')
  .action(async (options) => {
    const { runImport } = await import('../src/commands/import/index.js');
    await runImport(options);
  });

program
  .command('sources')
  .description('List supported sources and how each is imported')
  .action(async () => (await import('../src/commands/cli.js')).sourcesCommand());

program
  .command('status')
  .description('Show which sources are connected and how much data each holds')
  .action(async () => (await import('../src/commands/cli.js')).statusCommand());

program
  .command('auth <source>')
  .description('Connect an API source and save its token (verified first)')
  .option('--logout', 'Remove saved credentials for this source')
  .option('--no-open', "Don't open the setup page in a browser")
  .action(async (source, opts) => (await import('../src/commands/cli.js')).authCommand(source, opts));

program
  .command('sync [sources...]')
  .description('Fetch new data from API and local sources (with no names: the ones chosen in otso config sources)')
  .option('--full', 'Ignore saved cursors and re-fetch everything')
  .option('-i, --index', 'Run the indexer afterwards (the default, unless index-after-sync is off)')
  .option('--no-index', "Don't run the indexer afterwards")
  .action(async (sources, opts) => (await import('../src/commands/cli.js')).syncCommand(sources, opts));

program
  .command('ingest <source> [files...]')
  .description('Process a downloaded export (zip, folder, json or csv); without a file, shows how to get one')
  .option('-i, --index', 'Run the indexer afterwards')
  .action(async (source, files, opts) => (await import('../src/commands/cli.js')).ingestCommand(source, files, opts));

program
  .command('watch <source>')
  .description('Keep a source current as it changes (atproto: follows your commits on Jetstream)')
  .option('--interval <seconds>', 'How often to write what arrived', '60')
  .action(async (source, opts) => {
    try {
      await (await import('../src/commands/watch.js')).watchCommand(source, opts);
      process.exit(0);
    } catch (err) {
      console.error(`\n✗ ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  });

program
  .command('scrobble <source>')
  .description('Opt-in: send plays Last.fm is missing (apple-music) to Last.fm; a dry run unless --send')
  .option('--csv <path>', 'Also write the missing plays to a CSV')
  .option('--send', 'Scrobble the recent ones (asks first; Last.fm ignores old timestamps)')
  .option('--max-age-days <days>', 'With --send: only plays newer than this', '14')
  .option('-y, --yes', "With --send: don't ask for confirmation")
  .action(async (source, opts) => {
    try {
      await (await import('../src/commands/scrobble.js')).scrobbleCommand(source, opts);
    } catch (err) {
      console.error(`\n✗ ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  });

program
  .command('index')
  .description('Build the event store and search index from data/sources with otso-indexer')
  .option('-s, --source <name>', 'Index one sources.toml entry only')
  .option('--fixtures', 'Index data/fixtures (mock data) instead')
  .option('--fresh', 'Move the current index aside and rebuild it from scratch')
  .option('--if-changed', 'Only index when a sync on any Mac has left changes since the last index')
  .option('-q, --quiet', 'With --if-changed, print nothing when there is nothing to do')
  .action(async (opts) => (await import('../src/commands/cli.js')).indexCommand(opts));

program
  .command('log')
  .description('Show recent sync and index runs, and which sources are slow or failing')
  .option('-n, --limit <runs>', 'How many runs to show', '10')
  .option('-s, --source <name>', 'One source only')
  .option('--kind <kind>', 'sync or index')
  .option('--json', 'Print the log entries as JSON lines')
  .action(async (opts) => (await import('../src/commands/log.js')).logCommand(opts));

program
  .command('config [action] [key] [value]')
  .description(
    'Show where otso keeps data, or: config sources (choose what a bare sync runs) | config set data-dir|sources-dir|indexer|device|index-after-sync <value> | config unset <key>'
  )
  .option('--on <sources>', 'config sources: always sync these on this Mac (comma-separated)')
  .option('--off <sources>', 'config sources: never sync these on this Mac')
  .option('--auto <sources>', 'config sources: back to the automatic rule')
  .option('--list', 'config sources: print the list instead of opening the panel')
  .action(async (action, key, value, opts) => (await import('../src/commands/cli.js')).configCommand(action, key, value, opts));

program
  .command('migrate <from>')
  .description('Import credentials from another tool; "chronicle" reads ~/.config/chronicle/etl (values are never printed)')
  .option('--dir <path>', 'chronicle-etl config folder', '~/.config/chronicle/etl')
  .option('--no-verify', 'Save without checking each token with its service')
  .option('--overwrite', 'Replace credentials otso already has')
  .action(async (from, opts) => (await import('../src/commands/cli.js')).migrateCommand(from, opts));

program
  .command('adopt <from>')
  .description('Bring an existing archive into sources-dir with otso ids, so syncs continue from it (the archive is read-only)')
  .requiredOption('--archive <path>', 'Chronicle data folder (the one holding <source>/chronicle/chronicle.db)')
  .option('--only <sources>', 'Comma-separated list, e.g. pinboard,lastfm')
  .action(async (from, opts) => (await import('../src/commands/cli.js')).adoptCommand(from, opts));

program
  .command('schedule [action] [sources...]')
  .description(
    'Sync on a timer with a launchd agent: schedule install [sources...] | uninstall | status; on the Mac that indexes, install-watch | uninstall-watch re-indexes when another Mac syncs'
  )
  .option('--every <minutes>', 'How often to sync', '60')
  .option('-i, --index', 'Always run the indexer after each sync')
  .option('--no-index', 'Never run the indexer after each sync (otherwise index-after-sync decides)')
  .option('--dry-run', 'Print the launchd plist instead of installing it')
  .action(async (action, sources, opts) => {
    try {
      await (await import('../src/commands/schedule.js')).scheduleCommand(action, sources, opts);
    } catch (err) {
      console.error(`\n✗ ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  });

program
  .command('archive [sources...]')
  .description("Mark sources you no longer use: their data stays searchable, but sync skips them. With no names, lists them")
  .action(async (sources) => (await import('../src/commands/cli.js')).archiveCommand(sources));

program
  .command('unarchive <sources...>')
  .description('Sync archived sources again')
  .action(async (sources) => (await import('../src/commands/cli.js')).unarchiveCommand(sources));

program
  .command('pair')
  .description('Pair a phone with Otso Search on this Mac: shows a QR code the Otso app scans')
  .option('--url <url>', 'The address the phone reaches Otso Search at (default: otso config set search-url)')
  .option('--name <name>', 'A name for this phone, shown by otso tokens (default: Phone, or Mac with --open)')
  .option('--scopes <list>', 'What the phone may do: read, archive, capture, sync (default: all)')
  .option('--no-qr', 'Print only the link')
  .option('--open', 'Open the link in the Otso app on this Mac instead of printing it')
  .action(async (opts) => (await import('../src/commands/pair.js')).pairCommand({ ...opts, noQr: opts.qr === false }));

program
  .command('tokens [action] [ids...]')
  .description('List the phones paired with this Mac, or: tokens revoke <id>')
  .action(async (action, ids) => (await import('../src/commands/pair.js')).tokensCommand(action, ids));

program
  .command('mcp [action]')
  .description('An MCP server for AI clients that searches your archive, on stdin/stdout; or: mcp token, to make a token and print client setup')
  .option('--url <url>', `Otso Search to use (default ${'$'}OTSO_URL, or http://127.0.0.1:5180 with this Mac's own token)`)
  .option('--name <name>', 'With token: a name for the client, shown by otso tokens (default: AI client)')
  .option('--scopes <list>', 'With token: read, archive, capture, sync (default: read; add capture to let clients save notes)')
  .action(async (action, opts) => {
    const mcp = await import('../src/commands/mcp.js');
    try {
      if (action === 'token') await mcp.mcpTokenCommand(opts);
      else if (action) throw new Error(`Unknown action "${action}". Use: otso mcp, or otso mcp token`);
      else await mcp.mcpStdio(opts);
    } catch (err) {
      console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  });

program
  .command('search <words...>')
  .description('Search your archive through Otso Search; "double quotes" match a phrase')
  .option('--sources <list>', 'Comma-separated source names, e.g. safari,notes')
  .option('--from <month>', 'First month, YYYY-MM')
  .option('--to <month>', 'Last month, YYYY-MM')
  .option('--sort <order>', 'relevance, newest or oldest')
  .option('--limit <n>', 'Results, 1 to 50 (default 20)')
  .option('--offset <n>', 'For the next page')
  .option('--url <url>', 'Otso Search to use (default http://127.0.0.1:5180; elsewhere set OTSO_TOKEN)')
  .action(async (words, opts) => (await import('../src/commands/mcp.js')).searchCommand(words, opts));

program
  .command('day [date]')
  .description('Everything from one day across your sources, YYYY-MM-DD (default today)')
  .option('--limit <n>', 'Entries to list (default 100)')
  .option('--url <url>', 'Otso Search to use (default http://127.0.0.1:5180; elsewhere set OTSO_TOKEN)')
  .action(async (date, opts) => (await import('../src/commands/mcp.js')).dayCommand(date, opts));

program
  .command('publish')
  .description('Publish to your site (coming soon)')
  .action(() => {
    console.log('Publish command coming soon');
  });

await program.parseAsync();
