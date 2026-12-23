import { prepareRecovery } from './pair.js';

// Keep one ordered stream for the chat even if Chrome retires the underlying
// WebRTC connection.
export function session(peer, channel, attempt, status, closed) {
	const stream = new EventTarget();
	const lifetime = new AbortController();
	const { signal } = lifetime;
	const pending = [];
	let received = 0, acknowledged = 0;
	const routes = new Map();
	const { iceServers } = peer.getConfiguration();
	const local = attempt.offer ? 'b' : 'a';
	const remote = attempt.offer ? 'a' : 'b';
	let resumeTimer, handshakeTimer, reverseTimer;
	let certificate, fingerprint, identity;
	let away = false, interrupted = false, switching = false;
	stream.readyState = 'open';

	function control(kind, value) {
		channel.send(JSON.stringify({ type: 'recovery', kind, value }));
	}

	// Receipts and visibility are sent again on the next transport. A racing
	// close must not end the session or discard the last received chunk.
	function update(kind, value) {
		try {
			control(kind, value);
		}
		catch {
			queueMicrotask(check);
		}
	}

	// Pin a session-specific WebRTC certificate over the original channel.
	// A fresh QR exchange must never replay queued files to a different peer.
	async function shareIdentity() {
		try {
			identity ??= RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' });

			const current = await identity;
			if (signal.aborted || switching) return;

			const hash = current.getFingerprints().find(({ algorithm }) => algorithm === 'sha-256');
			control('identity', hash.value.toUpperCase());
			certificate = current;
			if (interrupted) check();
		}
		catch {
			// Direct standby routes still work without certificate reuse.
		}
	}

	stream.canResume = () => !!(certificate && fingerprint && !signal.aborted);
	stream.configuration = () => ({ certificates: [certificate], iceServers });
	stream.matches = ({ sdp }) => {
		const hashes = sdp.split(/\r?\n/).filter((line) => /^a=fingerprint:/i.test(line));
		return stream.canResume() && hashes.length === 1 && hashes[0] === `a=fingerprint:sha-256 ${fingerprint}`;
	};

	stream.resume = (connection, data, first) => {
		const next = { peer: connection, direction: 'qr' };
		routes.set(next.direction, next);
		replace(next, data, first);
	};

	function discard() {
		for (const route of routes.values()) route.peer.close();
		routes.clear();
	}

	function hasStandby() {
		return !!(routes.get(local)?.start || routes.get(remote)?.start || routes.get('auto')?.start);
	}

	function lost(route) {
		if (routes.get(route.direction) !== route) return;

		routes.delete(route.direction);
		route.peer.close();
		check();
	}

	function detach() {
		channel.onclose = channel.onmessage = null;
		peer.oniceconnectionstatechange = peer.onconnectionstatechange = null;
	}

	function stop() {
		lifetime.abort();
		clearTimeout(resumeTimer);
		clearTimeout(reverseTimer);
		clearTimeout(handshakeTimer);
		discard();
		detach();
		pending.length = 0;
		stream.readyState = 'closed';
		channel.close();
	}

	function finish() {
		if (signal.aborted) return;

		stop();
		peer.close();
		stream.dispatchEvent(new Event('close'));
		closed();
	}

	stream.close = finish;
	stream.leave = () => {
		if (signal.aborted) return;

		if (channel.readyState === 'open') {
			try {
				channel.send(JSON.stringify({ type: 'leave' }));
			}
			catch {
				// The browser may already have stopped the transport.
			}
		}

		stop();
		if (channel.readyState === 'closed') {
			peer.close();
		}
		else {
			const timer = setTimeout(() => peer.close(), 1000);
			channel.onclose = () => {
				clearTimeout(timer);
				peer.close();
			};
		}
	};

	function failed() {
		return peer.signalingState === 'closed' || peer.connectionState === 'failed'
			|| peer.iceConnectionState === 'failed' || channel.readyState !== 'open';
	}

	function start(route) {
		if (signal.aborted || !route?.start || route.started || document.hidden) return;

		route.started = true;
		route.start().catch(() => lost(route));
	}

	function retry() {
		start(routes.get(local));
		cancelReverse();
		checkStatus();
	}

	stream.retry = retry;

	function cancelReverse() {
		clearTimeout(reverseTimer);
		reverseTimer = undefined;
	}

	function checkStatus() {
		const route = routes.get(local);
		const canRetry = interrupted && !!route?.start && !route.started;
		const needsPeer = interrupted && !route && !!routes.get(remote)?.start;
		status(interrupted, canRetry, needsPeer, failed() && !hasStandby());

		// Once the channel is gone we can't hear the other tab's return.
		// Spend a separate attempt so a long absence still allows manual recovery.
		const automatic = routes.get('auto');
		if (!canRetry || !away || document.hidden || !automatic?.start || automatic.started) {
			cancelReverse();
		}
		else if (reverseTimer === undefined) {
			reverseTimer = setTimeout(() => {
				reverseTimer = undefined;
				start(automatic);
			}, 20000);
		}
	}

	function check() {
		if (signal.aborted) return;

		if (switching) {
			if (failed()) handshakeFailed();
			return;
		}

		interrupted = failed() || peer.connectionState === 'disconnected' || peer.iceConnectionState === 'disconnected';
		if (failed() && !hasStandby() && !stream.canResume()) return finish();

		if (failed() && !away) start(routes.get(local));
		checkStatus();
	}

	function handshakeFailed() {
		clearTimeout(handshakeTimer);
		switching = false;
		detach();
		peer.close();
		check();
	}

	function replace(next, data, first) {
		if (routes.get(next.direction) !== next || signal.aborted) return;

		switching = true;
		routes.delete(next.direction);
		discard();
		clearTimeout(resumeTimer);
		cancelReverse();
		detach();
		peer.close();
		peer = next.peer;
		channel = data;
		bind();
		stream.dispatchEvent(new Event('resuming'));
		// Once the new channel is open, both sides must exchange their positions
		// before any more application packets can be sent.
		handshakeTimer = setTimeout(handshakeFailed, 15000);
		try {
			control('resume', received);
			if (first) channel.onmessage(first);
		}
		catch {
			handshakeFailed();
		}
	}

	// Each direction owns a separate ICE transport. A failed outbound check
	// must leave the other device's passive route available indefinitely.
	function createStandby(direction) {
		const backup = new RTCPeerConnection({ iceServers });
		const next = { peer: backup, direction };
		routes.set(direction, next);

		if (attempt.offer) {
			// A chooses the first working channel. B waits for A's resume frame
			// so simultaneous attempts cannot select opposite connections.
			backup.addEventListener('datachannel', ({ channel: data }) => {
				data.onmessage = (event) => replace(next, data, event);
			}, { once: true });
		}
		else {
			const data = backup.createDataChannel('peero');
			data.onopen = () => replace(next, data);
		}

		backup.oniceconnectionstatechange = backup.onconnectionstatechange = () => {
			if (backup.connectionState === 'failed' || backup.iceConnectionState === 'failed') lost(next);
		};

		return next;
	}

	async function prepare(direction, link) {
		let next = routes.get(direction);
		try {
			next ??= createStandby(direction);
			next.preparing = true;

			const result = await prepareRecovery(next.peer, attempt, link, signal);
			if (next !== routes.get(direction) || signal.aborted) return;

			next.preparing = false;
			next.start = result.start;
			if (result.reply) control('description', { direction, link: result.reply });
			if (interrupted) check();
		}
		catch {
			if (next) lost(next);
		}
	}

	function prepareRoutes() {
		prepare('a');
		prepare('b');
		prepare('auto');
	}

	function connected() {
		// The previous channel may have dropped these updates before delivery.
		shareIdentity();
		if (document.hidden) update('away', true);
		if (!attempt.offer) prepareRoutes();
	}

	function handle({ kind, value }) {
		if (kind === 'identity' && !fingerprint && typeof value === 'string' && /^([A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(value)) {
			fingerprint = value;
			if (interrupted) check();
			return;
		}

		if (kind === 'description') {
			const { direction, link } = value ?? {};
			if (!['a', 'b', 'auto'].includes(direction) || typeof link !== 'string' || !link) return;

			const next = routes.get(direction);
			if (attempt.offer ? !!next : !next || next.start || next.preparing) return;

			prepare(direction, link);
			return;
		}

		if (kind === 'away') {
			away = value === true;
			if (interrupted) check();
			return;
		}

		if (kind !== 'ack' && kind !== 'resume') return;
		if (!Number.isSafeInteger(value) || value < acknowledged || value > acknowledged + pending.length) return finish();

		pending.splice(0, value - acknowledged);
		acknowledged = value;
		if (kind === 'resume' && switching) {
			clearTimeout(handshakeTimer);
			try {
				for (const packet of pending) channel.send(packet);
			}
			catch {
				return handshakeFailed();
			}

			switching = interrupted = away = false;
			status(false, false);
			connected();
		}
	}

	function bind() {
		channel.binaryType = 'arraybuffer';
		channel.onclose = peer.oniceconnectionstatechange = peer.onconnectionstatechange = check;
		channel.onmessage = (event) => {
			const data = event.data;
			try {
				if (typeof data === 'string' && data.startsWith('{"type":"recovery",')) {
					if (data.length > 5000) return finish();

					return handle(JSON.parse(data));
				}

				// Ordered delivery makes one cumulative receipt per half MiB
				// sufficient for file chunks. Control frames are never replayed.
				stream.onmessage(event);
				received++;
				if (received % 32 === 0 && !signal.aborted) update('ack', received);
			}
			catch {
				finish();
			}
		};
	}

	stream.send = (data) => {
		if (signal.aborted) return;

		if (pending.length >= 4096) throw Error();

		pending.push(data);
		if (switching) return;

		if (failed()) {
			if (!interrupted) check();
			return;
		}

		try {
			channel.send(data);
		}
		catch (error) {
			// Chrome can retire the data channel between the state check and send.
			if (!failed() || (!hasStandby() && !stream.canResume())) throw error;

			check();
		}
	};

	function visibility() {
		if (channel.readyState === 'open' && !switching) update('away', document.hidden);

		if (document.hidden) return cancelReverse();

		check();
		clearTimeout(resumeTimer);
		if (interrupted && !away && !switching) {
			resumeTimer = setTimeout(() => {
				if (interrupted && !away && !switching) retry();
			}, 1500);
		}
	}

	bind();
	connected();

	document.addEventListener('visibilitychange', visibility, { signal });
	window.addEventListener('pageshow', visibility, { signal });
	window.addEventListener('pagehide', (event) => {
		if (!event.persisted) stream.leave();
	}, { signal });

	return stream;
}
