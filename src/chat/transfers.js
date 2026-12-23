import { action, fileInfo, images } from './chat.js';
import { openDestination } from './folder.js';

const MiB = 1024 ** 2;
const threshold = 50 * MiB;
const memoryBudget = 100 * MiB;
const chunk = 16384;
const batch = MiB;

function sizeLabel(n) {
	if (n < 1024) return `${Math.round(n)} B`;
	if (n < MiB) return `${(n / 1024).toFixed(1)} KiB`;
	if (n >= 1024 * MiB) return `${(n / (1024 * MiB)).toFixed(2)} GiB`;
	return `${(n / MiB).toFixed(2)} MiB`;
}

function timeLeft(seconds) {
	if (seconds < 60) return `${seconds}s`;

	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
	return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function fileRow(entry, mine, name, size) {
	const row = entry(mine, fileInfo(name, sizeLabel(size)));
	const { actions } = row;
	const bar = document.createElement('progress');

	bar.max = size || 1;
	bar.hidden = true;
	bar.setAttribute('aria-label', name);
	row.item.insertBefore(bar, actions);

	function buttons(options, hint) {
		actions.replaceChildren();
		if (hint) {
			const note = document.createElement('p');
			note.textContent = hint;
			actions.append(note);
		}

		for (const [label, handler] of Object.entries(options)) {
			actions.append(action(label, handler));
		}
	}

	let sampledAt, sampledBytes = 0, speed = 0;
	function progress(done) {
		bar.hidden = false;
		bar.value = done;

		// Group fast batches and give recent throughput more weight than old samples.
		const now = performance.now();
		sampledAt ??= now;

		const elapsed = now - sampledAt;
		if (elapsed >= 500) {
			const rate = (done - sampledBytes) * 1000 / elapsed;
			speed = speed ? speed * 0.7 + rate * 0.3 : rate;
			sampledAt = now;
			sampledBytes = done;
		}

		const stats = speed
			? ` · ${sizeLabel(speed)}/s · ${timeLeft(Math.ceil((size - done) / speed))} left`
			: '';

		row.update(
			`${(mine ? 'Sending ' : 'Receiving ') + Math.floor((done * 100) / size)}%${stats}`,
		);
	}

	function finish(status) {
		buttons({});
		bar.remove();
		row.update(status);
	}

	return { ...row, buttons, progress, finish };
}

// Each direction has one active file. Only a pull authorizes the next batch.
// The receiver waits for disk writes before requesting more data.
export function transfers(entry, send, changed) {
	const queue = [];
	const urls = [];
	const downloads = new Map();
	let outgoing, incoming, folder;
	let savingEarlier = false;
	let buffered = 0;

	function objectUrl(blob) {
		const url = URL.createObjectURL(blob);
		urls.push(url);
		return url;
	}

	function next() {
		outgoing = queue.shift();
		changed();
		if (!outgoing) return;

		const job = outgoing;
		const { file, row, id } = job;

		row.update('Waiting for receiver');
		row.buttons({ Cancel: () => stop(job) });

		send({
			type: 'file',
			id,
			name: file.name,
			size: file.size,
		});
	}

	function stop(job, failed = false) {
		if (outgoing !== job) return;

		send({ type: 'stop', id: job.id, failed });
		job.row.finish(failed ? 'Read failed' : 'Canceled');
		next();
	}

	async function pull(id, offset) {
		const job = outgoing;
		if (!job || job.id !== id) return;

		const { file, row } = job;
		if (job.reading || offset !== job.done || offset >= file.size) {
			throw Error();
		}

		job.reading = true;
		row.progress(offset);

		let bytes;
		try {
			const part = file.slice(offset, offset + batch);
			bytes = part.bytes
				? await part.bytes()
				: new Uint8Array(await part.arrayBuffer());

			if (bytes.byteLength !== Math.min(batch, file.size - offset)) {
				throw Error();
			}
		}
		catch {
			return stop(job, true);
		}

		if (job !== outgoing) return;

		for (let i = 0; i < bytes.byteLength; i += chunk) {
			send(bytes.subarray(i, i + chunk));
		}

		job.done += bytes.byteLength;
		job.reading = false;
		if (job.done === file.size) row.finish('Waiting for confirmation');
	}

	function result(id, status) {
		if (!outgoing || outgoing.id !== id) return;

		const labels = new Map([
			['saved', 'Saved by peer'],
			['received', 'Delivered'],
			['declined', 'Declined'],
			['canceled', 'Canceled by peer'],
			['failed', 'Peer could not save file'],
			['unsupported', 'Receiver needs Chrome or Edge with direct saving'],
		]);
		if (!labels.has(status)) throw Error();

		outgoing.row.finish(labels.get(status));
		next();
	}

	function end(job, label, status) {
		if (incoming !== job) return;

		incoming = null;
		changed();
		job.row.finish(label);
		if (job.writer && status !== 'saved') job.writer.abort().catch(() => {});
		if (status) send({ type: 'result', id: job.id, status });
	}

	function request(job) {
		job.row.progress(job.done);
		job.remaining = Math.min(batch, job.size - job.done);
		send({ type: 'pull', id: job.id, offset: job.done });
	}

	async function accept(job, directory) {
		job.waiting = false;
		job.row.buttons({});
		job.row.update(directory ? 'Preparing to save…' : 'Choose a save location');

		try {
			let writer;
			if (directory) {
				writer = await openDestination(directory, job.name);
				job.destination = writer.handle;
			}
			else {
				const handle = await window.showSaveFilePicker({ suggestedName: job.name });
				if (job !== incoming) return;

				writer = await handle.createWritable();
			}

			if (job !== incoming) return await writer.abort();

			job.writer = writer;
		}
		catch (error) {
			if (job !== incoming) return;
			if (directory) return offerManualSave(job, 'Could not write to the destination folder. Choose another folder or save this file separately.');
			if (error.name === 'AbortError') return end(job, 'Declined', 'declined');
			return end(job, 'Could not open file', 'failed');
		}

		if (!job.size) return finishSave(job);

		job.row.buttons({ Cancel: () => end(job, 'Canceled', 'canceled') });
		request(job);
	}

	async function saveBlob(directory, name, blob) {
		const writer = await openDestination(directory, name);
		try {
			await writer.write(blob);
			await writer.close();
			return writer.handle;
		}
		catch (error) {
			await writer.abort();
			throw error;
		}
	}

	async function saveInMemory(job) {
		const blob = new Blob(job.parts, { type: 'application/octet-stream' });
		// The folder picker can finish while this file is already in transit.
		if (folder) {
			job.finalizing = true;
			changed();
			job.row.finish('Finishing save…');
			try {
				job.destination = await saveBlob(folder, job.name, blob);
			}
			catch {
				// Keep the received bytes available for a manual download.
			}

			if (job.destination) return saved(job);
			if (!job.row.item.isConnected) return;
		}

		const link = action('Save file');
		link.href = objectUrl(blob);
		link.download = job.name;
		downloads.set(link.href, { blob, name: job.name, row: job.row });
		link.onclick = () => {
			downloads.delete(link.href);
			changed();
		};

		buffered += job.size;
		end(job, job.finalizing ? 'Folder save failed · Save manually' : 'Received', 'received');
		job.row.actions.append(link);
		job.row.thumbnail(link.href, job.name, { onDownload: link.onclick });
	}

	async function saveAll(directory) {
		let saved = 0, failed = 0;
		savingEarlier = true;
		changed();
		for (const [url, { name, blob, row }] of [...downloads]) {
			if (directory !== folder) break;
			if (!downloads.has(url)) continue;

			try {
				row.update('Saving…');

				const handle = await saveBlob(directory, name, blob);
				downloads.delete(url);
				row.update(savedLabel(handle, name));
				saved++;
			}
			catch {
				row.update('Save failed');
				failed++;
			}
		}

		savingEarlier = false;
		changed();
		return { saved, failed };
	}

	function offer({ id, size, name }) {
		if (
			incoming
			|| !Number.isSafeInteger(size)
			|| size < 0
			|| typeof name !== 'string'
			|| name.length > 512
		) {
			throw Error();
		}

		// eslint-disable-next-line no-control-regex -- Strip control characters from file names.
		const unsafe = /[\\/\x00-\x1f\u202a-\u202e\u2066-\u2069]/g;
		const safe = name.replace(unsafe, '_') || 'download';
		const job = (incoming = {
			id,
			size,
			name: safe,
			done: 0,
			remaining: 0,
			parts: [],
			row: fileRow(entry, false, safe, size),
		});

		changed();

		if (folder) return accept(job, folder);
		if (!size) return saveInMemory(job);

		if (size < threshold && buffered + size <= memoryBudget) {
			job.row.buttons({ Cancel: () => end(job, 'Canceled', 'canceled') });
			return request(job);
		}

		const hint = size >= threshold
			? `Files of ${threshold / MiB} MiB or more are saved directly to disk.`
			: `This file would exceed the chat’s ${memoryBudget / MiB} MiB memory limit. Save it directly to disk to receive it.`;
		offerManualSave(job, hint);
	}

	function offerManualSave(job, hint) {
		if (typeof window.showSaveFilePicker !== 'function') {
			return end(
				job,
				'Direct saving requires Chrome or Edge on desktop',
				'unsupported',
			);
		}

		job.waiting = true;
		job.row.update('Incoming file');
		job.row.buttons({
			'Accept & save': () => accept(job),
			'Decline': () => end(job, 'Declined', 'declined'),
		}, hint);
	}

	async function receive(data) {
		const job = incoming;
		// Ordered bytes already in flight after cancellation precede the next offer.
		if (!job) return;

		if (!job.remaining || data.byteLength !== Math.min(chunk, job.remaining)) {
			throw Error();
		}

		job.parts.push(data);
		job.remaining -= data.byteLength;
		if (job.remaining) return;

		const length = Math.min(batch, job.size - job.done);
		if (job.writer) {
			try {
				await job.writer.write(new Blob(job.parts));
				if (job !== incoming) return;

				job.parts = [];
			}
			catch {
				return end(job, 'Write failed', 'failed');
			}
		}

		job.done += length;
		if (job.done < job.size) return request(job);
		if (!job.writer) return saveInMemory(job);

		return finishSave(job);
	}

	function savedLabel(handle, name) {
		return handle && handle.name !== name ? `Saved as ${handle.name}` : 'Saved to disk';
	}

	async function finishSave(job) {
		// All bytes are local. Only the writer can determine the final result.
		job.finalizing = true;
		changed();
		job.row.finish('Finishing save…');
		try {
			await job.writer.close();
		}
		catch {
			return end(job, 'Save failed', 'failed');
		}

		return saved(job);
	}

	async function saved(job) {
		end(job, savedLabel(job.destination, job.name), 'saved');
		if (job.destination && job.size < threshold && images.test(job.name)) {
			// A preview failure cannot change the result of a completed write.
			const file = await job.destination.getFile().catch(() => null);
			if (file && job.row.item.isConnected) job.row.thumbnail(objectUrl(file), file.name);
		}
	}

	return {
		setFolder(directory) {
			folder = directory;
			if (folder && incoming?.waiting) accept(incoming, folder);
		},
		saveAll,
		get savingEarlier() {
			return savingEarlier;
		},
		get active() {
			return !!(outgoing || (incoming && !incoming.finalizing));
		},
		get awaitingDownload() {
			return downloads.size;
		},
		enqueue(id, file) {
			const row = fileRow(entry, true, file.name, file.size);
			if (file.size < threshold && images.test(file.name)) {
				row.thumbnail(objectUrl(file), file.name, {
					temporary: true,
				});
			}

			row.update('Queued');
			queue.push({ id, file, row, done: 0 });
			if (!outgoing) next();
		},
		offer,
		receive,
		pull,
		result,
		stop(id, failed) {
			if (incoming && incoming.id === id && !incoming.finalizing) {
				end(
					incoming,
					failed ? 'Sender could not read file' : 'Canceled by peer',
				);
			}
		},
		dispose() {
			folder = null;
			downloads.clear();
			for (const url of urls) URL.revokeObjectURL(url);
		},
		close() {
			if (incoming && !incoming.finalizing) end(incoming, 'Interrupted');
			outgoing?.row.finish('Delivery unconfirmed');
			outgoing = null;
			changed();
			for (const job of queue.splice(0)) job.row.finish('Not sent');
		},
	};
}
