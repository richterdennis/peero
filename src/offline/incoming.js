let pending;

export async function receiveShare(id) {
	const { port1, port2 } = new MessageChannel();
	const result = Promise.withResolvers();
	const timeout = setTimeout(() => result.resolve(), 5000);
	port1.onmessage = (event) => result.resolve(event.data);
	try {
		navigator.serviceWorker.controller.postMessage({ share: id }, [port2]);

		const items = await result.promise;
		if (!items) throw Error();

		const { files } = items;
		const value = (field) => typeof field === 'string' && field.trim() ? field : '';
		const url = value(items.url).trim();
		let text = value(items.text);
		if (url && !text.split(/\s+/).includes(url)) text = [text, url].filter(Boolean).join('\n');
		if (!text && !files.length) text = value(items.title);
		if (!text && !files.length) throw Error();

		if (text.length > document.querySelector('#message').maxLength) {
			files.push(new File([text], 'Shared text.txt', { type: 'text/plain' }));
			text = '';
		}

		pending = { files, text };

		const banner = document.querySelector('#incoming');
		banner.querySelector('strong').textContent = files.length > 1 ? `${files.length} files` : files[0]?.name || text;
		banner.querySelector('button').onclick = takeShare;
		banner.hidden = false;
	}
	finally {
		clearTimeout(timeout);
		port1.close();
	}
}

export function takeShare() {
	const items = pending;
	pending = undefined;

	const banner = document.querySelector('#incoming');
	banner.hidden = true;
	banner.querySelector('strong').textContent = '';
	return items;
}
