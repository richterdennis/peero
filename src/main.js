import '@fontsource-variable/manrope/index.css';
import './style.css';
import {
	createIcons,
	createElement,
	Check,
	Globe,
	Wifi,
	ClipboardPaste,
	QrCode,
	MonitorSmartphone,
	Monitor,
	Sun,
	Moon,
	LockKeyhole,
	Unplug,
	ArrowDown,
	Clock3,
	Download,
	RotateCcw,
	ArrowLeft,
	ArrowRight,
	CircleAlert,
	ChevronDown,
	CircleHelp,
	Copy,
	ScanLine,
	ShieldCheck,
	FolderUp,
	FolderOpen,
	Paperclip,
	Send,
	X,
} from 'lucide';
import { generate, writeLink, readLink, draw, createPeer } from './pairing/pair.js';
import { sessionId, maxLinkLength } from './pairing/codec.js';
import { watch } from './pairing/connection.js';
import { dialog, setupPairingDialogs, chooseStunServer } from './ui/dialog.js';
import { setupAppearance } from './ui/appearance.js';
import { setupOffline } from './offline/updates.js';
import { isMobile, publishManifest, setupInstall } from './offline/install.js';
import { receiveShare } from './offline/incoming.js';

const $ = (selector) => document.querySelector(selector);
let peer, session, link, disposeSession, toastTimer, stun, recovery;
let localOnly = false;
let pairingAttempt = 0;
createIcons({
	icons: {
		Globe,
		Wifi,
		ClipboardPaste,
		QrCode,
		MonitorSmartphone,
		Monitor,
		Sun,
		Moon,
		Check,
		LockKeyhole,
		Unplug,
		ArrowDown,
		Clock3,
		Download,
		RotateCcw,
		ArrowLeft,
		ArrowRight,
		CircleAlert,
		ChevronDown,
		CircleHelp,
		Copy,
		ScanLine,
		ShieldCheck,
		FolderUp,
		FolderOpen,
		Paperclip,
		Send,
		X,
	},
});

setupAppearance(notify);
setupInstall(notify);

// The live tunnel serves a manifest without a share target.
if ($('meta[name="peero-origin"]')) {
	publishManifest();
}
else if (import.meta.env.PROD && 'serviceWorker' in navigator) {
	setupOffline().catch((error) => {
		console.warn('Peero offline setup failed', error);
	});
}

function notify(text) {
	clearTimeout(toastTimer);
	$('#toast').textContent = text;
	$('#toast').hidden = false;
	toastTimer = setTimeout(() => ($('#toast').hidden = true), 4000);
}

function error({ title, message, details, retry, dismissible = false, restartable = true }) {
	const panel = $('#error');
	panel.hidden = false;
	panel.classList.toggle('inline-error', dismissible);
	$('#error-title').textContent = title;
	$('#error-message').textContent = message;
	$('#dismiss-error').hidden = !dismissible;
	$('#restart').hidden = dismissible || !restartable;
	$('#retry-mode').hidden = !retry;
	$('#retry-mode').textContent = retry ?? '';

	const disclosure = $('#error details');
	disclosure.open = false;
	disclosure.hidden = !details;

	const list = $('#error dl');
	list.replaceChildren();
	for (const [label, value] of Object.entries(details ?? {})) {
		const term = document.createElement('dt');
		const description = document.createElement('dd');
		term.textContent = label;
		description.textContent = value;
		list.append(term, description);
	}

	panel.scrollIntoView({ block: 'nearest' });
}

async function copy(text, button) {
	const attempt = session;
	try {
		await navigator.clipboard.writeText(text);
	}
	catch {
		if (attempt === session) window.prompt('Copy this text', text);
		return;
	}

	if (attempt !== session || !button.isConnected) return;

	const check = createElement(Check);
	button.querySelector('svg').replaceWith(check);
	setTimeout(() => check.replaceWith(createElement(Copy)), 1600);
	notify('Copied to clipboard');
}

const initialMain = $('main').cloneNode(true);
$('#manual textarea').maxLength = maxLinkLength;

function resetPairing(event) {
	event.preventDefault();
	restart();
}

function reconnect(stream, attempt) {
	recovery = { stream, attempt, disposeSession, peer, leave: $('.brand').onclick };
	disposeSession = undefined;
	$('#room').hidden = true;
	$('#back-chat').hidden = false;
	$('#back-chat').onclick = () => back();
	restart();
}

