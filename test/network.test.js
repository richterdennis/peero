import test from 'node:test';
import assert from 'node:assert/strict';
import {
	lanDescription,
	collectChecks,
	connectionError,
} from '../src/pairing/network.js';

test('LAN retry advertises only local UDP candidates and preserves SDP attributes', () => {
	const header = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
	const local =
		'a=candidate:1 1 udp 234 192.168.1.2 45345 typ host\r\na=candidate:2 1 UDP 234 device.local 45345 typ host\r\n';
	const extras =
		'a=candidate:3 1 udp 123 203.0.113.8 45235 typ srflx\r\na=candidate:4 1 tcp 345 10.1.2.3 9 typ host\r\na=candidate:5 1 udp 123 2001:db8::8 45234 typ host\r\n';
	const end = 'a=end-of-candidates\r\n';
	assert.equal(
		lanDescription({ sdp: header + local + extras + end }).sdp,
		header + local + end,
	);

	assert.throws(
		() => lanDescription({ sdp: header + extras + end }),
		/No local network/,
	);
});

test('network diagnostics keep counts after failed pairs disappear and omit addresses', async () => {
	const checks = {};
	const peer = {
		getStats: async () => new Map([['one', { type: 'candidate-pair', requestsSent: 8 }]]),
		localDescription: {
			sdp: 'a=candidate:1 1 udp 234 192.168.1.2 45345 typ host\r\n',
		},
		iceConnectionState: 'failed',
	};

	await collectChecks(peer, checks);
	peer.getStats = async () => new Map();
	await collectChecks(peer, checks);

	const failure = connectionError(peer, checks);
	assert.equal(failure.details['This device'], 'LAN IPv4');
	assert.equal(failure.details['Checks sent'], 8);
	assert.equal(failure.details['Checks received'], 'Unknown');
	assert.doesNotMatch(JSON.stringify(failure), /192\.168/);
});

test('distinguish different IPv4 ranges from unanswered same-range checks', () => {
	const description = (ip) => ({
		sdp: `a=candidate:1 1 udp 234 ${ip} 45345 typ host\r\n`,
	});
	const peer = {
		localDescription: description('192.168.1.30'),
		remoteDescription: description('192.168.2.33'),
		iceConnectionState: 'failed',
	};

	const checks = { sent: 234, received: 0, replies: 0 };
	assert.match(connectionError(peer, checks, { lan: true }).message, /different IPv4 ranges/);
	assert.match(connectionError(peer, checks, { lan: false }).message, /No checks came back/);
	peer.remoteDescription = description('192.168.1.39');
	assert.match(connectionError(peer, checks, { lan: true }).message, /No checks came back/);
	assert.doesNotMatch(JSON.stringify(connectionError(peer, checks)), /192\.168/);
});
