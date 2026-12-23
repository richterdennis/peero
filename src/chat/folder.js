import { dialog, show } from '../ui/dialog.js';

const $ = (selector) => document.querySelector(selector);

// Serialize name selection across Peero tabs, including simultaneous batch saves.
function reserveName(directory, original) {
	return navigator.locks.request('peero-create-file', async () => {
		const name = original.replace(/[<>:"|?*]/g, '_').replace(/[ .]+$/, '') || 'download';
		const dot = name.lastIndexOf('.');
		const base = dot > 0 ? name.slice(0, dot) : name;
		const extension = dot > 0 ? name.slice(dot) : '';

		for (let i = 0; ; i++) {
			const candidate = i ? `${base} (${i})${extension}` : name;
			try {
				await directory.getFileHandle(candidate);
			}
			catch (error) {
				if (error.name === 'TypeMismatchError') continue;
				if (error.name !== 'NotFoundError') throw error;

				const handle = await directory.getFileHandle(candidate, { create: true });
				const file = await handle.getFile();
				if (file.size === 0) return { handle, modified: file.lastModified };
			}
		}
	});
}

// Opening a writable creates an empty directory entry before any bytes arrive.
// Only clean up our own unchanged placeholder, never a manually selected file.
export async function openDestination(directory, name) {
	const { handle, modified } = await reserveName(directory, name);
	let writer;

	async function unchanged() {
		const current = await directory.getFileHandle(handle.name);
		if (!await handle.isSameEntry(current)) return false;

		const file = await current.getFile();
		return file.size === 0 && file.lastModified === modified;
	}

	async function abort() {
		await writer?.abort().catch(() => {});
		try {
			if (await unchanged()) await directory.removeEntry(handle.name);
		}
		catch {
			// The folder may have been removed or its permission revoked.
		}
	}

	try {
		writer = await handle.createWritable();
	}
	catch (error) {
		await abort();
		throw error;
	}

	return {
		handle,
		abort,
		write: (blob) => writer.write(blob),
		async close() {
			if (!await unchanged()) throw new Error('Destination changed');

			await writer.close();
		},
	};
}

export function setupFolder(transfer, notify) {
	if (typeof window.showDirectoryPicker !== 'function') return;

	const choose = $('#choose-folder');
	const unset = $('#unset-folder');
	const save = $('#save-all .action');
	const label = choose.querySelector('span');
	$('#destination').hidden = false;

	unset.onclick = () => {
		transfer.setFolder(null);
		label.textContent = 'Set destination folder';
		choose.title = 'Choose a destination folder';
		unset.hidden = true;
		notify('Automatic saving turned off');
	};

	choose.onclick = async () => {
		let directory;
		try {
			directory = await window.showDirectoryPicker({ mode: 'readwrite' });
		}
		catch (error) {
			if (choose.isConnected && error.name !== 'AbortError') notify('Could not access that folder. Try another folder.');
			return;
		}

		if (!choose.isConnected) return;

		label.textContent = `Saving to ${directory.name}`;
		choose.title = `Change destination folder (${directory.name})`;
		unset.hidden = false;
		transfer.setFolder(directory);

		const count = transfer.awaitingDownload;
		if (!count) return;

		const signal = show('#save-all');
		$('#save-all p').textContent = `Save ${count === 1 ? 'the earlier file' : `all ${count} earlier files`} you haven’t downloaded to “${directory.name}”? New files save automatically either way.`;
		$('#save-all .outline').onclick = () => dialog.close();
		save.onclick = async () => {
			dialog.close();
			choose.disabled = true;
			try {
				const { saved, failed } = await transfer.saveAll(directory);
				if (!choose.isConnected || unset.hidden) return;

				notify(failed ? `${saved} saved. ${failed} could not be saved. Try another folder.` : `Saved ${saved} ${saved === 1 ? 'file' : 'files'} to ${directory.name}`);
			}
			finally {
				choose.disabled = false;
			}
		};

		signal.addEventListener('abort', () => save.onclick = null, { once: true });
	};
}
