import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'vite';
import { cloudflared } from './cloudflared.js';
import { buildWorker } from './build-worker.js';

const executable = await cloudflared();
const preview = process.argv.includes('--preview');
const types = {
	'.html': 'text/html; charset=utf-8',
	'.css': 'text/css',
	'.js': 'text/javascript',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.webmanifest': 'application/manifest+json',
	'.woff2': 'font/woff2',
};

// Publish just the generated assets. No paths from HTTP requests reach the filesystem.
let assets = new Map();
const ready = Promise.withResolvers();

const publicFiles = ['mark.svg', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable.png'];
const watcher = await build({
	base: './',
	logLevel: 'error',
	build: { watch: {}, write: false },
	plugins: [
		{
			name: 'peero-tunnel',
			buildStart() {
				for (const file of publicFiles) this.addWatchFile(resolve('public', file));
				if (preview) this.addWatchFile(resolve('src/offline/worker.js'));
			},
			generateBundle: {
				order: 'post',
				async handler(_, bundle) {
					const next = new Map();
					for (const file of Object.values(bundle)) {
						if (types[extname(file.fileName)]) {
							next.set(
								`/${file.fileName}`,
								file.type === 'chunk' ? file.code : file.source,
							);
						}
					}

					for (const file of publicFiles) {
						next.set(`/${file}`, await readFile(`public/${file}`));
					}

					if (!next.has('/index.html')) throw Error('Missing Peero index');

					if (preview) {
						next.set('/sw.js', await buildWorker(next));
					}
					else {
						// Live development has no service worker to intercept incoming shares.
						const manifest = JSON.parse(next.get('/manifest.webmanifest'));
						delete manifest.share_target;
						next.set('/manifest.webmanifest', JSON.stringify(manifest));
					}

					if (assets.size) {
						console.log(preview
							? 'Rebuilt. Reload Peero on each device to check for updates.'
							: 'Rebuilt. Refresh both devices to use the new version.');
					}

					assets = next;
					ready.resolve();
				},
			},
		},
	],
});

watcher.on('event', (event) => {
	if (event.code === 'ERROR') {
		console.error(event.error);
		ready.reject(event.error);
	}
});

let address;
const server = createServer((req, res) => {
	const path = req.url.split('?')[0];
	const file = path === '/' ? '/index.html' : path;

	if (!assets.has(file) || !['GET', 'HEAD'].includes(req.method)) {
		return res.writeHead(404).end();
	}

	res.writeHead(200, {
		'Content-Type': types[extname(file)],
		'Cache-Control': 'no-store',
		'X-Content-Type-Options': 'nosniff',
	});

	const content = assets.get(file);

	if (!preview && file === '/index.html' && address) {
		return res.end(
			String(content).replace(
				'<head>',
				`<head><meta name="peero-origin" content="${address}/">`,
			),
		);
	}

	res.end(content);
});

let child;
let closing = false;
const shutdown = new AbortController();
async function stop(code) {
	if (closing) return;

	closing = true;
	shutdown.abort();
	process.exitCode = code;

	child?.kill();
	server.close();
	server.closeAllConnections();
	await watcher.close();
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop(0));

// cloudflared can register a connection before its public hostname resolves.
async function checkPublicSite(origin, url) {
	console.log('Checking public DNS and HTTPS. Press Ctrl+C to stop sharing.');

	const hostname = new URL(url).hostname;
	const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(120000)]);
	let reason;

	while (!signal.aborted) {
		let failure;
		try {
			const response = await fetch(url, {
				redirect: 'manual',
				signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
			});

			const html = await response.text();
			const expected = preview
				? html === assets.get('/index.html').toString()
				: html.includes(`<meta name="peero-origin" content="${url}/">`);

			if (response.ok && expected) {
				const links = preview
					? [`Open on both devices to test the PWA: ${url}/`]
					: [
							`Open on this computer: ${origin}/`,
							`Public URL used by the QR code: ${url}/`,
						];

				console.log(['', ...links, '', 'Press Ctrl+C to stop sharing.'].join('\n'));

				return;
			}

			failure = response.ok ? 'Unexpected page' : `HTTP ${response.status}`;
		}
		catch (error) {
			if (signal.aborted) break;

			failure = error.cause?.code === 'ENOTFOUND'
				? 'DNS could not resolve the public hostname'
				: error.cause?.code ?? error.message;
		}

		if (failure !== reason) {
			reason = failure;
			console.log(`${hostname}: ${reason}. Retrying for up to two minutes…`);
		}

		await delay(5000, undefined, { signal }).catch(() => {});
	}

	if (!closing) {
		console.error(`Public tunnel unavailable: ${reason}. Try again later or use npm run dev locally.`);
		await stop(1);
	}
}

try {
	await ready.promise;

	await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));

	const origin = `http://127.0.0.1:${server.address().port}`;
	console.log('Starting a temporary public Cloudflare Quick Tunnel…');

	child = spawn(executable, ['tunnel', '--no-autoupdate', '--url', origin], {
		stdio: ['ignore', 'pipe', 'pipe'],
		windowsHide: true,
	});

	child.once('error', (error) => {
		console.error(error);
		stop(1);
	});

	child.once('exit', (code) => stop(code ?? 1));

	for (const input of [child.stdout, child.stderr]) {
		createInterface({ input }).on('line', (line) => {
			const url = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0];
			if (url && !address) {
				address = url;
				checkPublicSite(origin, url);
			}
			else if (/ERR|failed|error|Registered tunnel connection/i.test(line)) {
				console.log(line);
			}
		});
	}
}
catch (error) {
	console.error(error);
	await stop(1);
}
