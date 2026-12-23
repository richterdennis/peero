import { collectChecks, connectionError, iceConnected, isLanCandidate } from './network.js';
import { dialog, show, preview } from '../ui/dialog.js';
import { session } from './session.js';
import { share } from '../chat/share.js';

const $ = (selector) => document.querySelector(selector);

export function watch(
	{
		peer: connection,
		channel: outgoing,
		startChecks,
	},
	attempt,
	{
		notify,
		copy,
		error,
		restart,
		reconnect,
		back,
		recovery,
	},
) {
	let channel, stream, slowTimer, sampling, chat;
	let finished = false;
	const checks = { reached: iceConnected(connection) };
	const sample = () => collectChecks(connection, checks).catch(() => {});
	const pairing = new AbortController();
	const { signal } = pairing;

	function showPairingStatus(message) {
		const status = $('#pairing-status');
		status.textContent = message;
		status.hidden = false;
		if (!attempt.offer) $('#new-invite').hidden = false;
	}

	function scheduleSlowConnectionHint() {
		if (slowTimer || signal.aborted) return;

		slowTimer = setTimeout(() => {
			if (!$('#pairing-status').hidden) return;

			showPairingStatus(attempt.offer
				? 'Still waiting. Make sure Device A has scanned this reply.'
				: 'Still connecting. If Device B shows “Connect from here”, tap it or keep waiting.');
		}, 30000);
	}

	// A new route can be useful, but the other device may already have scanned
	// this code. Leave the current exchange intact until the user starts over.
	function networkChanged() {
		if (!attempt.description) return;

		showPairingStatus('The network may have changed. If pairing stalls, start over on both devices for fresh codes.');
	}

	window.addEventListener('offline', networkChanged, { signal });
	window.addEventListener('online', networkChanged, { signal });

	const network = navigator.connection;
	const initialType = network?.type;
	network?.addEventListener('change', () => {
		// Browser bandwidth estimates also trigger change events.
		if (network.type !== initialType) networkChanged();
	}, { signal });

	connection.addEventListener('icecandidate', ({ candidate }) => {
		const line = candidate?.candidate;
		if (!line || !attempt.description || (attempt.lan && !isLanCandidate(line))) return;

		if (!attempt.description.sdp.split('\r\n').includes(`a=${line}`)) networkChanged();
	}, { signal });

	function enableReverseChecks() {
		const button = $('#start-checks');
		const hint = $('#reverse-checks p');
		$('#reverse-checks').hidden = false;
		hint.textContent = 'After Device A scans the reply, tap Connect from here if the devices are still waiting.';
		button.disabled = false;
		button.ariaBusy = 'false';
		button.textContent = 'Connect from here';

		async function run() {
			if (finished || button.disabled || !$('#room').hidden) return;

			scheduleSlowConnectionHint();
			hint.textContent = 'Keep both devices open until connected.';
			button.disabled = true;
			button.ariaBusy = 'true';
			button.textContent = 'Checking connection…';
			try {
				await startChecks();
			}
			catch {
				if ($('#room').hidden) close();
			}
		}

		button.onclick = run;
	}

	function stopPairing() {
		pairing.abort();
		clearTimeout(slowTimer);
		clearInterval(sampling);
	}

	function stopWatching() {
		finished = true;
		stopPairing();
	}

	function dispose() {
		stopWatching();
		if (chat) $('#confirm a').onclick = null;
		chat?.dispose();
		chat = null;
		if (stream) stream.leave();
		else connection.close();
	}

	connection.oniceconnectionstatechange = () => {
		if (finished) return;
		if (connection.iceConnectionState === 'failed') return close();

		if (
			connection.iceConnectionState === 'checking'
			&& !sampling
			&& $('#room').hidden
		) {
			sampling = setInterval(sample, 1000);
		}

		if (iceConnected(connection)) {
			checks.reached = true;
		}
	};

	async function close() {
		if (finished) return;

		stopWatching();

		if (!chat) {
			dialog.close();
			$('#pair').hidden = true;
			await sample();
			if (connection.signalingState === 'closed') return;

			const failure = connectionError(connection, checks, attempt);
			if (recovery) delete failure.retry;
			error(failure);
		}
		else {
			back();
			$('#status').textContent = 'Disconnected';
			$('#status').ariaBusy = 'false';
			$('#room').classList.add('offline');
			showRecovery(false, false);
			$('#leave span').textContent = 'Start over';
			$('#composer').hidden = true;
		}

		connection.close();
	}

	connection.onconnectionstatechange = () => {
		if (connection.connectionState === 'failed') close();
	};

	function showRecovery(canRetry, needsPeer) {
		const resume = stream.canResume();
		$('#recovery').hidden = false;
		$('#reconnect').hidden = !canRetry;
		$('#recovery-hint').hidden = !needsPeer || !resume;
		$('#recovery-message').hidden = needsPeer && resume;
		$('#recovery-message').textContent = !resume
			? 'Pair again to start a new chat.'
			: canRetry ? 'Keep Peero open on both devices.' : 'Still waiting? Use QR codes on both devices to resume this chat.';
		$('#resume-qr').className = canRetry ? 'outline' : 'primary';
		$('#resume-qr span').textContent = resume ? 'Use QR codes' : 'Pair again';
	}

	function status(reconnecting, canRetry, needsPeer = false, exhausted = false) {
		$('#status').ariaBusy = String(reconnecting && !exhausted);
		$('#status').textContent = exhausted ? 'Connection lost' : reconnecting ? 'Reconnecting…' : 'Connected';
		$('#room').classList.toggle('offline', exhausted);
		if (reconnecting) {
			showRecovery(canRetry, needsPeer);
		}
		else {
			back();
			$('#recovery').hidden = true;
		}

		chat.setReconnecting(reconnecting);
	}

	function refreshWarning() {
		if (!chat || !dialog.open || $('#confirm').hidden) return;

		const warning = $('#confirm p');
		const text = chat.leaveWarning();
		if (warning.textContent !== text) warning.textContent = text;
	}

	function open(first) {
		if (finished) return;

		if (recovery) {
			if (!recovery.matches(connection.remoteDescription)) return close();

			stopWatching();
			back(true);
			recovery.resume(connection, channel, first);
			return;
		}

		stopPairing();
		dialog.close();

		$('#error').hidden = $('#pair').hidden = true;
		$('#room').hidden = false;
		stream = session(connection, channel, attempt, status, close);
		stream.addEventListener('resuming', () => {
			back();
			$('#recovery').hidden = true;
		});

		$('#reconnect').onclick = stream.retry;
		$('#resume-qr').onclick = () => {
			if (stream.canResume()) reconnect(stream, attempt);
			else $('#leave').click();
		};

		chat = share(stream, notify, copy, preview, refreshWarning);
		$('#leave').onclick = $('.brand').onclick = (event) => {
			event.preventDefault();
			$('#confirm p').textContent = chat.leaveWarning();

			const fresh = event.currentTarget === $('#leave') && stream.readyState === 'closed';
			$('#confirm a').textContent = fresh ? 'Pair again' : 'End session';
			show('#confirm', fresh ? 'Start a new chat?' : undefined);
		};

		$('#confirm a').onclick = (event) => {
			event.preventDefault();
			stream.leave();
			dialog.close();
			restart();
		};
	}

	function attach(dataChannel) {
		channel = dataChannel;
		channel.onclose = close;
		if (recovery && attempt.offer) {
			channel.onmessage = open;
			return;
		}

		if (channel.readyState === 'open') open();
		else channel.onopen = () => open();
	}

	connection.addEventListener('signalingstatechange', () => {
		if (
			connection.signalingState === 'stable'
			&& connection.remoteDescription?.type === 'answer'
			&& !finished
			&& $('#room').hidden
		) {
			scheduleSlowConnectionHint();
		}
	});

	if (outgoing) attach(outgoing);
	else connection.addEventListener('datachannel', (event) => attach(event.channel), { once: true, signal });

	if (startChecks) enableReverseChecks();
	else if (attempt.offer) scheduleSlowConnectionHint();

	return dispose;
}