function back(adopt = false) {
	if (!recovery) return;

	dialog.close();
	if (!adopt) disposeSession?.();
	({ disposeSession, peer, attempt: session } = recovery);
	$('.brand').onclick = recovery.leave;
	recovery = undefined;
	$('#back-chat').hidden = $('#pair').hidden = $('#error').hidden = true;
	$('#room').hidden = false;
	$('#resume-qr').focus();
}

function restart(lan = localOnly || !stun) {
	const selectedTab = $('[role="tab"][aria-selected="true"]').id;
	disposeSession?.();
	disposeSession = peer = session = undefined;
	if (recovery) {
		const { offer, lan } = recovery.attempt;
		$('#pair').replaceWith(initialMain.querySelector('#pair').cloneNode(true));
		$('#error').hidden = true;
		setupPairing();
		$('.brand').onclick = resetToChat;
		$('#title').textContent = 'Resume this chat';
		$('#subtitle').textContent = 'Select “Use QR codes” on the other device. Scan with Peero in these tabs.';
		$('.connection-info').hidden = true;
		$('#tab-a').disabled = !!offer;
		$('#tab-b').disabled = !offer;
		selectTab($(offer ? '#tab-b' : '#tab-a'));
		if (!offer) start(null, lan);
		return;
	}

	$('main').replaceWith(initialMain.cloneNode(true));
	$('#toast').hidden = true;
	history.replaceState(null, '', location.pathname);
	setupPairing();
	selectTab(document.getElementById(selectedTab));
	start(null, lan);
}

function resetToChat(event) {
	event.preventDefault();
	back();
}

function selectTab(active) {
	for (const tab of document.querySelectorAll('[role="tab"]')) {
		const selected = tab === active;
		tab.ariaSelected = String(selected);
		tab.tabIndex = selected ? 0 : -1;
		document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
	}
}

function setupPairing() {
	setupPairingDialogs(accept, error);

	const tabs = [...document.querySelectorAll('[role="tab"]')];
	for (const tab of tabs) {
		tab.onclick = () => selectTab(tab);
		tab.onkeydown = (event) => {
			let next;
			if (event.key === 'Home') next = tabs[0];
			if (event.key === 'End') next = tabs.at(-1);
			if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
				next = tabs.find((other) => other !== tab);
			}

			if (!next || next.disabled) return;

			event.preventDefault();
			next.focus();
			selectTab(next);
		};
	}

	$('#copy').onclick = (event) => copy(link, event.currentTarget);
	$('.brand').onclick = resetPairing;
	$('#guest a').onclick = resetPairing;
	$('#new-invite').onclick = resetPairing;
	$('#invite-error button').onclick = resetPairing;
	$('#restart').onclick = resetPairing;
	$('#dismiss-error').onclick = () => $('#error').hidden = true;
	$('#retry-mode').onclick = () => restart(!session.lan);

	$('#switch-mode').onclick = () => start(null, false, !session.lan);
	$('#local-only').onclick = () => start(null, true);
}

function savedStun() {
	try {
		return localStorage.getItem('peero.stun');
	}
	catch {
		return null;
	}
}

function updateSavedStun(choice, previous, wasSaved) {
	if (!choice.save && !wasSaved) return;

	try {
		// An older dialog must not undo a change made in another tab.
		const current = localStorage.getItem('peero.stun');
		const next = choice.save ? choice.address : null;
		if (current === next) return;
		if (current !== previous) return 'Another tab changed the saved server. Its choice was kept.';

		if (choice.save) localStorage.setItem('peero.stun', choice.address);
		else localStorage.removeItem('peero.stun');
	}
	catch {
		return choice.save
			? 'Could not save this server. Using it in this tab only.'
			: 'Could not remove the saved server from this browser.';
	}
}

