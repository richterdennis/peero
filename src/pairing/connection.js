import { collectChecks, connectionError } from './network.js';
import { dialog, show, preview } from '../ui/dialog.js';
import { share } from '../chat/share.js';

const $ = (selector) => document.querySelector(selector);

export function watch(connection, attempt, { notify, copy, error, restart }) {
	let channel, timeout, disconnectTimer, sampling, reverseTimer, disposeChat;
	let finished = false;
	const checks = {};
	const sample = () => collectChecks(connection, checks).catch(() => {});

	function startTimeout() {
		if (finished) return;

		clearTimeout(timeout);
		timeout = setTimeout(close, 30000);
	}

	function enableReverseChecks(startChecks) {
		const button = $('#start-checks');
		const hint = $('#reverse-checks p');
		$('#reverse-checks').hidden = false;
		hint.textContent = attempt.lan
			? 'Device B also checks the connection automatically after five seconds. You can start sooner.'
			: 'After Device A scans the reply, tap Connect from here if the devices are still waiting.';
		button.disabled = false;
		button.textContent = 'Connect from here';

		async function run() {
			if (finished || button.disabled || !$('#room').hidden) return;

			clearTimeout(reverseTimer);
			hint.textContent = 'Keep both devices open until connected.';
			button.disabled = true;
			button.textContent = 'Checking connection…';
			try {
				await startChecks();
			}
			catch {
				if ($('#room').hidden) close();
			}
		}

		// Across networks, outbound ICE checks can fail before A scans the reply.
		// B can still respond to incoming checks while waiting for confirmation.
		button.onclick = run;
		if (attempt.lan) reverseTimer = setTimeout(run, 5000);
	}

	function stopWatching() {
		finished = true;
		clearTimeout(reverseTimer);
		clearTimeout(timeout);
		clearInterval(sampling);
		clearTimeout(disconnectTimer);
		window.removeEventListener('pagehide', leave);
	}

	function dispose() {
		stopWatching();
		$('#confirm a').onclick = null;
		disposeChat?.();
		// Give an outgoing leave message time to drain without delaying the new UI.
		if (channel?.readyState === 'closing') {
			const timer = setTimeout(() => connection.close(), 1000);
			channel.onclose = () => {
				clearTimeout(timer);
				connection.close();
			};

			return;
		}

		connection.close();
	}

	connection.oniceconnectionstatechange = () => {
		if (finished) return;

		if (
			connection.iceConnectionState === 'checking'
			&& !sampling
			&& $('#room').hidden
		) {
			sampling = setInterval(sample, 1000);
		}

		if (['connected', 'completed'].includes(connection.iceConnectionState)) {
			checks.reached = true;
		}
	};

	function leave() {
		if (channel?.readyState === 'open') {
			channel.send(JSON.stringify({ type: 'leave' }));
		}

		channel?.close();
	}

	async function close() {
		if (finished) return;

		stopWatching();

		if ($('#room').hidden) {
			dialog.close();
			$('#pair').hidden = true;
			await sample();
			if (connection.signalingState === 'closed') return;

			error(
				connectionError(connection, checks, attempt.description, attempt.offer),
			);

			$('#retry-mode').hidden = checks.reached === true;
			$('#retry-mode').href = attempt.lan ? '?lan=0' : '?lan=1';
			$('#retry-mode').textContent = attempt.lan
				? 'Try a custom STUN server'
				: 'Try a new LAN-only invite';
		}
		else {
			$('#status').textContent = 'Disconnected';
			$('#room').classList.add('offline');
			$('#leave span').textContent = 'Start over';
			$('#composer').hidden = true;
		}

		connection.close();
	}

	connection.onconnectionstatechange = () => {
		if (finished) return;

		if (connection.connectionState === 'failed') close();
		if (connection.connectionState === 'disconnected' && !$('#room').hidden) {
			clearTimeout(disconnectTimer);
			$('#status').textContent = 'Reconnecting…';
			disconnectTimer = setTimeout(close, 10000);
		}

		if (connection.connectionState === 'connected') {
			clearTimeout(disconnectTimer);
			$('#status').textContent = 'Connected';
		}
	};

	function open() {
		if (finished) return;

		clearTimeout(reverseTimer);
		clearInterval(sampling);
		window.addEventListener('pagehide', leave, { once: true });
		clearTimeout(timeout);
		dialog.close();

		$('#error').hidden = $('#pair').hidden = true;
		$('#room').hidden = false;
		$('.brand').onclick = (event) => {
			event.preventDefault();
			show('#confirm');
		};

		$('#confirm a').onclick = (event) => {
			event.preventDefault();
			leave();
			dialog.close();
			restart();
		};

		disposeChat = share(channel, notify, copy, preview);
	}

	function attach(dataChannel) {
		channel = dataChannel;
		channel.onclose = close;
		if (channel.readyState === 'open') open();
		else channel.onopen = open;
	}

	connection.addEventListener('signalingstatechange', () => {
		if (
			connection.signalingState === 'stable'
			&& connection.remoteDescription?.type === 'answer'
			&& !finished
			&& $('#room').hidden
		) {
			startTimeout();
		}
	});

	return { attach, dispose, enableReverseChecks };
}
