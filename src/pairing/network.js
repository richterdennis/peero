const privateIPv4 = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/;

function kind(address) {
	if (address.endsWith('.local')) return 'mDNS';
	if (privateIPv4.test(address)) return 'LAN IPv4';
	return address.includes(':') ? 'IPv6' : 'other IPv4';
}

function candidate(line) {
	const [, , protocol, , address, , , type] = line.split(' ');
	return { protocol: protocol.toLowerCase(), type, address };
}

export function isLanCandidate(line) {
	const c = candidate(line);
	return c.protocol === 'udp' && c.type === 'host'
		&& ['LAN IPv4', 'mDNS'].includes(kind(c.address));
}

// Keep the browser's own credentials and ports. Only narrow the routes we
// advertise to the other browser, never invent a candidate or IP address.
export function lanDescription({ type, sdp }) {
	let found = false;
	const lines = sdp.split('\r\n').filter((line) => {
		if (!line.startsWith('a=candidate:')) return true;

		if (!isLanCandidate(line)) return false;

		found = true;
		return true;
	});

	if (!found) throw new Error('No local network address available.');

	return { type, sdp: lines.join('\r\n') };
}

function routes(description) {
	const lines = description?.sdp.match(/^a=candidate:.*$/gm) ?? [];
	const labels = lines.map((line) => {
		const { type, address } = candidate(line);
		return type === 'srflx' ? 'STUN' : kind(address);
	});
	return [...new Set(labels)].join(' + ') || 'none';
}

// SDP does not include subnet masks. A /24 mismatch is a hint, not proof.
function privatePrefixes(description) {
	const lines = description?.sdp.match(/^a=candidate:.*$/gm) ?? [];
	return lines
		.map(candidate)
		.filter(
			(c) => c.type === 'host'
				&& c.protocol === 'udp'
				&& privateIPv4.test(c.address),
		)
		.map((c) => c.address.slice(0, c.address.lastIndexOf('.')));
}

export function iceConnected(peer) {
	return ['connected', 'completed'].includes(peer.iceConnectionState);
}

// Keep counts only. No raw addresses or session credentials go into diagnostics.
export async function collectChecks(peer, checks) {
	const stats = await peer.getStats();
	const pairs = Array.from(stats.values()).filter(
		(s) => s.type === 'candidate-pair',
	);

	if (pairs.some((pair) => pair.state === 'succeeded')) checks.reached = true;

	for (const [label, field] of Object.entries({
		sent: 'requestsSent',
		received: 'requestsReceived',
		replies: 'responsesReceived',
	})) {
		// Not all browsers report every counter. Missing values are not zeros.
		const values = pairs.map((pair) => pair[field]).filter(Number.isFinite);
		if (values.length) {
			checks[label] = Math.max(
				checks[label] ?? 0,
				values.reduce((sum, n) => sum + n, 0),
			);
		}
	}
}

export function connectionError(peer, checks, attempt = {}) {
	const localDescription = attempt.description ?? peer.localDescription;
	const remoteDescription = attempt.offer ?? peer.remoteDescription;
	const local = routes(localDescription);
	const remote = routes(remoteDescription);
	const details = {
		'This device': local,
		'Other device': remote,
		'ICE state': peer.iceConnectionState,
		'Checks sent': checks.sent ?? 'Unknown',
		'Checks received': checks.received ?? 'Unknown',
		'Replies': checks.replies ?? 'Unknown',
	};

	if (checks.reached || iceConnected(peer)) {
		return {
			title: 'The data channel did not open',
			message: 'The devices reached each other. Start over on both devices and exchange fresh codes.',
			details,
		};
	}

	const title = peer.localDescription?.type === 'answer'
		? 'Device A did not connect'
		: 'Could not connect to Device B';
	const retry = attempt.lan ? 'Try a custom STUN server' : 'Try a new LAN-only invite';
	const failure = (message) => ({ title, message, details, retry });

	if (attempt.lan) {
		const left = privatePrefixes(localDescription);
		const right = privatePrefixes(remoteDescription);
		if (left.length && right.length && !left.some((prefix) => right.includes(prefix))) {
			return failure('The devices advertised different IPv4 ranges. Check for guest Wi-Fi, a second router or a VPN.');
		}
	}

	if (checks.sent && checks.replies === 0 && checks.received === 0) {
		return failure('No checks came back. Try connecting both devices to the same trusted network and start over.');
	}

	if (local === 'mDNS' && remote === 'mDNS') {
		return failure('Only local device names were available. Check that both browsers can discover devices on the network.');
	}

	return failure('Start over on both devices and exchange fresh codes. Keep both tabs open while connecting.');
}