async function start(invite, lan = invite?.lan ?? true, edit = false) {
	const attemptNumber = ++pairingAttempt;
	let connection;
	let storageWarning;
	if (recovery) {
		lan = recovery.attempt.lan;
		connection = new RTCPeerConnection(recovery.stream.configuration());
	}
	else if (lan) {
		connection = createPeer();
	}
	else {
		const saved = savedStun();
		const address = stun || saved;
		if (address && !edit) {
			try {
				connection = createPeer(address);
				stun = address;
			}
			catch {
				// Let the user correct a stored address the browser rejects.
			}
		}

		if (!connection) {
			const wasSaved = !!saved && saved === address;
			const choice = await chooseStunServer(createPeer, address ?? '', wasSaved);
			// A newer invite can replace this dialog before its promise settles.
			if (attemptNumber !== pairingAttempt) {
				choice?.connection.close();
				return;
			}

			if (!choice) {
				if (!peer) return start();
				return;
			}

			connection = choice.connection;
			stun = choice.address;
			storageWarning = updateSavedStun(choice, saved, wasSaved);
		}
	}

	if (!recovery && (!invite || !lan)) localOnly = lan;

	dialog.close();
	disposeSession?.();
	peer = connection;
	$('#pair').hidden = false;
	$('#error').hidden = true;

	$('#discovery').hidden = lan;
	$('#discovery strong').textContent = stun ?? '';
	$('#lan-mode').hidden = !lan;
	$('#switch-mode').hidden = !!invite;
	$('#switch-mode').textContent = lan ? 'Different networks?' : 'Change server';
	$('#local-only').hidden = !!invite || lan;

	const attempt = { id: invite?.id ?? sessionId(), lan, offer: invite?.description, resume: !!recovery };
	session = attempt;

	const actions = { notify, copy, error, restart, reconnect, back, recovery: recovery?.stream };
	$('#toast').hidden = true;
	if (storageWarning) notify(storageWarning);
	$('#copy svg').replaceWith(createElement(Copy));
	$('#invite-error').hidden = true;
	$('.code').hidden = false;
	$('#reverse-checks').hidden = true;
	$('#pairing-status').hidden = $('#new-invite').hidden = true;
	link = undefined;
	$('#guest').hidden = !invite;
	$('#scan').hidden = $('#paste-reply').hidden = !!invite;
	$('#join').hidden = !!invite;
	$('#scan').disabled = $('#paste-reply').disabled = $('#copy').disabled = true;
	$('#enlarge').hidden = $('#enlarge').disabled = true;
	$('.qr-slot').hidden = $('#qr-loading').hidden = false;
	$('#qr-loading strong').textContent = invite ? 'Creating reply code…' : 'Creating invite code…';
	$('.loading-detail').textContent = lan
		? 'Checking local network routes'
		: 'Finding network routes with STUN';

	if (invite) {
		$('#title').textContent = 'Show your reply';
		$('#subtitle').textContent = 'Keep this page open while Device A connects.';
		$('#panel-b').prepend($('.code'));
		$('#tab-b small').textContent = 'Show reply';
		$('#tab-b').disabled = false;
		selectTab($('#tab-b'));
		$('#tab-a').disabled = true;
		$('#code-hint').textContent = 'On Device A, select Scan reply code and scan this code.';
		$('#copy span').textContent = 'Copy reply link';
	}

	const pending = new AbortController();
	disposeSession = () => {
		pending.abort();
		connection.close();
	};

	try {
		const result = await generate(connection, attempt, stun, pending.signal);
		if (pending.signal.aborted) {
			result.peer.close();
			return;
		}

		peer = connection = result.peer;
		attempt.description = result.description;
		link = writeLink(attempt);
		disposeSession = watch(result, attempt, actions);

		$('#copy').disabled = $('#scan').disabled = $('#paste-reply').disabled = false;
		await draw($('#qr'), link);
		if (connection !== peer) return;

		$('#qr').removeAttribute('style');
		$('#qr-loading').hidden = true;
		$('#enlarge').hidden = $('#enlarge').disabled = false;
	}
	catch (failure) {
		if (connection === peer) {
			$('.qr-slot').hidden = $('#qr-loading').hidden = true;
			if (link) {
				error({ title: 'QR code too large', message: 'Copy the link and share it privately with the other device.', dismissible: true });
				return;
			}

			connection.close();

			const message = failure instanceof RangeError
				? 'Pairing data is too large. Try again with fewer active network adapters.'
				: failure.message === 'No local network address available.'
					? 'Your browser could not find a local address. Check your network connection or try a STUN server on both devices.'
					: 'Check your network connection and browser permissions, then try again.';
			if (!invite) {
				$('.code').hidden = true;
				$('#invite-error').hidden = false;
				$('#invite-error p').textContent = message;
				return;
			}

			$('#pair').hidden = true;
			error({
				title: 'Could not create a reply',
				message,
				retry: recovery ? undefined : lan ? 'Try a custom STUN server' : 'Try a new LAN-only invite',
			});
		}
	}
}

