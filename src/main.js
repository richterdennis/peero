import '@fontsource-variable/manrope/index.css';
import './style.css';
import {
	createIcons,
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
import { generate, readLink, draw, createPeer } from './pairing/pair.js';
import { sessionId, maxLinkLength } from './pairing/codec.js';
import { watch } from './pairing/connection.js';
import { setupPairingDialogs, chooseStunServer } from './ui/dialog.js';

const $ = (selector) => document.querySelector(selector);
let peer, session, link, sessionWatch, toastTimer;
createIcons({
	icons: {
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

setupPairingDialogs(accept, error);
$('#manual textarea').maxLength = maxLinkLength;

const tabs = [...document.querySelectorAll('[role="tab"]')];

function selectTab(active) {
	for (const tab of tabs) {
		const selected = tab === active;
		tab.ariaSelected = String(selected);
		tab.tabIndex = selected ? 0 : -1;
		document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
	}
}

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
$('#switch-mode').onclick = () => start(null, false);
$('#local-only').onclick = () => start(null, true);

async function start(invite, lan = invite?.lan ?? true) {
	let connection, stun;
	if (lan) {
		connection = createPeer();
	}
	else if (invite && session?.stun) {
		stun = session.stun;
		connection = createPeer(stun);
	}
	else {
		const choice = await chooseStunServer(createPeer, session?.stun);
		if (!choice) {
			if (!peer) return start();
			return;
		}

		connection = choice.connection;
		stun = choice.address;
	}

	sessionWatch?.dispose();
	peer = connection;
	$('#pair').hidden = false;
	$('#error').hidden = $('#retry-mode').hidden = true;

	$('#discovery').hidden = lan;
	$('#discovery strong').textContent = stun ?? '';
	$('#lan-mode').hidden = !lan;
	$('#switch-mode').hidden = !!invite;
	$('#switch-mode').textContent = lan ? 'Different networks?' : 'Change server';
	$('#local-only').hidden = !!invite || lan;

	const attempt = { id: invite?.id ?? sessionId(), lan, stun, offer: invite?.description };
	session = attempt;
	sessionWatch = watch(connection, attempt, { notify, copy, error });

	const { attach, enableReverseChecks } = sessionWatch;
	$('#reverse-checks').hidden = true;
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
		selectTab($('#tab-b'));
		$('#tab-a').disabled = true;
		$('#code-hint').textContent = 'On Device A, select Scan reply code and scan this code.';
		$('#copy span').textContent = 'Copy reply link';
		connection.ondatachannel = (event) => {
			connection.ondatachannel = null;
			attach(event.channel);
		};
	}
	else {
		attach(connection.createDataChannel('peero'));
	}

	try {
		const result = await generate(
			connection,
			session.id,
			invite?.description,
			lan,
		);
		if (connection !== peer) return;

		attempt.description = result.description;
		if (result.startChecks) enableReverseChecks(result.startChecks);

		link = result.link;
		$('#copy').disabled = $('#scan').disabled = false;
		await draw($('#qr'), link);
		$('#qr').removeAttribute('style');
		$('#enlarge').disabled = false;
	}
	catch (failure) {
		if (connection === peer) {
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
	$('#error').hidden = true;
	try {
		const input = readLink(value);
		if (expected && input.description.type !== expected) throw Error();

		if (input.description.type === 'offer' && input.id !== session?.id) {
			return await start(input);
		}

		if (!session || input.description.type !== 'answer' || input.id !== session.id || input.lan !== session.lan) {
			throw Error();
		}

		await peer.setRemoteDescription(input.description);
		if (!$('#room').hidden) return;

		$('#switch-mode').hidden = $('#local-only').hidden = true;
		selectTab($('#tab-a'));
		$('#tab-b').disabled = $('#scan').disabled = $('#paste-reply').disabled = true;
		$('#scan').textContent = 'Connecting…';
	}
	catch {
		error(
			expected === 'offer'
				? 'Use the invite from Device A.'
				: 'Invalid or mismatched pairing link. Use the reply for this invitation.',
		);
	}
}

window.addEventListener('hashchange', (event) => {
	if (!location.hash) return;

	history.replaceState(null, '', location.pathname);
	if (!$('#room').hidden) {
		notify('End this session before opening another invitation.');
		return;
	}

	accept(event.newURL);
});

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
	|| !AbortSignal.timeout
) {
	$('#pair').hidden = true;
	error("Update your browser to use Peero's QR codes and pairing links.");
}
else if (joining) {
	$('#pair').hidden = true;
	accept(initial);
}
else {
	start(null, new URL(initial).searchParams.get('lan') !== '0');
}
