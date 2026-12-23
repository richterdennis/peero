const { scope } = self.registration;
const prefix = `peero:${scope}:`;
const cacheName = prefix + self.precache.version;
const assets = new Map();
for (const [file, integrity] of Object.entries(self.precache.files)) {
	assets.set(new URL(file, scope).href, integrity);
}

self.addEventListener('install', (event) => {
	// A static host can return its HTML fallback with status 200 for a missing asset.
	const requests = Array.from(assets, ([url, integrity]) => new Request(url, { cache: 'reload', integrity }));
	event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(requests)));
});

self.addEventListener('message', (event) => {
	if (event.data === 'apply-update') event.waitUntil(applyUpdate(event.source));
});

async function applyUpdate(source) {
	// A controller change affects every tab, including chats using the old decoder.
	const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
	if (windows.some((client) => client.id !== source.id && client.url.startsWith(scope))) {
		source.postMessage('other-windows');
		return;
	}

	await self.skipWaiting();
}

self.addEventListener('activate', (event) => {
	event.waitUntil(activate());
});

async function activate() {
	for (const name of await caches.keys()) {
		if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name);
	}

	await self.clients.claim();
}

self.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;

	const url = new URL(request.url);
	url.hash = '';
	if (request.mode === 'navigate') {
		url.search = '';
		if (url.href === scope) url.pathname += 'index.html';
	}

	if (!assets.has(url.href)) return;

	event.respondWith(caches.match(url.href, { cacheName }).then((response) => response ?? fetch(request)));
});
