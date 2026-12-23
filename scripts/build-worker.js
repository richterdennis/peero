import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

export async function buildWorker(assets) {
	const worker = await readFile('src/offline/worker.js', 'utf8');
	const files = {};
	for (const url of [...assets.keys()].sort()) {
		const digest = createHash('sha256').update(assets.get(url)).digest('base64');
		files[url.slice(1)] = `sha256-${digest}`;
	}

	const version = createHash('sha256').update(worker).update(JSON.stringify(files)).digest('hex');
	const precache = { version, files };
	return `self.precache = ${JSON.stringify(precache)};\n${worker}`;
}

if (import.meta.main) {
	const assets = new Map();
	for (const entry of await readdir('dist', { recursive: true, withFileTypes: true })) {
		if (!entry.isFile() || entry.name === 'sw.js') continue;

		const path = join(entry.parentPath, entry.name);
		const url = relative('dist', path).replaceAll(sep, '/');
		assets.set(`/${url}`, await readFile(path));
	}

	await writeFile('dist/sw.js', await buildWorker(assets));
}
