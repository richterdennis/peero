export const isMobile = navigator.userAgentData?.mobile ?? matchMedia('(pointer: coarse)').matches;

export function publishManifest() {
	const manifest = document.createElement('link');
	manifest.rel = 'manifest';
	manifest.href = './manifest.webmanifest';
	document.head.append(manifest);
}

export function setupInstall(notify) {
	const browser = matchMedia('(display-mode: browser)');
	if (!isMobile || !browser.matches) return;

	const button = document.querySelector('#install');
	let pending;

	function clear() {
		pending = undefined;
		button.hidden = true;
	}

	window.addEventListener('beforeinstallprompt', (event) => {
		if (!browser.matches) return;

		event.preventDefault();
		pending = event;
		button.hidden = false;
	});

	window.addEventListener('appinstalled', clear);
	browser.addEventListener('change', () => button.hidden = !browser.matches || !pending);
	button.onclick = async () => {
		if (!pending || !browser.matches) return;

		// Chrome allows each install prompt to be used once, even after dismissal.
		const request = pending;
		clear();
		try {
			await request.prompt();
		}
		catch {
			notify('Could not open the install prompt. Try the browser menu.');
		}
	};
}
