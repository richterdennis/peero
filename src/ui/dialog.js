import {
	createElement,
	MonitorSmartphone,
	ScanLine,
	ClipboardPaste,
	CircleHelp,
	Image as ImageIcon,
	QrCode,
	Unplug,
	FolderOpen,
} from 'lucide';
import { scan } from './scanner.js';

const $ = (selector) => document.querySelector(selector);
export const dialog = $('dialog');

const video = $('video');
let current;
const dialogIcons = {
	'scanner': ScanLine,
	'camera-lost': ScanLine,
	'stun': MonitorSmartphone,
	'manual': ClipboardPaste,
	'info': CircleHelp,
	'viewer': ImageIcon,
	'large': QrCode,
	'confirm': Unplug,
	'save-all': FolderOpen,
};

export function show(selector, title) {
	current?.abort();
	current = new AbortController();

	const content = $(selector);
	const icon = createElement(dialogIcons[content.id]);
	icon.setAttribute('aria-hidden', 'true');
	$('#dialog-title').replaceChildren(icon, title ?? content.dataset.title);
	for (const child of dialog.children) {
		child.hidden = child.id !== 'dialog-bar' && child !== content;
	}

	dialog.showModal();
	dialog.scrollTop = 0;
	content.scrollTop = 0;
	return current.signal;
}

window.addEventListener('pagehide', () => current?.abort());
dialog.onclose = () => {
	if (dialog.open) return;

	current?.abort();
};

export function preview(url, name, onDownload = null) {
	const signal = show('#viewer');
	$('#viewer img').src = url;
	$('#viewer img').alt = name;
	$('#viewer strong').textContent = name;
	$('#viewer a').href = url;
	$('#viewer a').download = name;
	$('#viewer a').onclick = onDownload;
	signal.addEventListener('abort', () => {
		$('#viewer img').removeAttribute('src');
		$('#viewer img').alt = '';
		$('#viewer strong').textContent = '';
		$('#viewer a').removeAttribute('href');
		$('#viewer a').removeAttribute('download');
		$('#viewer a').onclick = null;
	}, { once: true });
}

export function chooseStunServer(createPeer, currentAddress = '', saved = false) {
	const form = $('#stun');
	const input = $('#stun-url');
	const save = $('#save-stun');
	const { promise, resolve } = Promise.withResolvers();
	const signal = show('#stun');

	input.setCustomValidity('');
	input.value = currentAddress;
	save.checked = saved;
	input.focus();
	input.oninput = () => input.setCustomValidity('');

	form.onsubmit = (event) => {
		event.preventDefault();
		try {
			const address = input.value.trim().replace(/^stun:/i, 'stun:');
			if (!address) throw new TypeError();

			resolve({ connection: createPeer(address), address, save: save.checked });
			dialog.close();
		}
		catch {
			input.setCustomValidity('Enter a STUN address such as stun:host.example:3478. TURN relays are not supported.');
			input.reportValidity();
		}
	};

	signal.addEventListener('abort', () => {
		form.reset();
		form.onsubmit = null;
		resolve(null);
	}, { once: true });

	return promise;
}

$('#close').onclick = $('#cancel').onclick = () => dialog.close();
// Older browsers lack native dialog light dismissal.
if (!('closedBy' in dialog)) {
	let startedOutside = false;
	function onBackdrop(event) {
		if (event.target !== dialog) return false;

		const { left, right, top, bottom } = dialog.getBoundingClientRect();
		return (
			event.clientX < left
			|| event.clientX >= right
			|| event.clientY < top
			|| event.clientY >= bottom
		);
	}

	dialog.onpointerdown = (event) => {
		startedOutside = event.isPrimary && event.button === 0 && onBackdrop(event);
	};

	dialog.onclick = (event) => {
		if (startedOutside && onBackdrop(event)) dialog.close();
		startedOutside = false;
	};
}

$('#help').onclick = () => show('#info');

export function setupPairingDialogs(accept, error) {
	$('#enlarge').onclick = () => {
		const signal = show('#large');
		$('#large').src = $('#qr').toDataURL();
		signal.addEventListener('abort', () => $('#large').removeAttribute('src'), { once: true });
	};

	let expected;
	$('#paste').onclick = $('#paste-reply').onclick = (event) => {
		expected = event.currentTarget.id === 'paste' ? 'offer' : 'answer';

		const signal = show(
			'#manual',
			expected === 'offer' ? 'Paste invite link' : 'Paste reply link',
		);

		signal.addEventListener('abort', () => $('#manual').reset(), { once: true });
		$('#manual textarea').focus();
	};

	$('#manual').onsubmit = (event) => {
		event.preventDefault();

		const value = $('#manual textarea').value;
		dialog.close();
		accept(value, expected);
	};

	$('#scan-invite').onclick = () => openScanner('offer');
	$('#scan').onclick = () => openScanner('answer');

	async function openScanner(expected) {
		const signal = show(
			'#scanner',
			expected === 'offer' ? 'Scan the invite code' : 'Scan the reply code',
		);
		$('#camera-loading').hidden = false;
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				video: {
					facingMode: { ideal: 'environment' },
					width: { ideal: 1920 },
					height: { ideal: 1080 },
				},
			});
			if (signal.aborted || !dialog.open) {
				return stream.getTracks().forEach((track) => track.stop());
			}

			signal.addEventListener(
				'abort',
				() => {
					stream.getTracks().forEach((track) => track.stop());
					if (video.srcObject === stream) video.srcObject = null;
				},
				{ once: true },
			);

			function cameraLost() {
				if (signal.aborted || !dialog.open) return;

				const retrySignal = show('#camera-lost');
				const retry = $('#retry-camera');
				retry.addEventListener('click', () => openScanner(expected), { signal: retrySignal });
				retry.focus();
			}

			const [track] = stream.getVideoTracks();
			if (!track || track.readyState === 'ended') return cameraLost();

			track.addEventListener('ended', cameraLost, { signal });
			video.srcObject = stream;
			await video.play();
			if (signal.aborted || !dialog.open) return;

			$('#camera-loading').hidden = true;

			if (track.getCapabilities?.().focusMode?.includes('continuous')) {
				await track
					.applyConstraints({ advanced: [{ focusMode: 'continuous' }] })
					.catch(() => {});
			}

			if (signal.aborted) return;

			const data = await scan(video, signal);
			if (data && !signal.aborted && dialog.open) {
				dialog.close();
				accept(data, expected);
			}
		}
		catch {
			if (signal.aborted || !dialog.open) return;

			const started = !!video.srcObject;
			dialog.close();
			error({
				title: started ? 'Scanner could not start' : 'Camera unavailable',
				message: started ? 'Reopen the scanner or paste the pairing link.' : 'Allow camera access or paste the pairing link.',
				dismissible: true,
			});
		}
	}
}
