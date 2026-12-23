import {
	createElement,
	Copy,
	ExternalLink,
	Download,
	X,
	FileText,
	FileImage,
	FileArchive,
	FileVideo,
	FileAudio,
} from 'lucide';

export const images = /\.(avif|gif|jpe?g|png|webp)$/i;

const icons = {
	Copy,
	'Open link': ExternalLink,
	'Save file': Download,
	'Accept & save': Download,
	'Decline': X,
	'Cancel': X,
};

export function action(label, handler) {
	const element = document.createElement(handler ? 'button' : 'a');
	element.className = 'action';
	element.append(createElement(icons[label]), label);
	if (handler) element.onclick = handler;
	return element;
}

export function fileInfo(name, size) {
	const icon = images.test(name)
		? FileImage
		: /\.(mp4|webm|mov)$/i.test(name)
			? FileVideo
			: /\.(mp3|wav|flac)$/i.test(name)
				? FileAudio
				: /\.(rar|zip|7z|tar|gz)$/i.test(name)
					? FileArchive
					: FileText;

	const info = document.createElement('div');
	info.className = 'file-info';

	const title = document.createElement('strong');
	title.dir = 'auto';
	title.textContent = name;

	const detail = document.createElement('span');
	detail.textContent = size;

	info.append(createElement(icon), title, detail);

	return info;
}

export function chat(copy, preview) {
	const feed = document.querySelector('#feed');
	const latest = document.querySelector('#latest');
	const clock = new Intl.DateTimeFormat(undefined, {
		hour: '2-digit',
		minute: '2-digit',
	});

	let following = true;
	let lastTop = 0;

	function scroll() {
		if (!following) return;

		latest.hidden = true;
		feed.scrollTop = feed.scrollHeight;
		lastTop = feed.scrollTop;
	}

	feed.onscroll = () => {
		const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;
		if (nearBottom || feed.scrollTop < lastTop) following = nearBottom;
		lastTop = feed.scrollTop;
		latest.hidden = following;
	};

	latest.onclick = () => {
		following = true;
		scroll();
	};

	const resize = new ResizeObserver(scroll);
	resize.observe(feed);
	function entry(mine, value) {
		document.querySelector('#empty').hidden = true;
		if (mine) following = true;

		const item = document.createElement('article');
		if (mine) item.className = 'mine';

		const meta = document.createElement('div');
		meta.className = 'meta';

		const label = document.createElement('small');
		const time = document.createElement('time');
		const now = new Date();
		time.dateTime = now.toISOString();
		time.textContent = clock.format(now);
		meta.append(label, time);

		const actions = document.createElement('div');
		actions.className = 'actions';
		item.append(meta, value, actions);
		feed.append(item);
		resize.observe(item);

		scroll();

		function update(status) {
			label.textContent = `${mine ? 'You' : 'Peer'} · ${status}`;
		}

		function thumbnail(url, name, { temporary = false, onDownload } = {}) {
			if (!images.test(name)) return;

			const image = document.createElement('img');
			image.alt = name;
			image.decoding = 'async';

			const button = document.createElement('button');
			button.className = 'thumbnail';
			button.setAttribute('aria-label', `View ${name}`);
			button.onclick = () => preview(url, name, onDownload);
			button.append(image);

			image.onload = () => {
				item.insertBefore(button, value);
				scroll();
			};

			if (temporary) image.onerror = () => URL.revokeObjectURL(url);
			image.src = url;
		}

		return { item, actions, update, thumbnail };
	}

	function showText(mine, text) {
		const body = document.createElement('div');
		body.className = 'text';
		body.dir = 'auto';
		body.textContent = text;

		const row = entry(mine, body);
		row.actions.append(action('Copy', (event) => copy(text, event.currentTarget)));

		if (/^https?:\/\/\S+$/i.test(text) && URL.canParse(text)) {
			const link = action('Open link');
			link.href = text;
			link.target = '_blank';
			link.rel = 'noopener noreferrer';
			row.actions.prepend(link);
		}

		return row;
	}

	return { entry, showText, dispose: () => resize.disconnect() };
}
