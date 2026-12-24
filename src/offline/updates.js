import { publishManifest } from './install.js';

export async function setupOffline() {
	const service = navigator.serviceWorker;
	const registration = await service.register('./sw.js');

	// Only advertise Android's POST target once this app can intercept it locally.
	function publishWhenControlled() {
		if (!service.controller || service.controller !== registration.active) return;

		service.removeEventListener('controllerchange', publishWhenControlled);
		publishManifest();
	}

	service.addEventListener('controllerchange', publishWhenControlled);
	publishWhenControlled();

	const banner = document.querySelector('#update');
	const status = banner.querySelector('strong');
	const button = banner.querySelector('#update-now');
	const later = banner.querySelector('#update-later');
	let pending, timeout;

	function reset() {
		clearTimeout(timeout);
		timeout = undefined;
		button.disabled = later.disabled = false;
		button.removeAttribute('aria-busy');
	}

	function offer(worker) {
		if (!worker || !service.controller || worker === pending) return;

		pending = worker;
		reset();
		status.textContent = 'A new version of Peero is ready.';
		banner.hidden = false;
	}

	function watch(worker) {
		if (!worker) return;

		worker.addEventListener('statechange', () => {
			if (worker.state === 'installed') offer(worker);
		});
	}

	registration.addEventListener('updatefound', () => watch(registration.installing));
	watch(registration.installing);
	offer(registration.waiting);

	later.onclick = () => banner.hidden = true;
	button.onclick = () => {
		if (!banner.checkVisibility() || !pending) return;

		button.disabled = later.disabled = true;
		button.ariaBusy = 'true';
		timeout = setTimeout(() => {
			reset();
			status.textContent = 'Update delayed. Try again.';
		}, 10000);

		pending.postMessage('apply-update');
	};

	service.addEventListener('message', (event) => {
		if (event.source !== pending || event.data !== 'other-windows') return;

		reset();
		status.textContent = 'Close other Peero tabs and windows, then try again.';
	});

	service.addEventListener('controllerchange', () => {
		// Only the requesting tab may reload, and only while still on the connect screen.
		const reload = timeout && banner.checkVisibility() && service.controller === pending;
		reset();
		banner.hidden = true;
		if (reload) location.reload();
	});
}
