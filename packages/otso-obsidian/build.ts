/**
 * Bundles the plugin into dist/: main.js (CommonJS, as Obsidian loads plugins), manifest.json
 * and styles.css, ready to copy into a vault's .obsidian/plugins/otso/ folder.
 *
 *   bun build.ts            once
 *   bun build.ts --watch    rebuild on change
 *   bun build.ts --vault <path to a vault>   also copy the files into that vault
 */
import { context, build, type BuildOptions } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const vault = args.includes('--vault') ? args[args.indexOf('--vault') + 1] : undefined;
const out = join(import.meta.dir, 'dist');

const copy = () => {
	mkdirSync(out, { recursive: true });
	for (const file of ['manifest.json', 'styles.css']) copyFileSync(join(import.meta.dir, file), join(out, file));
	if (vault) {
		const target = join(vault, '.obsidian', 'plugins', 'otso');
		mkdirSync(target, { recursive: true });
		for (const file of ['main.js', 'manifest.json', 'styles.css']) copyFileSync(join(out, file), join(target, file));
	}
};

const options: BuildOptions = {
	entryPoints: [join(import.meta.dir, 'src/main.ts')],
	outfile: join(out, 'main.js'),
	bundle: true,
	format: 'cjs',
	target: 'es2022',
	// "neutral" with the import condition picks Automerge's build that carries its wasm inline,
	// since a plugin is a single file and can't fetch a .wasm beside it (on mobile neither).
	platform: 'neutral',
	conditions: ['import'],
	mainFields: ['module', 'main'],
	external: ['obsidian', 'electron', '@codemirror/*', '@lezer/*'],
	logLevel: 'info',
	minify: !args.includes('--watch'),
	sourcemap: args.includes('--watch') ? 'inline' : false,
	plugins: [{ name: 'copy', setup: b => b.onEnd(result => { if (!result.errors.length) copy(); }) }]
};

if (args.includes('--watch')) await (await context(options)).watch();
else await build(options);
