import '@fontsource-variable/manrope/index.css';
import './style.css';
import {
	createIcons,
	Globe,
	Wifi,
	ClipboardPaste,
	QrCode,
	MonitorSmartphone,
	LockKeyhole,
	Unplug,
	ArrowDown,
	Clock3,
	Download,
	RotateCcw,
	ArrowRight,
	CircleHelp,
	Copy,
	ScanLine,
	ShieldCheck,
	FolderUp,
	Paperclip,
	Send,
	X,
} from 'lucide';
import { generate, writeLink, readLink, draw, createPeer } from './pairing/pair.js';
import { sessionId, maxLinkLength } from './pairing/codec.js';
import { watch } from './pairing/connection.js';
import { dialog, setupPairingDialogs, chooseStunServer } from './ui/dialog.js';

const $ = (selector) => document.querySelector(selector);
let peer, session, link, disposeSession, toastTimer, stun;
let localOnly = false;
createIcons({
	icons: {
		Globe,
		Wifi,
		ClipboardPaste,
		QrCode,
		MonitorSmartphone,
		LockKeyhole,
		Unplug,
		ArrowDown,
		Clock3,
		Download,
		RotateCcw,
		ArrowRight,
		CircleHelp,
		Copy,
		ScanLine,
		ShieldCheck,
		FolderUp,
		Paperclip,
		Send,
		X,
	},
});

function notify(text) {
	clearTimeout(toastTimer);
	$('#toast').textContent = text;
	$('#toast').hidden = false;
	toastTimer = setTimeout(() => ($('#toast').hidden = true), 4000);
}

function error(text) {
	$('#error').hidden = false;
	$('#error').textContent = `${text} `;

	const restart = document.createElement('a');
	restart.href = './';
	if (session) restart.onclick = resetPairing;
	restart.textContent = 'Start over';
	$('#error').append(restart);
	$('#error').scrollIntoView({ block: 'nearest' });
}

async function copy(text) {
	try {
		await navigator.clipboard.writeText(text);
		notify('Copied to clipboard');
	}
	catch {
		window.prompt('Copy this text', text);
	}
}

const initialMain = $('main').cloneNode(true);
$('#manual textarea').maxLength = maxLinkLength;

function resetPairing(event) {
	event.preventDefault();
	restart();
}

function restart(lan = localOnly || !stun) {
	const selectedTab = $('[role="tab"][aria-selected="true"]').id;
	disposeSession?.();
	disposeSession = peer = session = undefined;
	$('main').replaceWith(initialMain.cloneNode(true));
	$('#toast').hidden = true;
	history.replaceState(null, '', location.pathname);
	setupPairing();
	selectTab(document.getElementById(selectedTab));
	start(null, lan);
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

	$('#copy').onclick = () => copy(link);
	$('.brand').onclick = resetPairing;
	$('#guest a').onclick = resetPairing;
	$('#new-invite').onclick = resetPairing;
	$('#retry-mode').onclick = (event) => {
		event.preventDefault();
		restart(!session.lan);
	};

	$('#switch-mode').onclick = () => start(null, false, !session.lan);
	$('#local-only').onclick = () => start(null, true);
}