async function accept(value, expected) {
	const connection = peer;
	try {
		const input = readLink(value);
		if (input.resume && (!recovery || !expected)) {
			return error({
				title: 'Return to your original chat',
				message: 'This code can only resume an existing chat. In the original Peero tab, select “Use QR codes” and scan with Peero’s scanner.',
				dismissible: !$('#pair').hidden,
				restartable: false,
			});
		}

		if (expected && input.description.type !== expected) throw Error();

		if (recovery && (
			!input.resume
			|| input.lan !== recovery.attempt.lan
			|| !!recovery.attempt.offer !== (input.description.type === 'offer')
			|| !recovery.stream.matches(input.description)
		)) throw Error();

		if (input.description.type === 'offer' && input.id !== session?.id) {
			return await start(input);
		}

		if (
			session?.description?.type !== 'offer'
			|| connection.signalingState !== 'have-local-offer'
			|| input.description.type !== 'answer'
			|| input.id !== session.id
			|| input.lan !== session.lan
		) {
			throw Error();
		}

		await connection.setRemoteDescription(input.description);
		if (connection !== peer || !$('#room').hidden) return;

		$('#error').hidden = true;
		$('#switch-mode').hidden = $('#local-only').hidden = true;
		selectTab($('#tab-a'));
		$('#tab-b').disabled = $('#scan').disabled = $('#paste-reply').disabled = true;
		$('#paste-reply').hidden = true;
		$('#new-invite').hidden = false;
		$('#code-hint').textContent = 'Reply received. Keep both devices open until connected.';
		$('#scan').textContent = 'Connecting…';
		$('#scan').ariaBusy = 'true';
	}
	catch {
		if (connection !== peer) return;

		error({
			title: 'Invalid pairing link',
			message: recovery
				? 'Use the new QR code from the other device in this chat.'
				: expected === 'offer'
					? 'Use the invite from Device A.'
					: session ? 'Use the reply for this invitation.' : 'Open an invite from Device A or start a new pairing.',
			dismissible: !$('#pair').hidden,
		});
	}
}

function openLink(event) {
	if (!location.hash) return;

	const resume = location.hash.startsWith('#1r');
	history.replaceState(null, '', location.pathname);
	if (!$('#room').hidden) {
		notify(resume
			? 'Select “Use QR codes” and scan with Peero’s scanner.'
			: 'End this session before opening another invitation.');

		return;
	}

	accept(event.newURL);
}

const initial = location.href;
const share = location.hash.startsWith('#share-') ? location.hash.slice('#share-'.length) : null;
const joining = location.hash.length > 1;
if (joining) history.replaceState(null, '', location.pathname);

if (!isSecureContext || !window.RTCPeerConnection) {
	$('#pair').hidden = true;
	error({ title: 'WebRTC unavailable', message: 'Open Peero over HTTPS or localhost in a current WebRTC browser.', restartable: false });
}
else if (
	!Uint8Array.prototype.toBase64
	|| !Uint8Array.fromBase64
	|| !Uint8Array.fromHex
	|| !Uint8Array.prototype.toHex
	|| !Promise.withResolvers
	|| !AbortSignal.prototype.throwIfAborted
) {
	$('#pair').hidden = true;
	error({ title: 'Browser update needed', message: "Update your browser to use Peero's QR codes and pairing links.", restartable: false });
}
else {
	let shareFailed = false;
	if (share) {
		try {
			await receiveShare(share);
		}
		catch {
			shareFailed = true;
		}
	}

	setupPairing();
	window.addEventListener('hashchange', openLink);
	if (joining && !share) {
		$('#pair').hidden = true;
		accept(initial);
	}
	else {
		if (share || (isMobile && matchMedia('(display-mode: standalone)').matches)) selectTab($('#tab-b'));
		start(null, new URL(initial).searchParams.get('lan') !== '0');
		if (shareFailed) notify('Could not open shared items. Try sharing again.');
	}
}