async function start(invite, lan = invite?.lan ?? true, edit = false) {
	let connection;
	if (!lan && (!stun || edit)) {
		const choice = await chooseStunServer(createPeer, stun);
		if (!choice) {
			if (!peer) return start();
			return;
		}

		connection = choice.connection;
		stun = choice.address;
	}
	else {
		connection = createPeer(lan ? undefined : stun);
	}

	if (!invite || !lan) localOnly = lan;

	dialog.close();
	disposeSession?.();
	peer = connection;
	$('#pair').hidden = false;
	$('#error').hidden = $('#retry-mode').hidden = true;

	$('#discovery').hidden = lan;
	$('#discovery strong').textContent = stun ?? '';
	$('#lan-mode').hidden = !lan;
	$('#switch-mode').hidden = !!invite;
	$('#switch-mode').textContent = lan ? 'Different networks?' : 'Change server';
	$('#local-only').hidden = !!invite || lan;

	const attempt = { id: invite?.id ?? sessionId(), lan, offer: invite?.description };
	session = attempt;

	const actions = { notify, copy, error, restart };
	$('#reverse-checks').hidden = true;
	$('#pairing-status').hidden = $('#new-invite').hidden = true;
	link = undefined;
	$('#guest').hidden = !invite;
	$('#scan').hidden = $('#paste-reply').hidden = !!invite;
	$('#join').hidden = !!invite;
	$('#scan').disabled = $('#copy').disabled = $('#enlarge').disabled = true;
	$('#qr').width = $('#qr').height = 1;

	if (invite) {
		$('#title').textContent = 'Show your reply';
		$('#subtitle').textContent = 'Keep this page open while Device A connects.';
		$('#panel-b').prepend($('.code'));
		$('#tab-b small').textContent = 'Show reply';
		$('#tab-b').disabled = false;
		selectTab($('#tab-b'));
		$('#tab-a').disabled = true;
		$('#code-hint').textContent = 'Preparing connection…';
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
		if (invite) $('#code-hint').textContent = 'On Device A, select Scan reply code and scan this code.';

		$('#copy').disabled = $('#scan').disabled = false;
		await draw($('#qr'), link);
		if (connection !== peer) return;

		$('#qr').removeAttribute('style');
		$('#enlarge').disabled = false;
	}
	catch (failure) {
		if (connection === peer) {
			if (!link) connection.close();
			if (invite && !link) {
				$('#code-hint').textContent = 'Could not prepare a reply. Start over to try again.';
			}

			if (failure instanceof RangeError && !link) {
				error('Pairing data is too large to share. Try again with fewer active network adapters.');
				return;
			}

			error(
				failure.message === 'No local network address available.'
					? 'The browser did not provide a private IPv4 address or local device name. Try Different networks on Device A.'
					: link && !$('#copy').disabled
						? 'QR code too large. Copy the link instead.'
						: 'Pairing unavailable. Check your network and WebRTC settings.',
			);
		}
	}
}

async function accept(value, expected) {
	const connection = peer;
	$('#error').hidden = true;
	try {
		const input = readLink(value);
		if (expected && input.description.type !== expected) throw Error();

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

		$('#switch-mode').hidden = $('#local-only').hidden = true;
		selectTab($('#tab-a'));
		$('#tab-b').disabled = $('#scan').disabled = $('#paste-reply').disabled = true;
		$('#paste-reply').hidden = true;
		$('#new-invite').hidden = false;
		$('#code-hint').textContent = 'Reply received. Keep both devices open until connected.';
		$('#scan').textContent = 'Connecting…';
	}
	catch {
		if (connection !== peer) return;

		error(
			expected === 'offer'
				? 'Use the invite from Device A.'
				: 'Invalid or mismatched pairing link. Use the reply for this invitation.',
		);
	}
}

function openLink(event) {
	if (!location.hash) return;

	history.replaceState(null, '', location.pathname);
	if (!$('#room').hidden) {
		notify('End this session before opening another invitation.');
		return;
	}

	accept(event.newURL);
}

const initial = location.href;

const joining = location.hash.length > 1;
if (joining) history.replaceState(null, '', location.pathname);

if (!isSecureContext || !window.RTCPeerConnection) {
	$('#pair').hidden = true;
	error('Open Peero over HTTPS or localhost in a current WebRTC browser.');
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
	error("Update your browser to use Peero's QR codes and pairing links.");
}
else {
	setupPairing();
	window.addEventListener('hashchange', openLink);
	if (joining) {
		$('#pair').hidden = true;
		accept(initial);
	}
	else {
		start(null, new URL(initial).searchParams.get('lan') !== '0');
	}
}
