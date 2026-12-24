import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { preview } from 'vite';
import { chromium } from 'playwright-core';
import jsQR from 'jsqr';
import { lanDescription } from '../src/pairing/network.js';

async function readCode(page) {
	await page.waitForSelector('#enlarge:enabled');

	const { width, pixels } = await page.locator('#qr').evaluate((canvas) => ({
		width: canvas.width,
		pixels: Array.from(
			canvas
				.getContext('2d')
				.getImageData(0, 0, canvas.width, canvas.height)
				.data.filter((_, i) => i % 4 === 0),
		),
	}));
	return jsQR(
		Uint8ClampedArray.from(pixels.flatMap((n) => [n, n, n, 255])),
		width,
		width,
	).data;
}

async function scanCode(
	scanner,
	source,
	button,
	{ nativeMisses = false } = {},
) {
	await source.waitForSelector('#enlarge:enabled');

	const qr = await source
		.locator('#qr')
		.evaluate((canvas) => canvas.toDataURL());
	await scanner.evaluate(
		async ({ url, nativeMisses }) => {
			window.misses = 0;
			window.BarcodeDetector = nativeMisses
				? class {
					async detect() {
						window.misses++;
						return [];
					}
				}

				: undefined;

			const image = new Image();
			image.src = url;
			await image.decode();
			navigator.mediaDevices.getUserMedia = async () => {
				const canvas = document.createElement('canvas');
				const portrait = window.innerWidth < 500;
				canvas.width = portrait ? 720 : 1280;
				canvas.height = portrait ? 1280 : 720;

				const stream = canvas.captureStream(10);
				const ctx = canvas.getContext('2d');
				ctx.fillStyle = '#bbb';
				ctx.fillRect(0, 0, canvas.width, canvas.height);
				// The former center crop cut off the finder patterns in both orientations.
				ctx.translate(portrait ? 360 : 272, portrait ? 1000 : 360);
				ctx.rotate(0.13);
				ctx.transform(1, 0.04, -0.02, 0.93, 0, 0);
				ctx.filter = 'blur(0.85px) contrast(75%)';
				ctx.drawImage(image, -215, -215, 430, 430);
				return stream;
			};
		},
		{ url: qr, nativeMisses },
	);

	await scanner.click(button);
}

async function paste(page, link) {
	await page.click(/^#1r?[aA]/.test(new URL(link).hash) ? '#paste-reply' : '#paste');
	await page.fill('#manual textarea', link);
	await page.click('#manual button');
}

let server, browser, url;
test.before(async () => {
	server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
	url = server.resolvedUrls.local[0];
	browser = await chromium.launch({
		channel: process.env.BROWSER_CHANNEL || 'msedge',
	});
	await mkdir('.test-output', { recursive: true });
});

test.after(async () => {
	await browser?.close();
	await server?.close();
});

async function pageFor(t, options) {
	const page = await browser.newPage(options);
	const errors = [];
	page.setDefaultTimeout(12000);
	page.on('pageerror', (err) => errors.push(err.message));
	t.after(async () => {
		await page.close();
		assert.deepEqual(errors, []);
	});

	return page;
}

async function pair(t) {
	const host = await pageFor(t);
	const guest = await pageFor(t, { viewport: { width: 375, height: 812 } });
	await host.goto(url);
	await guest.goto(await readCode(host));
	await paste(host, await readCode(guest));
	for (const page of [host, guest]) await page.waitForSelector('#room');
	return { host, guest };
}

test('mobile browser tabs offer installation and installed phones start on Device B', async (t) => {
	for (const [mobile, standalone] of [[false, false], [false, true], [true, true], [true, false]]) {
		const page = await pageFor(t, { viewport: { width: 320, height: 720 } });
		await page.addInitScript(({ mobile, standalone }) => {
			Object.defineProperty(navigator, 'userAgentData', { value: { mobile } });

			const match = window.matchMedia.bind(window);
			window.matchMedia = (query) => {
				if (query === '(display-mode: browser)') return match(standalone ? 'not all' : 'all');
				if (query === '(display-mode: standalone)') return match(standalone ? 'all' : 'not all');
				return match(query);
			};

			window.prompts = 0;
			window.offerInstall = () => {
				const event = new Event('beforeinstallprompt', { cancelable: true });
				event.prompt = async () => window.prompts++;
				return !window.dispatchEvent(event);
			};
		}, { mobile, standalone });

		await page.goto(url);
		assert.ok(await page.isVisible(mobile && standalone ? '#panel-b' : '#panel-a'));
		if (mobile && standalone) {
			await page.click('#tab-a');
			await page.click('.brand');
			assert.ok(await page.isVisible('#panel-a'));
			await page.reload();
			assert.ok(await page.isVisible('#scan-invite'));
		}

		assert.ok(await page.isHidden('#install'));
		assert.equal(await page.evaluate(() => window.offerInstall()), mobile && !standalone);
		if (!mobile || standalone) {
			assert.ok(await page.isHidden('#install'));
			continue;
		}

		await page.waitForSelector('#install');
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		await page.screenshot({ path: '.test-output/install.png', clip: { x: 0, y: 0, width: 320, height: 100 } });
		await page.getByRole('button', { name: 'Install Peero' }).click();
		assert.equal(await page.evaluate(() => window.prompts), 1);
		assert.ok(await page.isHidden('#install'));
		await page.evaluate(() => window.offerInstall());
		await page.waitForSelector('#install');
		await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
		assert.ok(await page.isHidden('#install'));
	}
});

test('Android share target stages links and files offline until explicit submission', async (t) => {
	const site = await preview({ base: '/peero/', preview: { host: '127.0.0.1', port: 0 } });
	const start = site.resolvedUrls.local[0];
	const phone = await pageFor(t, { viewport: { width: 360, height: 800 } });
	const host = await pageFor(t);
	try {
		await host.goto(start);
		await phone.goto(start);
		await phone.waitForFunction(() => navigator.serviceWorker.controller);
	}
	finally {
		await site.close();
	}

	async function share(files, text, url = '') {
		await phone.evaluate(async ({ files, text, url }) => {
			const manifest = await (await fetch(document.querySelector('link[rel="manifest"]').href)).json();
			const { action, method, enctype, params } = manifest.share_target;
			const form = document.createElement('form');
			Object.assign(form, { action, method, enctype });

			form.addEventListener('formdata', ({ formData }) => {
				formData.append(params.text, text);
				formData.append(params.url, url);
				for (const name of files) {
					formData.append(params.files[0].name, new File([name], name, { type: 'text/plain' }));
				}
			});

			document.body.append(form);
			form.submit();
		}, { files, text, url });

		await phone.waitForSelector('#incoming');
		assert.equal(phone.url(), start);
		assert.ok(await phone.isVisible('#scan-invite'));
	}

	const link = 'https://example.org/shared';
	await share([], link, link);
	assert.equal(await phone.innerText('#incoming strong'), link);
	await phone.click('#incoming button');
	assert.ok(await phone.isHidden('#incoming'));
	await share([], ' '.repeat(2) + 'x'.repeat(3999));
	assert.equal(await phone.innerText('#incoming strong'), 'Shared text.txt');
	await phone.click('#incoming button');

	const text = `  See ${link}/more`;
	await share(['keep.txt', 'remove.txt'], text, link);
	await paste(phone, await readCode(host));
	await paste(host, await readCode(phone));
	await phone.waitForSelector('#room');
	assert.equal(await phone.inputValue('#message'), `${text}\n${link}`);
	assert.equal(await phone.locator('#draft button').count(), 2);
	await phone.locator('#draft button').last().click();
	assert.equal(await host.locator('#feed .meta').count(), 0);
	await phone.click('#composer .primary');
	await host.locator('#feed .text').waitFor();
	assert.equal(await host.textContent('#feed .text'), `${text}\n${link}`);

	const download = host.waitForEvent('download');
	await host.getByRole('link', { name: 'Save file', exact: true }).click();
	assert.equal(await readFile(await (await download).path(), 'utf8'), 'keep.txt');
	assert.ok(await phone.isHidden('#draft'));
	assert.equal(await phone.getByText('remove.txt').count(), 0);
});

test('installed assets support a fresh invite and reply scan without the web host', async (t) => {
	const site = await preview({ base: '/peero/', preview: { host: '127.0.0.1', port: 0 } });
	const start = site.resolvedUrls.local[0];
	const host = await pageFor(t);
	const guest = await pageFor(t);

	try {
		assert.equal(new URL(start).pathname, '/peero/');
		for (const page of [host, guest]) {
			await page.goto(start);
			await page.waitForFunction(() => navigator.serviceWorker.controller);

			const manifest = await page.evaluate(async () => {
				const response = await fetch(document.querySelector('link[rel="manifest"]').href);
				return response.json();
			});

			assert.equal(new URL(manifest.scope, start).href, start);
			assert.equal(new URL(manifest.start_url, start).href, start);
			await page.goto('about:blank');

			const session = await page.context().newCDPSession(page);
			await session.send('Network.clearBrowserCache');
		}
	}
	finally {
		await site.close();
	}

	await host.goto(new URL('index.html', start).href);

	const invite = await readCode(host);
	assert.ok(invite.startsWith(`${start}#`));
	await guest.goto(invite);
	await scanCode(host, guest, '#scan');
	await host.fill('#message', 'Offline hello');
	await host.click('#composer .primary');
	await guest.getByText('Offline hello', { exact: true }).waitFor();

	const buffer = randomBytes(65536);
	await guest.setInputFiles('#files', { name: 'offline.bin', mimeType: 'application/octet-stream', buffer });

	const download = host.waitForEvent('download');
	await host.getByRole('link', { name: 'Save file', exact: true }).click();
	assert.deepEqual(await readFile(await (await download).path()), buffer);
});

test('reject a broken offline update and offer a valid retry without interrupting chats', async (t) => {
	const update = (await readFile('dist/sw.js', 'utf8')).replace('"version":"', '"version":"next-');
	let deployed = false;
	let missing = false;
	let servedFallback = false;
	const site = await preview({
		preview: { host: '127.0.0.1', port: 0 },
		plugins: [{
			name: 'missing-decoder',
			configurePreviewServer(server) {
				server.middlewares.use((request, response, next) => {
					if (deployed && request.url === '/sw.js') {
						response.setHeader('Content-Type', 'text/javascript');
						response.end(update);
						return;
					}

					if (!missing || !request.url.startsWith('/assets/decoder-')) return next();

					servedFallback = true;
					response.setHeader('Content-Type', 'text/html');
					response.end('<html>Missing file</html>');
				});
			},
		}],
	});

	t.after(() => site.close());

	const page = await pageFor(t, { viewport: { width: 360, height: 800 } });
	const start = site.resolvedUrls.local[0];
	await page.goto(start);
	await page.waitForFunction(() => navigator.serviceWorker.controller);
	assert.ok(await page.isHidden('#update'));
	deployed = true;
	missing = true;
	await page.evaluate(async () => {
		const registration = await navigator.serviceWorker.ready;
		registration.onupdatefound = () => {
			window.updateWorker = registration.installing;
		};

		await registration.update();
	});

	await page.waitForFunction(() => window.updateWorker?.state === 'redundant');
	assert.ok(servedFallback);
	assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).waiting === null), true);
	assert.ok(await page.isHidden('#update'));

	missing = false;
	await page.evaluate(async () => {
		await (await navigator.serviceWorker.ready).update();
	});

	await page.waitForSelector('#update');
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await page.click('#update-later');
	assert.ok(await page.isHidden('#update'));

	const popup = page.waitForEvent('popup');
	await page.evaluate(() => window.open('./'));

	const other = await popup;
	await other.waitForSelector('#update');

	const guest = await pageFor(t);
	await guest.goto(await readCode(other));
	await paste(other, await readCode(guest));
	await other.waitForSelector('#room');
	assert.ok(await other.isHidden('#update'));
	await page.reload();
	await page.click('#update-now');
	await page.getByText(/Close other Peero tabs/).waitFor();
	await other.fill('#message', 'Still connected');
	await other.click('#composer .primary');
	await guest.getByText('Still connected', { exact: true }).waitFor();
	await other.click('#leave');
	await other.click('#confirm a');
	await other.waitForSelector('#update');
	await other.close();

	const reload = page.waitForEvent('load');
	await page.click('#update-now');
	await reload;
	await page.waitForSelector('#enlarge:enabled');
	assert.ok(await page.isHidden('#update'));
	assert.ok(await page.evaluate(async () => (await caches.keys()).some((name) => name.includes(':next-'))));
});

async function chooseTheme(page, theme) {
	await page.click('#appearance');

	const box = await page.locator('#themes').boundingBox();
	assert.ok(box.x >= 0 && box.x + box.width <= page.viewportSize().width);
	await page.click(`#themes [value="${theme}"]`);
	assert.ok(await page.isHidden('#themes'));
	assert.equal(await page.locator('#themes [aria-pressed="true"]').getAttribute('value'), theme);
}

test('appearance follows the system, remembers overrides and leaves pairing intact', async (t) => {
	const page = await pageFor(t, { viewport: { width: 320, height: 720 }, colorScheme: 'dark', hasTouch: true });
	await page.goto(url);

	const invite = await readCode(page);
	const background = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
	const dark = await background();
	await page.emulateMedia({ colorScheme: 'light' });

	const light = await background();
	assert.notEqual(light, dark);
	await chooseTheme(page, 'dark');
	assert.equal(await background(), dark);
	assert.equal(await readCode(page), invite);
	await page.reload();
	await page.waitForSelector('#enlarge:enabled');
	assert.equal(await background(), dark);
	await page.click('#help');
	assert.equal(await page.locator('dialog').evaluate((el) => getComputedStyle(el).colorScheme), 'dark');
	await page.click('#close');
	await chooseTheme(page, 'system');
	assert.equal(await background(), light);
	await page.emulateMedia({ colorScheme: 'dark' });
	assert.equal(await background(), dark);
	assert.equal(await page.evaluate(() => localStorage.getItem('peero.theme')), null);
});

test('switching themes during a chat keeps the draft and connection', async (t) => {
	const { host, guest } = await pair(t);
	await host.fill('#message', 'Across themes');
	await chooseTheme(host, 'dark');
	await chooseTheme(guest, 'light');
	await host.click('#composer .primary');
	await guest.getByText('Across themes', { exact: true }).waitFor();
});

test('device tabs, scanner geometry and backdrop dismissal', async (t) => {
	const host = await pageFor(t);
	await host.goto(url);
	await host.waitForSelector('#lan-mode');
	assert.equal(await host.locator('#discovery').isVisible(), false);

	const offer = await readCode(host);
	assert.ok(await host.locator('#tab-a[aria-selected="true"]').isVisible());
	assert.ok(await host.locator('#scan-invite').isHidden());
	await host.click('#tab-b');
	assert.ok(await host.locator('#scan-invite').isVisible());
	assert.ok(await host.locator('#qr').isHidden());
	await host.keyboard.press('ArrowLeft');
	assert.ok(await host.locator('#tab-a:focus').isVisible());
	assert.equal(await readCode(host), offer);

	assert.equal(new URL(offer).search, '');
	assert.match(new URL(offer).hash, /^#1o/);
	await host.screenshot({ path: '.test-output/home.png', fullPage: true });
	await host.click('#enlarge');
	await host.waitForSelector('#large');
	await host.evaluate(() => {
		document.querySelector('dialog').close();
		document.querySelector('#enlarge').click();
	});

	await host.locator('#large').evaluate((image) => image.decode());
	await host.keyboard.press('Escape');
	await host.waitForFunction(() => !document.querySelector('#large').hasAttribute('src'));
	await host.click('#help');
	await checkDialogHeader(host);
	await host.click('#dialog-title');
	assert.ok(await host.locator('dialog').isVisible());
	await host.mouse.click(8, 8);
	await host.waitForSelector('dialog', { state: 'hidden' });
	await host.evaluate(() => {
		navigator.mediaDevices.getUserMedia = async () => {
			const canvas = document.createElement('canvas');
			const stream = canvas.captureStream(10);
			window.cameraTrack = stream.getVideoTracks()[0];
			canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
			return stream;
		};
	});

	await host.click('#scan');
	await host.waitForFunction(
		() => document.querySelector('video').videoWidth > 0,
	);

	await checkDialogHeader(host);

	const frame = await host.locator('dialog').boundingBox();
	const bar = await host.locator('#dialog-bar').boundingBox();
	const video = await host.locator('#scanner video').boundingBox();
	const title = await host.locator('#dialog-title').boundingBox();
	const hint = await host.locator('#scanner p').boundingBox();
	assert.equal(bar.y - frame.y, 24);
	assert.equal(video.x - frame.x, 24);
	assert.equal(video.y - bar.y - bar.height, 16);
	assert.equal(title.x, video.x);
	assert.equal(hint.x, video.x);

	const guide = await host.locator('.camera').evaluate((el) => {
		const style = getComputedStyle(el, '::after');
		return { width: parseFloat(style.width), height: parseFloat(style.height) };
	});
	assert.equal(guide.width, guide.height);
	assert.ok(
		guide.width > 0 && guide.width < Math.min(video.width, video.height),
	);

	assert.equal(hint.y - video.y - video.height, 16);
	assert.equal(frame.y + frame.height - hint.y - hint.height, 24);
	await host.mouse.click(8, 8);
	await host.waitForFunction(() => window.cameraTrack.readyState === 'ended');
});

test('mobile invite and desktop QR reply', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t, { viewport: { width: 375, height: 812 } });
	await host.goto(url);

	const offer = await readCode(host);
	await guest.goto(offer);

	const reply = await readCode(guest);
	await guest.screenshot({ path: '.test-output/mobile.png', fullPage: true });
	assert.equal(new URL(guest.url()).hash, '');
	assert.equal(await guest.evaluate(() => document.body.scrollWidth), 375);
	await host.click('#tab-b');
	await paste(host, offer);
	await host.click('#tab-a');
	await host.waitForSelector('#error');
	assert.match(new URL(reply).hash, /^#1a/);
	await scanCode(host, guest, '#scan');
	for (const page of [host, guest]) await page.waitForSelector('#room');
	await checkCorner(host, '.chat', '#leave', 'top');
	await checkCorner(host, '.chat', '#composer .primary', 'bottom');
});

test('bidirectional messages, links and file downloads', async (t) => {
	const { host, guest } = await pair(t);
	for (const [from, to, text] of [
		[host, guest, 'Hello 🌍 <script>'],
		[guest, host, 'https://example.org/'],
	]) {
		await from.fill('#message', text);
		await from.click('#composer .primary');
		await to.getByText(text).waitFor();
		await from.getByText('You · Delivered').first().waitFor();
	}

	assert.equal(
		await host.locator('#feed a').getAttribute('href'),
		'https://example.org/',
	);

	await host.evaluate(() => {
		navigator.clipboard.writeText = async (value) => {
			window.copied = value;
		};
	});

	const copy = host.locator('#feed .mine button');
	const icon = await copy.innerHTML();
	await copy.click();
	assert.equal(await host.evaluate(() => window.copied), 'Hello 🌍 <script>');
	assert.notEqual(await copy.innerHTML(), icon);

	const buffer = randomBytes(1300001);
	await guest.setInputFiles('#files', {
		name: 'sample.bin',
		mimeType: 'application/octet-stream',
		buffer,
	});

	const download = host.waitForEvent('download');
	await host.getByRole('link', { name: 'Save file', exact: true }).click();
	assert.deepEqual(await readFile(await (await download).path()), buffer);
	await host.evaluate(() => {
		const transfer = new DataTransfer();
		transfer.items.add(new File([], 'empty.txt'));
		document.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer }));
	});

	await guest.getByRole('link', { name: 'Save file', exact: true }).waitFor();
	await guest.click('#leave');
	assert.match(await guest.innerText('#confirm p'), /Save received files/);
	await guest.click('#cancel');
	await host.click('.brand');
	assert.doesNotMatch(await host.innerText('#confirm p'), /Save received files/);
});

test('sent and received photo cards fit panoramic JPEGs and photos with long filenames', async (t) => {
	const { host, guest } = await pair(t);
	for (const [sender, width, height, name] of [
		[host, 3440, 1440, 'panorama.jpg'],
		[host, 1920, 900, 'IMG_1920_20261223_123456_edited_original_resolution.png'],
		[guest, 900, 1350, 'IMG_900_20261223_123456_edited_original_resolution.png'],
	]) {
		const mimeType = name.endsWith('.jpg') ? 'image/jpeg' : 'image/png';
		const data = await sender.evaluate(([width, height, mimeType]) => {
			const canvas = document.createElement('canvas');
			canvas.width = width;
			canvas.height = height;
			return canvas.toDataURL(mimeType).split(',')[1];
		}, [width, height, mimeType]);

		await sender.setInputFiles('#files', { name, mimeType, buffer: Buffer.from(data, 'base64') });
		await sender.getByRole('article').filter({ hasText: name }).getByText('You · Delivered').waitFor();
		for (const page of [host, guest]) {
			const preview = page.getByRole('button', { name: `View ${name}` });
			await preview.waitFor();

			const sizes = await preview.evaluate((button) => {
				const card = button.closest('article');
				const image = button.querySelector('img');
				return [card.clientWidth, card.scrollWidth, button.clientWidth, image.clientWidth];
			});
			const [card, content, button, image] = sizes;
			assert.equal(content, card);
			assert.equal(card, button + 16);
			assert.ok(image <= 330);
			if (page === host) assert.equal(button, image);
		}
	}
});

test('tall mobile previews keep the download action visible with a wrapped filename', async (t) => {
	const { host, guest } = await pair(t);
	const name = 'My-long-vacation-photo-from-today.png';
	const png = await host.evaluate(() => {
		const canvas = document.createElement('canvas');
		canvas.width = 600;
		canvas.height = 1200;
		return canvas.toDataURL().split(',')[1];
	});

	await host.setInputFiles('#files', { name, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
	await guest.getByRole('button', { name: `View ${name}` }).click();
	await guest.locator('#viewer img').evaluate((image) => image.decode());
	for (const width of [375, 320]) {
		await guest.setViewportSize({ width, height: 640 });
		await checkBottomSheet(guest);
		assert.ok(await guest.locator('#viewer').evaluate((viewer) =>
			viewer.scrollWidth === viewer.clientWidth && viewer.scrollHeight === viewer.clientHeight));
	}
});

test('image preview, download and clipboard draft', async (t) => {
	const { host, guest } = await pair(t);
	const picture = await host.locator('.brand img').screenshot();
	await guest.setInputFiles('#files', {
		name: 'devices.png',
		mimeType: 'image/png',
		buffer: picture,
	});

	for (const [index, page] of [host, guest].entries()) {
		const image = page.getByRole('button', { name: 'View devices.png' });
		await image.waitFor();
		assert.ok(await image.locator('img').evaluate((img) => img.width <= img.naturalWidth));
		assert.equal(await image.locator('svg').count(), 0);
		assert.equal(
			await image.evaluate((el) => getComputedStyle(el).cursor),
			'zoom-in',
		);

		await page.waitForFunction(() => {
			const feed = document.querySelector('#feed');
			return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 2;
		});

		await page.screenshot({
			path: `.test-output/chat${index}.png`,
			fullPage: true,
		});

		assert.ok(
			await page.evaluate(() => document.body.scrollWidth <= innerWidth),
		);

		await image.click();
		await page.waitForSelector('#viewer img');
		await image.evaluate((button) => {
			document.querySelector('dialog').close();
			button.click();
		});

		await page.locator('#viewer img').evaluate((img) => img.decode());
		await checkDialogHeader(page);
		assert.ok(
			await page
				.locator('dialog')
				.evaluate((el) => el.scrollWidth === el.clientWidth),
			'Image preview must fit without horizontal scrolling',
		);

		if (page === guest) {
			assert.equal(
				await page
					.locator('.chat')
					.evaluate((el) => getComputedStyle(el).borderRadius),
				'0px',
			);

			await checkBottomSheet(page);
			assert.ok((await page.locator('dialog').boundingBox()).height < 300);
		}

		assert.ok(
			await page.locator('#viewer img').evaluate((img) => img.naturalWidth > 0),
		);

		if (index === 0) {
			const original = page.waitForEvent('download');
			await page.click('#viewer a');
			assert.deepEqual(await readFile(await (await original).path()), picture);
		}

		await page.keyboard.press('Escape');
		if (page === host) {
			assert.ok((await page.locator('#feed .actions svg').count()) > 0);
		}
	}

	const pasteImage = () => host.evaluate(async () => {
		const data = new DataTransfer();
		const blob = await (
			await fetch(document.querySelector('.thumbnail img').src)
		).blob();
		data.items.add(new File([blob], 'pasted.png', { type: 'image/png' }));
		document
			.querySelector('#message')
			.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data }));
	});
	await pasteImage();
	await host.getByRole('button', { name: 'Remove attachment' }).click();
	assert.equal(await host.locator('#composer .primary').isDisabled(), true);
	await pasteImage();
	assert.equal(await guest.getByText('pasted.png').count(), 0);
	await host.click('#composer .primary');
	await guest.getByRole('button', { name: 'View pasted.png' }).waitFor();
	await pasteImage();

	const urls = await host.locator('#room img').evaluateAll((images) => images.map((image) => image.src));
	assert.equal(urls.length, 3);
	await host.click('#leave');
	assert.doesNotMatch(await host.innerText('#confirm p'), /Save received files/);
	await host.click('#confirm a');
	await host.waitForSelector('#pair');

	const released = await host.evaluate(async (sources) => {
		const results = await Promise.allSettled(sources.map((src) => fetch(src)));
		return results.every((result) => result.status === 'rejected');
	}, urls);
	assert.ok(released);
	assert.equal(await host.locator('#viewer strong').textContent(), '');
	assert.equal(await host.locator('#viewer a').getAttribute('download'), null);
});

test('streaming, cancellation, disk errors and unsupported browsers', async (t) => {
	const { host, guest } = await pair(t);
	await checkStreaming(host, guest);
});

test('cancel and confirm disconnect', async (t) => {
	const { host, guest } = await pair(t);
	await host.click('#leave');
	await host.click('#cancel');
	assert.ok(await host.locator('dialog').isHidden());
	assert.ok(await host.locator('#room').isVisible());
	await host.click('#leave');
	assert.doesNotMatch(await host.innerText('#confirm p'), /Save received files/);
	await guest.setInputFiles('#files', {
		name: 'late.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('Keep this'),
	});

	await host.locator('#confirm p').filter({ hasText: 'Save received files' }).waitFor();
	await host.click('#confirm a');
	await guest.getByText('Disconnected', { exact: true }).waitFor();
	await host.waitForSelector('#pair');
	assert.equal((await host.inputValue('#manual textarea')).length, 0);
});

test('a late clipboard result cannot mark a replacement code as copied', async (t) => {
	const page = await pageFor(t);
	const host = await pageFor(t);
	await page.goto(url);
	await host.goto(url);
	await page.evaluate(() => {
		navigator.clipboard.writeText = () => new Promise((resolve) => {
			window.finishCopy = resolve;
		});
	});

	await page.click('#copy');
	await page.goto(await readCode(host));
	await page.waitForSelector('#guest');
	await page.waitForSelector('#copy:enabled');

	const icon = await page.locator('#copy svg').innerHTML();
	await page.evaluate(() => window.finishCopy());
	assert.equal(await page.locator('#copy svg').innerHTML(), icon);
	assert.ok(await page.isHidden('#toast'));
});

test('a late reply cannot change a fresh pairing attempt', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t);
	await host.goto(url);
	await guest.goto(await readCode(host));
	await host.evaluate(() => {
		RTCPeerConnection.prototype.setRemoteDescription = () => new Promise((resolve) => {
			window.finishAnswer = resolve;
		});
	});

	await paste(host, await readCode(guest));
	await host.waitForFunction(() => !!window.finishAnswer);
	await host.click('.brand');
	await host.waitForSelector('#enlarge:enabled');
	await host.evaluate(() => window.finishAnswer());
	assert.ok(await host.locator('#scan').isEnabled());
	assert.ok(await host.locator('#tab-b').isEnabled());
});

test('opening an invite replaces the enlarged code from the previous session', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t);
	await host.goto(url);
	await guest.goto(url);
	await guest.click('#enlarge');
	await guest.waitForSelector('#large');
	await guest.goto(await readCode(host));
	await guest.waitForSelector('#guest');
	assert.ok(await guest.locator('dialog').isHidden());
	await paste(host, await readCode(guest));
	await guest.waitForSelector('#room');
});

test('scan invite and reply in both orientations', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t, { viewport: { width: 375, height: 812 } });
	await host.goto(url);
	await guest.goto(`${url}?lan=1`);
	await guest.waitForSelector('#lan-mode');
	await host.click('#tab-b');
	await scanCode(host, guest, '#scan-invite');
	await host.waitForSelector('#guest');
	assert.ok(await host.locator('#tab-b[aria-selected="true"]').isVisible());
	assert.ok(await host.locator('#tab-a').isDisabled());
	assert.ok(await host.locator('#paste-reply').isHidden());
	await host.waitForSelector('#lan-mode');
	await host.waitForSelector('#enlarge:enabled');
	await host.waitForSelector('#scan-invite', { state: 'hidden' });
	await scanCode(guest, host, '#scan');
	await host.waitForSelector('#room');
	await guest.waitForSelector('#room');
	await host.close();
	await guest
		.getByText('Disconnected', { exact: true })
		.waitFor({ timeout: 22000 });
});

for (const timing of ['manual', 'automatic', 'late response']) {
	test(`Device B initiates reverse pairing (${timing})`, async (t) => {
		const phone = await pageFor(t, { viewport: { width: 375, height: 812 } });
		await checkReversePairing(phone, await pageFor(t), url, timing);
	});
}

test('tunnel mode and connection diagnostics', async (t) => {
	await checkTunnelFailure(await pageFor(t), url);
});

test('desktop reconnect spinner rotates only while the status is busy', async (t) => {
	const page = await pageFor(t);
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await page.goto(url);
	await page.evaluate(() => {
		document.querySelector('#pair').hidden = true;
		document.querySelector('#room').hidden = false;
		document.querySelector('#status').ariaBusy = 'true';
	});

	const status = page.locator('#status');
	const initial = await status.evaluate((el) => getComputedStyle(el, '::before').transform);
	assert.notEqual(initial, 'none');
	await page.waitForFunction((initial) => {
		const style = getComputedStyle(document.querySelector('#status'), '::before');
		return style.transform !== initial && style.transform !== 'none';
	}, initial);

	await page.emulateMedia({ reducedMotion: 'reduce' });
	assert.equal(await status.evaluate((el) => getComputedStyle(el, '::before').animationDuration), '2s');

	await status.evaluate((el) => el.ariaBusy = 'false');
	assert.equal(await status.evaluate((el) => getComputedStyle(el, '::before').animationName), 'none');
});

test('mobile STUN loading keeps the code space stable and clears on failure', async (t) => {
	const page = await pageFor(t, { viewport: { width: 375, height: 812 } });
	await page.addInitScript(() => {
		window.RTCPeerConnection = class extends RTCPeerConnection {
			constructor() {
				super({ iceServers: [] });
			}

			async setLocalDescription() {
				await new Promise((resolve, reject) => {
					window.ready = resolve;
					window.fail = reject;
				});

				return super.setLocalDescription();
			}
		};
	});

	await page.goto(`${url}?lan=0`);
	await page.fill('#stun-url', 'stun:a.example');
	await page.click('#stun button');
	await page.waitForSelector('#qr-loading');
	assert.match(await page.innerText('#qr-loading'), /STUN/);
	assert.ok(await page.isDisabled('#paste-reply'));
	assert.ok(await page.isHidden('#enlarge'));
	await page.evaluate(() => document.fonts.ready);
	await page.waitForFunction(() => getComputedStyle(document.querySelector('#qr-loading')).opacity === '1');
	await page.screenshot({ path: '.test-output/loading.png', fullPage: true });

	const box = await page.locator('#qr-loading').boundingBox();
	await page.evaluate(() => window.ready());
	await readCode(page);
	assert.ok(await page.isHidden('#qr-loading'));
	assert.deepEqual(await page.locator('#qr').boundingBox(), box);
	assert.ok(await page.isEnabled('#paste-reply'));
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.click('#local-only');
	await page.waitForSelector('#qr-loading');
	assert.equal(await page.locator('.qr-spinner').evaluate((el) => getComputedStyle(el, '::before').animationName), 'none');
	await page.click('#tab-b');
	await page.evaluate(() => window.fail(new Error()));
	await page.waitForFunction(() => !document.querySelector('#invite-error').hidden);
	assert.ok(await page.isVisible('#scan-invite'));
	assert.ok(await page.isHidden('#invite-error'));
	await page.click('#tab-a');
	await page.waitForSelector('#invite-error');
	assert.ok(await page.isHidden('#qr-loading'));
	assert.ok(await page.isHidden('#enlarge'));
	await page.click('#invite-error button');
	await page.waitForSelector('#qr-loading');
	assert.ok(await page.isHidden('#invite-error'));
});

test('starting over during an early check discards the unpublished reply', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t);
	await host.goto(url);
	await guest.addInitScript(() => {
		window.RTCPeerConnection = class extends RTCPeerConnection {
			async addIceCandidate() {
				window.trial = this;
			}
		};
	});

	await guest.goto(await readCode(host));
	await guest.waitForFunction(() => !!window.trial);
	assert.match(await guest.innerText('#qr-loading'), /Creating reply code/);
	assert.ok(await guest.locator('#copy').isDisabled());
	assert.ok(await guest.locator('#enlarge').isDisabled());
	await guest.click('#guest a');
	assert.equal(await guest.evaluate(() => window.trial.signalingState), 'closed');
	await guest.click('#tab-a');
	assert.match(new URL(await readCode(guest)).hash, /^#1o/);
	assert.ok(await guest.locator('#error').isHidden());
});

test('network changes warn without invalidating the current invite', async (t) => {
	const host = await pageFor(t);
	await host.addInitScript(() => {
		window.RTCPeerConnection = class extends RTCPeerConnection {
			constructor(config) {
				super(config);
				window.currentPeer = this;
			}
		};
	});

	await host.goto(url);

	const invite = await readCode(host);
	await host.evaluate(() => {
		const candidate = new RTCIceCandidate({
			candidate: 'candidate:1 1 udp 12345 192.168.1.50 50123 typ host',
			sdpMLineIndex: 0,
		});
		window.currentPeer.dispatchEvent(new RTCPeerConnectionIceEvent('icecandidate', { candidate }));
	});

	await host.waitForSelector('#pairing-status');
	assert.equal(await readCode(host), invite);
	await host.click('#new-invite');
	assert.notEqual(await readCode(host), invite);
	assert.ok(await host.locator('#pairing-status').isHidden());
	await host.evaluate(() => window.dispatchEvent(new Event('offline')));
	await host.waitForSelector('#pairing-status');
	assert.ok(await host.locator('#scan').isEnabled());
});

async function checkBottomSheet(page) {
	const { width, height } = page.viewportSize();
	const dialog = page.locator('dialog');
	const box = await dialog.boundingBox();
	assert.equal(box.x, 0);
	assert.equal(box.width, width);
	assert.ok(box.y > 0);
	assert.ok(Math.abs(box.y + box.height - height) < 1);
	assert.equal(await dialog.evaluate((el) => getComputedStyle(el).borderRadius), '22px 22px 0px 0px');
}

test('mobile dialogs fit their content and leave the backdrop accessible', async (t) => {
	const page = await pageFor(t, { viewport: { width: 375, height: 812 }, hasTouch: true });
	await page.goto(url);
	for (const button of ['#enlarge', '#help', '#paste-reply', '#switch-mode']) {
		await page.tap(button);
		await page.waitForSelector('dialog');
		await checkBottomSheet(page);
		await page.touchscreen.tap(12, 12);
		await page.waitForSelector('dialog', { state: 'hidden' });
	}
});

async function checkDialogHeader(page) {
	const title = await page.locator('#dialog-title').boundingBox();
	const close = await page
		.getByRole('button', { name: 'Close', exact: true })
		.boundingBox();
	assert.ok(close.width >= 44 && close.height === close.width);
	assert.ok(
		Math.abs(title.y + title.height / 2 - close.y - close.height / 2) < 1,
	);

	assert.ok(title.x + title.width <= close.x);

	const dialog = await page.locator('dialog').boundingBox();
	assert.ok(close.x + close.width <= dialog.x + dialog.width);
	assert.ok(close.y >= dialog.y);
}

async function checkCorner(page, outer, inner, edge) {
	const offsets = await page.evaluate(
		([outer, inner, edge]) => {
			const surface = document.querySelector(outer);
			const control = document.querySelector(inner);
			const a = surface.getBoundingClientRect();
			const b = control.getBoundingClientRect();
			const radius = getComputedStyle(control).borderTopRightRadius;
			const inset =
				parseFloat(getComputedStyle(surface).borderTopRightRadius)
				- (radius === '50%' ? b.width / 2 : parseFloat(radius));
			return [a.right - b.right - inset, Math.abs(a[edge] - b[edge]) - inset];
		},
		[outer, inner, edge],
	);
	assert.deepEqual(offsets, [0, 0]);
}

async function checkReversePairing(initiator, answerer, url, timing) {
	if (timing === 'manual') await initiator.clock.install();
	if (timing === 'automatic') await answerer.clock.install();
	await initiator.addInitScript(() => {
		// Simulate an initiator which cannot start connectivity checks from the reply.
		window.RTCPeerConnection = class extends RTCPeerConnection {
			async setRemoteDescription(description) {
				const sdp = description.sdp
					.split('\r\n')
					.filter(
						(line) => !line.startsWith('a=candidate:')
							&& line !== 'a=end-of-candidates',
					)
					.join('\r\n');
				return super.setRemoteDescription({ ...description, sdp });
			}
		};
	});

	await answerer.addInitScript((timing) => {
		window.peers = [];
		window.RTCPeerConnection = class extends RTCPeerConnection {
			constructor(config) {
				super(config);
				window.peers.push(this);
			}

			get iceConnectionState() {
				// Hide success until the fallback starts gathering.
				if (timing === 'late response' && window.peers.length === 1) return 'checking';
				return super.iceConnectionState;
			}

			async addIceCandidate(candidate) {
				if (timing === 'manual' && this === window.peers[0]) return;
				return super.addIceCandidate(candidate);
			}
		};
	}, timing);

	await initiator.goto(`${url}?lan=1`);

	const invite = await readCode(initiator);
	assert.match(new URL(invite).hash, /^#1o[\w-]{22}[\w-]+$/);
	await answerer.goto(invite);

	const reply = await readCode(answerer);
	assert.match(new URL(reply).hash, /^#1a[\w-]{22}[\w-]+$/);

	const peers = await answerer.evaluate(() => window.peers.map((peer) => peer.signalingState));
	if (timing === 'manual') assert.deepEqual(peers, ['closed', 'stable']);
	if (timing === 'automatic') assert.deepEqual(peers, ['stable']);
	if (timing === 'late response') assert.deepEqual(peers, ['stable', 'closed']);
	assert.equal(await answerer.locator('#start-checks').isVisible(), timing === 'manual');

	if (timing === 'automatic') {
		await answerer.clock.fastForward(60000);
		await answerer.getByText('Still waiting.', { exact: false }).waitFor();
		assert.equal(await readCode(answerer), reply);
	}

	await paste(initiator, reply);
	if (timing === 'manual') {
		await initiator.getByText('Connecting…', { exact: true }).waitFor();
		assert.equal(await initiator.getAttribute('#scan', 'aria-busy'), 'true');
		await initiator.clock.fastForward(60000);
		await initiator.getByText('Still connecting.', { exact: false }).waitFor();
		assert.ok(await initiator.locator('#new-invite').isVisible());
		await answerer.click('#start-checks');
	}

	await answerer.waitForSelector('#room');
	await initiator.waitForSelector('#room');
	await initiator.close();
}

test('compact fragments preserve the session, fingerprint and reply SDP in existing tabs', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t);
	for (const page of [host, guest]) {
		await page.addInitScript(() => {
			window.RTCPeerConnection = class extends RTCPeerConnection {
				constructor(config) {
					super(config);
					window.currentPeer = this;
				}

				setRemoteDescription(description) {
					window.receivedSdp = description.sdp;
					return super.setRemoteDescription(description);
				}
			};
		});

		await page.goto(url);
	}

	let session;
	for (const [sender, receiver] of [[host, guest], [guest, host]]) {
		const { hash, search } = new URL(await readCode(sender));
		assert.equal(search, '');

		const id = hash.slice(3, 25);
		session ??= id;
		assert.equal(id, session);
		assert.equal(Buffer.from(id, 'base64url').length, 16);

		const payload = Buffer.from(hash.slice(25), 'base64url');
		const local = await sender.evaluate(() => window.currentPeer.localDescription.toJSON());
		const fingerprint = local.sdp.match(/a=fingerprint:sha-256 ([\dA-F:]+)/)[1];
		assert.equal(payload[0], 32);
		assert.equal(payload.subarray(1, 33).toString('hex'), fingerprint.replaceAll(':', '').toLowerCase());
		await receiver.evaluate((fragment) => {
			location.hash = fragment;
		}, hash);

		await receiver.waitForFunction(() => !!window.receivedSdp);
		assert.equal(new URL(receiver.url()).hash, '');
		if (receiver === guest) {
			await guest.waitForSelector('#guest');
		}
		else {
			assert.ok(await host.evaluate((sdp) => window.receivedSdp === sdp, lanDescription(local).sdp));
		}
	}

	await host.waitForSelector('#room');
	await guest.waitForSelector('#room');
});

test('a channel closing during a file receipt keeps the received chunk and restores QR recovery', async (t) => {
	const sender = await pageFor(t);
	const receiver = await pageFor(t);
	await receiver.addInitScript(() => {
		const send = RTCDataChannel.prototype.send;
		RTCDataChannel.prototype.send = function (data) {
			if (typeof data === 'string') {
				const packet = JSON.parse(data);
				if (packet.type === 'recovery') {
					if (packet.kind === 'identity') {
						window.identities = (window.identities ?? 0) + 1;
						if (window.identities === 1) return;
					}

					if (packet.kind === 'description') window.replies = (window.replies ?? 0) + 1;
					if (packet.kind === 'ack' && !window.interrupted) {
						window.interrupted = true;
						this.close();
						throw new DOMException('Channel closed', 'InvalidStateError');
					}
				}
			}

			send.call(this, data);
		};
	});

	await sender.goto(url);
	await receiver.goto(await readCode(sender));
	await paste(sender, await readCode(receiver));
	await receiver.waitForFunction(() => window.replies === 3 && window.identities === 1);

	const bytes = randomBytes(2 * 1024 * 1024 + 19);
	await sender.setInputFiles('#files', { name: 'receipt.bin', mimeType: 'application/octet-stream', buffer: bytes });
	await receiver.waitForFunction(() => window.interrupted);
	assert.notEqual(await receiver.innerText('#status'), 'Disconnected');
	await receiver.waitForFunction(() => window.replies === 6 && window.identities === 2);

	const download = receiver.waitForEvent('download');
	await receiver.click('[download="receipt.bin"]');
	assert.deepEqual(await readFile(await (await download).path()), bytes);
});

test('a second loss during replay leaves the queued message available for QR recovery', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t);
	await host.addInitScript(() => {
		const setRemote = RTCPeerConnection.prototype.setRemoteDescription;
		window.answers = 0;
		RTCPeerConnection.prototype.setRemoteDescription = async function (description) {
			await setRemote.call(this, description);
			window.answers++;
		};

		const send = RTCDataChannel.prototype.send;
		window.failures = 0;
		RTCDataChannel.prototype.send = function (data) {
			if (typeof data === 'string' && data.includes('Replay once') && window.failures < 2) {
				window.failures++;
				this.close();
				throw new DOMException('Channel closed', 'InvalidStateError');
			}

			send.call(this, data);
		};
	});

	await host.goto(url);
	await guest.goto(await readCode(host));
	await paste(host, await readCode(guest));
	await host.waitForFunction(() => window.answers === 4);
	await host.fill('#message', 'Replay once');
	await host.click('#composer .primary');
	await host.waitForFunction(() => window.failures === 2);
	for (const page of [host, guest]) await page.getByRole('button', { name: 'Use QR codes' }).click();
	await paste(guest, await readCode(host));
	await paste(host, await readCode(guest));
	await guest.getByText('Replay once', { exact: true }).waitFor();
	await host.getByText('You · Delivered').waitFor();
	assert.equal(await guest.getByText('Replay once', { exact: true }).count(), 1);
});

test('returning from a picker recovers the chat, pending messages and a partially delivered file', async (t) => {
	const a = await pageFor(t);
	const b = await pageFor(t, { viewport: { width: 375, height: 812 } });
	for (const page of [a, b]) {
		await page.addInitScript(() => {
			window.peers = [];
			window.RTCPeerConnection = class extends RTCPeerConnection {
				constructor(config) {
					super(config);
					window.peers.push(this);
				}
			};

			window.background = (hidden) => {
				Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
				document.dispatchEvent(new Event('visibilitychange'));
			};

			const send = RTCDataChannel.prototype.send;
			RTCDataChannel.prototype.send = function (data) {
				// Stop midway through a 1 MiB batch, after at least one receipt.
				if (data instanceof Uint8Array && ++window.chunks === 44) {
					window.peers.find((peer) => peer.connectionState === 'connected').close();
					return;
				}

				send.call(this, data);
			};
		});
	}

	await a.goto(url);
	await b.goto(await readCode(a));
	await paste(a, await readCode(b));
	await a.waitForFunction(() => window.peers.filter((peer) => peer.remoteDescription?.type === 'answer').length === 4);
	await a.fill('#message', 'Before switching apps');
	await a.click('#composer .primary');
	await b.getByText('Before switching apps').waitFor();
	await b.fill('#message', 'Draft');
	await b.evaluate(() => {
		window.chunks = 0;
		window.background(true);
	});

	const bytes = randomBytes(2 * 1024 * 1024 + 75);
	await b.setInputFiles('#files', { name: 'resume.bin', mimeType: 'application/octet-stream', buffer: bytes });
	await b.getByText('Reconnecting…', { exact: true }).waitFor();
	await a.getByText('Reconnecting…', { exact: true }).waitFor();
	await a.fill('#message', 'While away');
	await a.click('#composer .primary');
	await dropFiles(b, [['picked.txt', 17]]);
	await b.evaluate(() => window.background(false));
	await b.getByText('While away', { exact: true }).waitFor();
	await a.waitForSelector('[download="picked.txt"]');
	assert.equal(await b.inputValue('#message'), 'Draft');
	assert.equal(await b.getByText('Before switching apps').count(), 1);
	assert.equal(await b.getByText('While away').count(), 1);

	const download = a.waitForEvent('download');
	await a.click('[download="resume.bin"]');
	assert.deepEqual(await readFile(await (await download).path()), bytes);

	// Another interruption with the other device in the background.
	await a.waitForFunction(() => window.peers.filter((peer) => peer.remoteDescription?.type === 'answer' && peer.connectionState !== 'closed').length === 4);
	await a.evaluate(() => {
		window.background(true);
		window.peers.find((peer) => peer.connectionState === 'connected').close();
	});

	await a.getByText('Reconnecting…', { exact: true }).waitFor();
	await a.evaluate(() => window.background(false));
	await a.getByText('Connected', { exact: true }).waitFor();
	await b.click('#composer .primary');
	await a.getByText('Draft', { exact: true }).waitFor();
	await b.click('#leave');
	await b.click('#confirm a');
	await a.getByText('Disconnected', { exact: true }).waitFor();
});

for (const lan of [true, false]) {
	test(`PC automatically reconnects after the phone's outbound checks fail (${lan ? 'LAN' : 'STUN'})`, async (t) => {
		await checkDelayedReverseRecovery(t, lan);
	});
}

test('QR recovery keeps the chat after every standby route fails', async (t) => {
	const desktop = await pageFor(t);
	const phone = await pageFor(t, { viewport: { width: 360, height: 740 } });
	for (const page of [desktop, phone]) {
		await page.addInitScript(() => {
			window.peers = [];
			window.RTCPeerConnection = class extends RTCPeerConnection {
				constructor(config) {
					super(config);
					window.peers.push(this);
				}
			};
		});
	}

	await desktop.goto(url);

	const original = await readCode(desktop);
	await phone.goto(original);
	await paste(desktop, await readCode(phone));
	await desktop.waitForFunction(() => window.peers.filter((peer) => peer.remoteDescription?.type === 'answer').length === 4);
	await desktop.fill('#message', 'Before failure');
	await desktop.click('#composer .primary');
	await phone.getByText('Before failure').waitFor();
	await phone.fill('#message', 'Keep my draft');
	for (const page of [desktop, phone]) {
		await page.evaluate(() => {
			for (const peer of window.peers.slice(-3)) {
				Object.defineProperty(peer, 'connectionState', { value: 'failed' });
				peer.dispatchEvent(new Event('connectionstatechange'));
			}
		});
	}

	await phone.evaluate(() => window.peers.find((peer) => peer.connectionState === 'connected').close());
	await desktop.waitForSelector('#resume-qr');
	await desktop.fill('#message', 'Queued for the same device');
	await desktop.click('#composer .primary');

	const bytes = randomBytes(65537);
	await desktop.setInputFiles('#files', { name: 'queued.bin', mimeType: 'application/octet-stream', buffer: bytes });
	for (const page of [desktop, phone]) {
		await page.getByRole('button', { name: 'Use QR codes' }).click();
		await page.click('#back-chat');
		await page.click('#resume-qr');
	}

	async function checkNativeScan(source) {
		const nativeCamera = await pageFor(t);
		await nativeCamera.goto(await readCode(source));
		await nativeCamera.waitForSelector('#error');
		assert.equal(await nativeCamera.innerText('#error-title'), 'Return to your original chat');
		assert.ok(await nativeCamera.isHidden('#pair'));
		assert.ok(await nativeCamera.isHidden('#restart'));
	}

	await checkNativeScan(desktop);
	await phone.click('#back-chat');
	await phone.goto(await readCode(desktop));
	await phone.waitForSelector('#toast');
	assert.match(await phone.innerText('#toast'), /Peero’s scanner/);
	await phone.click('#resume-qr');
	await paste(phone, original);
	await phone.waitForSelector('#error');
	await phone.click('#dismiss-error');
	// Only the PC can initiate the new route. Device B must retain its
	// pinned identity when it generates a passive reply.
	await phone.evaluate(() => {
		RTCPeerConnection.prototype.addIceCandidate = async () => {};
	});

	await scanCode(phone, desktop, '#scan-invite');
	await phone.waitForSelector('#start-checks');
	await checkNativeScan(phone);
	await scanCode(desktop, phone, '#scan');
	await phone.getByText('Queued for the same device').waitFor();
	assert.equal(await phone.getByText('Queued for the same device').count(), 1);

	const download = phone.waitForEvent('download');
	await phone.click('[download="queued.bin"]');
	assert.deepEqual(await readFile(await (await download).path()), bytes);
	assert.equal(await phone.inputValue('#message'), 'Keep my draft');
	assert.equal(await phone.getByText('Before failure').count(), 1);
	await phone.click('#composer .primary');
	await desktop.getByText('Keep my draft').waitFor();
	await phone.click('#leave');
	await phone.click('#confirm a');
	await desktop.getByText('Disconnected', { exact: true }).waitFor();
	await desktop.click('#resume-qr');
	await desktop.click('#confirm a');
	await desktop.waitForSelector('#enlarge:enabled');
});

test('the PC can still reconnect manually after automatic recovery times out', async (t) => {
	await checkDelayedReverseRecovery(t, true, true);
});

async function checkDelayedReverseRecovery(t, lan, expire = false) {
	const desktop = await pageFor(t);
	const phone = await pageFor(t);
	for (const page of [desktop, phone]) {
		await page.addInitScript((mobile) => {
			window.peers = [];
			window.RTCPeerConnection = class extends RTCPeerConnection {
				constructor(config) {
					super({ iceServers: [] });
					this.servers = config.iceServers;
					window.peers.push(this);
				}

				getConfiguration() {
					return { iceServers: this.servers };
				}

				async addIceCandidate(candidate) {
					if (!mobile) await super.addIceCandidate(candidate);
					else if (candidate === null) window.lastAttempt = this;
				}
			};
		}, page === phone);
	}

	await desktop.clock.install();
	await desktop.goto(`${url}?lan=${lan ? 1 : 0}`);
	if (!lan) {
		await desktop.fill('#stun-url', 'stun:a.example');
		await desktop.click('#stun button');
	}

	await phone.goto(await readCode(desktop));
	if (!lan) {
		await phone.fill('#stun-url', 'stun:b.example');
		await phone.click('#stun button');
	}

	await paste(desktop, await readCode(phone));
	await desktop.waitForFunction(() => window.peers.filter((peer) => peer.remoteDescription?.type === 'answer').length === 4);
	assert.deepEqual(await desktop.evaluate(() => window.peers.at(-1).servers), lan ? [] : [{ urls: 'stun:a.example' }]);
	assert.deepEqual(await phone.evaluate(() => window.peers.at(-1).servers), lan ? [] : [{ urls: 'stun:b.example' }]);
	await phone.evaluate(() => {
		window.lastAttempt = null;
		Object.defineProperty(document, 'hidden', { value: true, configurable: true });
		document.dispatchEvent(new Event('visibilitychange'));
	});

	await phone.fill('#message', 'Going away');
	await phone.click('#composer .primary');
	await desktop.getByText('Going away').waitFor();
	await phone.evaluate(() => window.peers.find((peer) => peer.connectionState === 'connected').close());
	await desktop.waitForSelector('#reconnect');
	if (expire) {
		// Looking at another tab while the phone is away must not consume
		// the desktop's one remaining manual attempt.
		await desktop.evaluate(() => {
			Object.defineProperty(document, 'hidden', { value: true, configurable: true });
			document.dispatchEvent(new Event('visibilitychange'));
			delete document.hidden;
			document.dispatchEvent(new Event('visibilitychange'));
		});

		await desktop.clock.fastForward(2000);
		assert.ok(await desktop.isVisible('#reconnect'));
	}

	await phone.evaluate(() => {
		delete document.hidden;
		document.dispatchEvent(new Event('visibilitychange'));
	});

	await phone.waitForFunction(() => !!window.lastAttempt);
	await phone.evaluate(() => {
		// Chrome reports failure before the other user presses reconnect.
		const route = window.lastAttempt;
		Object.defineProperty(route, 'connectionState', { value: 'failed' });
		route.dispatchEvent(new Event('connectionstatechange'));
	});

	await phone.waitForSelector('#recovery-hint');
	assert.equal(await phone.innerText('#status'), 'Reconnecting…');
	await phone.fill('#message', 'Queued on the phone');
	await phone.click('#composer .primary');
	if (expire) {
		await desktop.evaluate(() => {
			window.peers.at(-1).addIceCandidate = async () => {
				window.autoStarted = true;
			};
		});
	}

	await desktop.clock.fastForward(20000);
	if (expire) {
		assert.ok(await desktop.evaluate(() => window.autoStarted));
		await desktop.evaluate(() => {
			const auto = window.peers.at(-1);
			Object.defineProperty(auto, 'connectionState', { value: 'failed' });
			auto.dispatchEvent(new Event('connectionstatechange'));
		});

		await desktop.click('#reconnect');
	}

	await desktop.getByText('Connected', { exact: true }).waitFor();
	await desktop.getByText('Queued on the phone', { exact: true }).waitFor();
	assert.ok(await phone.isHidden('#recovery-hint'));
	await desktop.fill('#message', 'Back again');
	await desktop.click('#composer .primary');
	await phone.getByText('Back again').waitFor();
}

test('STUN fallback waits for the scan and preserves unconfirmed messages during interruptions', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t);
	for (const page of [host, guest]) {
		await page.addInitScript(() => {
			// Use real WebRTC without depending on an external STUN service.
			window.RTCPeerConnection = class extends RTCPeerConnection {
				constructor() {
					super({ iceServers: [] });
					if (!window.currentPeer || window.currentPeer.connectionState !== 'connected') {
						window.currentPeer = this;
					}
				}

				async addIceCandidate() {}
			};
		});
	}

	await host.goto(url);
	await host.click('#switch-mode');
	await host.fill('#stun-url', 'stun:a.example');
	await host.click('#stun button');

	const invite = await readCode(host);
	await guest.clock.install();
	await guest.goto(invite);
	await guest.fill('#stun-url', 'stun:b.example');
	await guest.click('#stun button');

	const reply = await readCode(guest);
	await guest.clock.fastForward(90000);
	assert.ok(await guest.locator('#start-checks').isEnabled());
	assert.equal(
		await guest.evaluate(() => window.currentPeer.remoteDescription.sdp.includes('a=candidate:')),
		false,
	);

	await paste(host, reply);
	await host.waitForSelector('#room');
	await guest.waitForSelector('#room');
	await host.evaluate(() => {
		const send = RTCDataChannel.prototype.send;
		RTCDataChannel.prototype.send = function (data) {
			if (typeof data === 'string' && JSON.parse(data).type === 'ack') {
				window.releaseAck = () => send.call(this, data);
				return;
			}

			send.call(this, data);
		};
	});

	await guest.fill('#message', 'Awaiting confirmation');
	await guest.click('#composer .primary');
	await host.waitForFunction(() => !!window.releaseAck);
	await guest.evaluate(() => {
		window.setPeerState = (value) => {
			Object.defineProperty(window.currentPeer, 'connectionState', { value, configurable: true });
			window.currentPeer.dispatchEvent(new Event('connectionstatechange'));
		};

		window.setPeerState('disconnected');
	});

	await guest.clock.fastForward(60000);
	assert.equal(await guest.locator('#status').textContent(), 'Reconnecting…');
	assert.equal(await guest.getAttribute('#status', 'aria-busy'), 'true');
	await guest.getByText('You · Waiting for connection').waitFor();
	await guest.fill('#message', 'Keep this draft');
	await guest.click('#leave');
	assert.match(await guest.innerText('#confirm p'), /Some messages/);
	await guest.evaluate(() => window.setPeerState('connected'));
	assert.equal(await guest.locator('#status').textContent(), 'Connected');
	assert.equal(await guest.getAttribute('#status', 'aria-busy'), 'false');
	await guest.getByText('You · Sending…').waitFor();
	await host.evaluate(() => window.releaseAck());
	await guest.getByText('You · Delivered').waitFor();
	assert.doesNotMatch(await guest.innerText('#confirm p'), /Some messages/);
	await guest.click('#cancel');
	assert.equal(await guest.inputValue('#message'), 'Keep this draft');
	assert.ok(await guest.locator('#composer').isVisible());
});

test('saving a STUN server is optional and keeps local pairing local', async (t) => {
	const page = await pageFor(t, { viewport: { width: 360, height: 740 } });
	await page.addInitScript(() => {
		window.RTCPeerConnection = class extends RTCPeerConnection {
			constructor(config) {
				super({ iceServers: [] });
				window.servers = config.iceServers;
			}
		};
	});

	await page.goto(url);
	await page.click('#switch-mode');

	const save = page.getByLabel('Save on this device');
	assert.equal(await save.isChecked(), false);
	await save.check();
	await page.fill('#stun-url', 'turn:invalid.example');
	await page.click('#stun button');
	assert.equal(await page.evaluate(() => localStorage.getItem('peero.stun')), null);
	await page.fill('#stun-url', 'STUN:example.org:3478');
	await page.click('#stun button');
	await page.waitForSelector('#discovery');
	await page.reload();
	await page.waitForSelector('#lan-mode');
	assert.deepEqual(await page.evaluate(() => window.servers), []);
	await page.click('#switch-mode');
	await page.waitForSelector('#discovery');
	assert.deepEqual(await page.evaluate(() => window.servers), [{ urls: 'stun:example.org:3478' }]);
	await page.click('#switch-mode');
	assert.ok(await save.isChecked());
	await save.uncheck();
	await page.click('#close');
	await page.click('#switch-mode');
	assert.ok(await save.isChecked());
	await save.uncheck();
	await page.click('#stun button');
	await page.waitForSelector('dialog', { state: 'hidden' });
	assert.equal(await page.evaluate(() => localStorage.getItem('peero.stun')), null);
	await page.reload();
	await page.click('#switch-mode');
	assert.equal(await page.inputValue('#stun-url'), '');
	assert.equal(await save.isChecked(), false);
});

test('a tab-only STUN choice cannot silently replace or remove another tab’s saved server', async (t) => {
	const context = await browser.newContext();
	t.after(() => context.close());
	context.setDefaultTimeout(12000);
	await context.addInitScript(() => {
		window.RTCPeerConnection = class extends RTCPeerConnection {
			constructor() {
				super({ iceServers: [] });
			}
		};
	});

	const page = await context.newPage();
	await page.goto(url);
	await page.click('#switch-mode');
	await page.fill('#stun-url', 'stun:temporary.example');
	await page.click('#stun button');

	const other = await context.newPage();
	await other.goto(url);
	await other.click('#switch-mode');
	await other.fill('#stun-url', 'stun:saved.example');
	await other.check('#save-stun');
	await other.click('#stun button');
	await other.waitForSelector('#discovery');
	await page.bringToFront();
	await page.click('#switch-mode');
	assert.equal(await page.inputValue('#stun-url'), 'stun:temporary.example');
	assert.equal(await page.isChecked('#save-stun'), false);
	await page.click('#stun button');
	assert.equal(await page.evaluate(() => localStorage.getItem('peero.stun')), 'stun:saved.example');

	await page.reload();
	await page.click('#switch-mode');
	await page.waitForSelector('#discovery');
	await page.click('#switch-mode');
	await page.uncheck('#save-stun');
	await other.bringToFront();
	await other.click('#switch-mode');
	await other.fill('#stun-url', 'stun:new.example');
	await other.click('#stun button');
	await page.bringToFront();
	await page.click('#stun button');
	assert.match(await page.innerText('#toast'), /Another tab/);
	assert.equal(await page.evaluate(() => localStorage.getItem('peero.stun')), 'stun:new.example');
});

test('blocked storage keeps appearance and STUN usable without promising persistence', async (t) => {
	const page = await pageFor(t);
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'serviceWorker', {
			get() {
				throw new DOMException('Storage blocked', 'SecurityError');
			},
		});

		Object.defineProperty(window, 'localStorage', {
			get() {
				throw new DOMException('Storage blocked', 'SecurityError');
			},
		});

		window.RTCPeerConnection = class extends RTCPeerConnection {
			constructor() {
				super({ iceServers: [] });
			}
		};
	});

	await page.goto(url);
	assert.equal(await page.locator('link[rel="manifest"]').count(), 0);
	await chooseTheme(page, 'dark');
	assert.match(await page.textContent('#themes p'), /this tab only/);
	await page.click('#switch-mode');
	await page.fill('#stun-url', 'stun:temporary.example');
	await page.check('#save-stun');
	await page.click('#stun button');
	await page.waitForSelector('#discovery');
	assert.match(await page.innerText('#toast'), /this tab only/);
	await page.waitForSelector('#enlarge:enabled');
});

test('Device B can configure STUN before scanning and reuse its own server', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t, { viewport: { width: 375, height: 812 } });
	for (const page of [host, guest]) {
		await page.addInitScript(() => {
			window.RTCPeerConnection = class extends RTCPeerConnection {
				constructor(config) {
					super({ iceServers: [] });
					window.servers = config.iceServers;
				}
			};
		});

		await page.goto(url);
	}

	await guest.click('#tab-b');
	await guest.waitForSelector('#lan-mode');
	for (const [page, address] of [[host, 'stun:a.example'], [guest, 'stun:b.example']]) {
		await page.click('#switch-mode');
		await page.fill('#stun-url', address);
		await page.click('#stun button');
		await page.waitForSelector('#discovery');
		assert.equal(await page.locator('#discovery strong').textContent(), address);
	}

	await guest.click('#switch-mode');
	assert.equal(await guest.inputValue('#stun-url'), 'stun:b.example');
	await guest.click('#close');
	await scanCode(guest, host, '#scan-invite');
	await guest.waitForSelector('#guest');
	assert.ok(await guest.locator('#stun-url').isHidden());
	assert.equal(await guest.locator('#discovery strong').textContent(), 'stun:b.example');
	assert.deepEqual(await guest.evaluate(() => window.servers), [{ urls: 'stun:b.example' }]);
	await paste(host, await readCode(guest));
	await guest.waitForSelector('#room');
	await guest.fill('#message', 'previous session');
	await guest.click('#leave');
	await guest.click('#confirm a');
	await guest.waitForSelector('#discovery');
	assert.equal(await guest.locator('#discovery strong').textContent(), 'stun:b.example');
	assert.equal(await guest.inputValue('#message'), '');
	await host.getByText('Disconnected', { exact: true }).waitFor();
	await host.click('#leave');
	await host.click('#confirm a');
	await host.waitForSelector('#discovery');
	assert.ok(await host.locator('#tab-a[aria-selected="true"]').isVisible());
	assert.ok(await guest.locator('#tab-b[aria-selected="true"]').isVisible());
	assert.ok(await guest.locator('#scan-invite').isVisible());
	await paste(guest, await readCode(host));
	await guest.waitForSelector('#guest');
	await paste(host, await readCode(guest));
	await guest.waitForSelector('#room');
	await host.waitForSelector('#room');
});

test('canceling a new STUN invite keeps the previous recovery actions available', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t);
	await host.goto(url);
	await guest.addInitScript(() => {
		RTCPeerConnection.prototype.setRemoteDescription = async () => {
			throw Error();
		};
	});

	await guest.goto(await readCode(host));
	await guest.waitForSelector('#restart');
	await host.click('.brand');

	const invite = new URL(await readCode(host));
	invite.hash = invite.hash.replace(/^#1o/, '#1O');
	await guest.goto(invite.href);
	await guest.waitForSelector('#stun-url');
	await guest.click('#close');
	assert.ok(await guest.isVisible('#restart'));
	await guest.click('#restart');
	await guest.waitForSelector('#scan-invite');
});

test('a second STUN invite replaces an unanswered prompt without falling back to LAN', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t);
	await guest.addInitScript(() => {
		window.RTCPeerConnection = class extends RTCPeerConnection {
			constructor() {
				super({ iceServers: [] });
			}
		};
	});

	await host.goto(url);
	await guest.goto((await readCode(host)).replace('#1o', '#1O'));
	await guest.fill('#stun-url', 'stun:first.example');
	await host.click('.brand');

	const second = (await readCode(host)).replace('#1o', '#1O');
	await guest.goto(second);
	await guest.waitForFunction(() => !location.hash && !document.querySelector('#stun-url').value);
	assert.ok(await guest.isVisible('#stun-url'));
	await guest.fill('#stun-url', 'stun:second.example');
	await guest.click('#stun button');
	await guest.waitForSelector('#guest');
	assert.equal(new URL(await readCode(guest)).hash.slice(3, 25), new URL(second).hash.slice(3, 25));
});

test('opening a different-network invite requires a local STUN choice', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t);
	await host.goto(url);

	const invite = new URL(await readCode(host));
	invite.hash = invite.hash.replace(/^#1o/, '#1O');
	await guest.goto(invite.href);
	await guest.waitForSelector('#stun-url');
	assert.equal(await guest.inputValue('#stun-url'), '');
	await guest.click('#close');
	await guest.waitForSelector('#lan-mode');
	assert.match(new URL(await readCode(guest)).hash, /^#1o/);
});

async function checkTunnelFailure(page, url) {
	await page.route(
		(candidate) => candidate.origin === new URL(url).origin && candidate.pathname === '/',
		async (route) => {
			const response = await route.fetch();
			const body = (await response.text()).replace(
				'<head>',
				'<head><meta name="peero-origin" content="https://test.trycloudflare.com/">',
			);
			await route.fulfill({ response, body });
		},
	);

	await page.addInitScript(() => {
		// Verify the configuration without contacting an external server in tests.
		window.RTCPeerConnection = class extends RTCPeerConnection {
			constructor(config) {
				super({ iceServers: [] });
				window.servers = config.iceServers;
				window.connection = this;
			}
		};
	});

	await page.goto(url);
	await page.waitForSelector('#lan-mode');
	assert.deepEqual(await page.evaluate(() => window.servers), []);

	const localInvite = await readCode(page);
	await page.click('#switch-mode');
	assert.equal(await page.locator('#stun-url').getAttribute('inputmode'), 'url');
	assert.equal(await page.locator('#stun-url').getAttribute('autocorrect'), 'off');
	await page.click('#close');
	assert.equal(await readCode(page), localInvite);
	await page.click('#switch-mode');
	for (const invalid of ['turn:relay.example', 'stun:user@host.example', 'stun:host.example:65536', 'https://host.example']) {
		await page.fill('#stun-url', invalid);
		await page.click('#stun button');
		assert.ok(await page.locator('#stun-url').evaluate((input) => !input.validity.valid));
		assert.deepEqual(await page.evaluate(() => window.servers), []);
	}

	await page.fill('#stun-url', 'stun:a.example:3478');
	await page.click('#stun button');
	await page.waitForSelector('#discovery');
	assert.deepEqual(await page.evaluate(() => window.servers), [
		{ urls: 'stun:a.example:3478' },
	]);

	const invite = await readCode(page);
	assert.match(new URL(invite).hash, /^#1O/);
	assert.ok(!invite.includes('a.example'));
	await page.click('#local-only');
	await page.waitForSelector('#lan-mode');
	assert.deepEqual(await page.evaluate(() => window.servers), []);
	await page.click('#switch-mode');
	await page.waitForSelector('#discovery');
	assert.equal(await page.locator('#discovery strong').textContent(), 'stun:a.example:3478');
	await page.reload();
	await page.click('#tab-b');
	await paste(page, invite);
	await page.waitForSelector('#stun-url');
	assert.deepEqual(await page.evaluate(() => window.servers), []);
	await page.fill('#stun-url', 'stun:b.example');
	await page.click('#stun button');
	await page.waitForSelector('#guest');
	assert.match(new URL(await readCode(page)).hash, /^#1A/);
	assert.deepEqual(await page.evaluate(() => window.servers), [
		{ urls: 'stun:b.example' },
	]);

	await page.click('#start-checks');
	await page.waitForFunction(() => window.connection.remoteDescription.sdp.includes('a=candidate:'));
	await page.waitForSelector('#enlarge:enabled');
	await page.evaluate(() => {
		Object.defineProperty(window.connection, 'connectionState', {
			value: 'failed',
		});

		window.connection.dispatchEvent(new Event('connectionstatechange'));
	});

	await page
		.getByText('Device A did not connect', { exact: false })
		.waitFor();

	assert.ok(await page.isHidden('#error dl'));
	await page.click('#error summary');
	assert.ok(await page.isVisible('#error dl'));
	assert.deepEqual(await page.locator('#error dt').allTextContents(), [
		'This device',
		'Other device',
		'ICE state',
		'Checks sent',
		'Checks received',
		'Replies',
	]);

	await page.click('#retry-mode');
	await page.waitForSelector('#lan-mode');
	assert.ok(await page.locator('#scan-invite').isVisible());
	await page.click('#switch-mode');
	await page.waitForSelector('#discovery');
	assert.equal(await page.locator('#discovery strong').textContent(), 'stun:b.example');
	await page.reload();
	await page.waitForSelector('#enlarge:enabled');
	assert.ok(await page.locator('#tab-a[aria-selected="true"]').isVisible());
}

async function checkStreaming(sender, receiver) {
	// Substitute only the native picker. Chromium writes to real origin-private files.
	await receiver.evaluate(() => {
		window.showSaveFilePicker = async ({ suggestedName }) => {
			const root = await navigator.storage.getDirectory();
			return root.getFileHandle(suggestedName, { create: true });
		};
	});

	await sender.evaluate(() => {
		const block = new Uint8Array(1024 * 1024);
		for (let i = 0; i < block.length; i++) block[i] = i % 251;

		const transfer = new DataTransfer();
		transfer.items.add(new File(Array(50).fill(block), 'decline.bin'));
		transfer.items.add(new File(Array(51).fill(block), 'cancel.bin'));
		transfer.items.add(
			new File([...Array(101).fill(block), 'end'], 'large.bin'),
		);

		document.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer }));
	});

	await receiver.getByText('Peer · Incoming file').waitFor();
	await receiver.locator('#feed').getByText('Files of 50 MiB or more', { exact: false }).waitFor();
	await receiver.click('#leave');
	assert.match(await receiver.innerText('#confirm p'), /Unfinished file transfers/);
	await receiver.click('#cancel');
	await sender.fill('#message', 'Still here');
	await sender.click('#composer .primary');
	await receiver.getByText('Still here').waitFor();
	await receiver.getByRole('button', { name: 'Decline' }).click();
	await sender.getByText('You · Declined').waitFor();

	const accept = receiver.getByRole('button', { name: 'Accept & save' });
	await accept.click();
	await receiver.locator('progress').waitFor();
	await receiver.getByRole('button', { name: 'Cancel', exact: true }).click();
	await sender.getByText('You · Canceled by peer').waitFor();
	await accept.click();
	await sender.getByText('You · Saved by peer').waitFor({ timeout: 90000 });
	assert.equal(
		await receiver.evaluate(async () => {
			const root = await navigator.storage.getDirectory();
			const file = await (await root.getFileHandle('large.bin')).getFile();
			const block = 1024 * 1024;
			if (file.size !== 101 * block + 3) return false;

			for (let i = 0; i < 101; i++) {
				const bytes = new Uint8Array(
					await file.slice(i * block, (i + 1) * block).arrayBuffer(),
				);
				for (let j = 0; j < bytes.length; j++) {
					if (bytes[j] !== j % 251) return false;
				}
			}

			return (await file.slice(-3).text()) === 'end';
		}),
		true,
	);

	await receiver.evaluate(() => {
		window.showSaveFilePicker = async () => ({
			createWritable: async () => ({
				write: async () => {
					throw new Error('Disk full');
				},
				abort: async () => {},
			}),
		});
	});

	const offer = () => sender.evaluate(() => {
		const transfer = new DataTransfer();
		transfer.items.add(
			new File([new Uint8Array(50 * 1024 * 1024)], 'retry.bin'),
		);

		document.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer }));
	});
	await offer();
	await accept.click();
	await sender.getByText('You · Peer could not save file').waitFor();
	await offer();
	await accept.waitFor();
	await sender.getByRole('button', { name: 'Cancel', exact: true }).click();
	await receiver.getByText('Peer · Canceled by peer').waitFor();
	await receiver.evaluate(() => {
		window.showSaveFilePicker = undefined;
	});

	await offer();
	await sender
		.getByText('You · Receiver needs Chrome or Edge with direct saving')
		.waitFor();
}

test('losing the camera stops scanning and retry reads the same kind of QR code', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t);
	await host.goto(url);
	await guest.goto(url);
	await guest.click('#tab-b');
	await guest.evaluate(() => {
		navigator.mediaDevices.getUserMedia = async () => {
			const canvas = document.createElement('canvas');
			const stream = canvas.captureStream(10);
			canvas.getContext('2d').fillRect(0, 0, 300, 150);
			return stream;
		};
	});

	await guest.click('#scan-invite');
	await guest.waitForSelector('#camera-loading', { state: 'hidden' });
	await guest.locator('video').evaluate((video) => {
		const [track] = video.srcObject.getVideoTracks();
		track.stop();
		track.dispatchEvent(new Event('ended'));
	});

	assert.ok(await guest.isVisible('#camera-lost'));
	assert.ok(await guest.locator('video').evaluate((video) => video.srcObject === null));
	await scanCode(guest, host, '#retry-camera');
	await guest.waitForSelector('#guest');
	await paste(host, await readCode(guest));
	await guest.waitForSelector('#room');
});

test('late camera permission cannot replace the reopened scanner', async (t) => {
	const page = await pageFor(t);
	await page.goto(url);
	await page.evaluate(() => {
		window.requests = [];
		navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => window.requests.push(resolve));
		window.grant = (index) => {
			const canvas = document.createElement('canvas');
			const stream = canvas.captureStream(10);
			canvas.getContext('2d').fillRect(0, 0, 300, 150);
			window.requests[index](stream);
			return stream.getVideoTracks()[0];
		};
	});

	await page.click('#scan');
	await page.click('#close');
	await page.click('#tab-b');
	await page.click('#scan-invite');
	assert.ok(await page.isVisible('#camera-loading'));
	await page.evaluate(() => {
		window.currentTrack = window.grant(1);
	});

	await page.waitForFunction(
		() => document.querySelector('video').videoWidth > 0,
	);

	await page.evaluate(() => {
		window.lateTrack = window.grant(0);
	});

	await page.waitForFunction(() => window.lateTrack.readyState === 'ended');
	await page.waitForSelector('#camera-loading', { state: 'hidden' });
	assert.equal(await page.evaluate(() => window.currentTrack.readyState), 'live');
	await page.click('#close');
	await page.waitForFunction(() => window.currentTrack.readyState === 'ended');
});

test('native detection skips the decoder and fits a landscape phone', async (t) => {
	const page = await pageFor(t, {
		viewport: { width: 812, height: 375 },
		hasTouch: true,
		isMobile: true,
	});
	const source = await pageFor(t);
	await source.goto(url);

	const invite = await readCode(source);
	const requests = [];
	page.on('request', (r) => requests.push(r.url()));
	await page.goto(url);
	await page.evaluate((link) => {
		const result = Promise.withResolvers();
		window.finishScan = () => result.resolve([{ rawValue: link }]);
		window.BarcodeDetector = class {
			detect() {
				return result.promise;
			}
		};

		navigator.mediaDevices.getUserMedia = async () => {
			const canvas = document.createElement('canvas');
			canvas.width = 1280;
			canvas.height = 720;

			const stream = canvas.captureStream(10);
			canvas.getContext('2d').fillRect(0, 0, 1280, 720);
			return stream;
		};
	}, invite);

	await page.click('#tab-b');
	await page.click('#scan-invite');
	await page.waitForFunction(
		() => document.querySelector('video').videoWidth > 0,
	);

	await checkBottomSheet(page);

	assert.ok(
		await page
			.locator('#scanner')
			.evaluate(
				(el) => el.scrollWidth === el.clientWidth
					&& el.scrollHeight === el.clientHeight,
			),
	);

	await page.evaluate(() => window.finishScan());
	await page.waitForSelector('#guest');
	assert.ok(!requests.some((r) => r.includes('/decoder-')));
});

test('wrong pasted link types leave both pairing roles intact', async (t) => {
	const page = await pageFor(t),
		other = await pageFor(t);
	await page.goto(url);
	await other.goto(url);

	const original = await readCode(page);
	const invite = await readCode(other);
	await page.click('#paste-reply');
	await page.fill('#manual textarea', invite);
	await page.click('#manual button');
	await page.waitForSelector('#error');
	assert.ok(await page.isHidden('#restart'));
	await page.click('#dismiss-error');
	assert.ok(await page.isHidden('#error'));
	assert.equal(await readCode(page), original);
	await other.goto(original);

	const reply = await readCode(other);
	await page.click('#tab-b');
	await page.click('#paste');
	assert.equal(await page.inputValue('#manual textarea'), '');
	await page.fill('#manual textarea', reply);
	await page.click('#manual button');
	await page
		.getByText('Use the invite from Device A.', { exact: false })
		.waitFor();

	await page.click('#tab-a');
	await paste(page, reply);
	await page.waitForSelector('#room');
});

test('a full session preserves the unsent draft and attachment', async (t) => {
	const { host } = await pair(t);
	await host.evaluate(async () => {
		const form = document.querySelector('#composer'),
			input = document.querySelector('#message');
		for (let i = 0; i < 999; i++) {
			input.value = 'message';
			form.requestSubmit();
		}

		const data = new DataTransfer();
		data.items.add(
			new File(
				[
					await new Promise((resolve) => document.querySelector('#qr').toBlob(resolve)),
				],
				'draft.png',
				{
					type: 'image/png',
				},
			),
		);

		input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data }));
		input.value = 'keep both';
		form.requestSubmit();
	});

	await host.getByText('Session full.', { exact: false }).waitFor();
	assert.equal(await host.inputValue('#message'), 'keep both');
	assert.ok(await host.locator('#draft').isVisible());
	await host.getByRole('button', { name: 'Remove attachment' }).click();
	await host.click('#composer .primary');
	await host.fill('#message', 'last draft');
	await host.click('#composer .primary');
	assert.equal(await host.inputValue('#message'), 'last draft');
});

async function dropFiles(page, files) {
	await page.evaluate((entries) => {
		const data = new DataTransfer();
		for (const [name, size] of entries) {
			data.items.add(new File([new Uint8Array(size)], name));
		}

		document.dispatchEvent(new DragEvent('drop', { dataTransfer: data }));
	}, files);
}

const MiB = 1024 ** 2;

async function useTestFolder(page) {
	await page.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		window.folder = await root.getDirectoryHandle('Photos', { create: true });
		window.showDirectoryPicker = async ({ mode }) => {
			if (mode !== 'readwrite') throw Error();

			return window.folder;
		};
	});
}

test('choosing a folder during a buffered transfer also saves the in-flight file', async (t) => {
	const { host, guest } = await pair(t);
	await useTestFolder(guest);
	await host.evaluate(() => {
		const send = RTCDataChannel.prototype.send;
		RTCDataChannel.prototype.send = function (data) {
			if (data instanceof Uint8Array) {
				window.releaseFile = () => send.call(this, data);
				return;
			}

			send.call(this, data);
		};
	});

	await dropFiles(host, [['started.txt', 42]]);
	await host.waitForFunction(() => !!window.releaseFile);
	await guest.click('#choose-folder');
	await guest.waitForSelector('#unset-folder');
	await host.evaluate(() => window.releaseFile());
	await host.getByText('You · Saved by peer').waitFor();
	assert.equal(await guest.evaluate(async () => {
		const handle = await window.folder.getFileHandle('started.txt');
		return (await handle.getFile()).size;
	}), 42);

	assert.ok(await guest.isHidden('#save-all'));
});

test('canceling a folder transfer leaves a pre-existing empty file alone', async (t) => {
	const { host, guest } = await pair(t);
	await useTestFolder(guest);
	await guest.evaluate(async () => {
		await window.folder.getFileHandle('same.txt', { create: true });

		const open = FileSystemFileHandle.prototype.createWritable;
		FileSystemFileHandle.prototype.createWritable = async function () {
			const writer = await open.call(this);
			writer.write = () => new Promise((resolve) => {
				window.completeWrite = resolve;
			});

			return writer;
		};
	});

	await guest.click('#choose-folder');
	await guest.waitForSelector('#unset-folder');
	await dropFiles(host, [['same.txt', 128]]);
	await guest.waitForFunction(() => !!window.completeWrite);
	await guest.click('#unset-folder');
	await guest.getByRole('button', { name: 'Cancel', exact: true }).click();
	await guest.evaluate(() => window.completeWrite());
	await host.getByText('You · Canceled by peer').waitFor();
	await guest.waitForFunction(async () => {
		const names = [];
		for await (const name of window.folder.keys()) names.push(name);
		return names.length === 1 && names[0] === 'same.txt';
	});

	await dropFiles(host, [['next.txt', 16]]);
	await guest.waitForSelector('[download="next.txt"]');
});

test('failed folder writes remove empty placeholders and preserve external edits', async (t) => {
	const { host, guest } = await pair(t);
	await useTestFolder(guest);
	await guest.evaluate(() => {
		const open = FileSystemFileHandle.prototype.createWritable;
		FileSystemFileHandle.prototype.createWritable = async function () {
			const writer = await open.call(this);
			writer.write = async () => {
				if (this.name === 'edited.txt') {
					const other = await open.call(this);
					await other.write('Keep me');
					await other.close();
				}

				throw new Error('Write failed');
			};

			return writer;
		};
	});

	await guest.click('#choose-folder');
	await guest.waitForSelector('#unset-folder');
	await dropFiles(host, [['failed.txt', 100], ['edited.txt', 100]]);
	await guest.getByText('Peer · Write failed').nth(1).waitFor();
	await guest.waitForFunction(async () => {
		for await (const name of window.folder.keys()) {
			if (name === 'failed.txt') return false;
		}

		return true;
	});

	assert.equal(await guest.evaluate(async () => {
		const handle = await window.folder.getFileHandle('edited.txt');
		return (await handle.getFile()).text();
	}), 'Keep me');
});

test('a folder takes pending and new transfers and can save earlier files without overwrites', async (t) => {
	const { host, guest } = await pair(t);
	await useTestFolder(guest);
	await guest.evaluate(async () => {
		const file = await window.folder.getFileHandle('old.txt', { create: true });
		const writer = await file.createWritable();
		await writer.write('original');
		await writer.close();
	});

	await host.setInputFiles('#files', ['manual.txt', 'old.txt', 'other.txt'].map((name) => ({
		name,
		mimeType: 'text/plain',
		buffer: Buffer.from(name),
	})));

	await guest.locator('#feed a[download]').nth(2).waitFor();

	const download = guest.waitForEvent('download');
	await guest.click('[download="manual.txt"]');
	await (await download).path();
	await dropFiles(host, [['pending.bin', 50 * MiB], ['empty.txt', 0]]);
	await guest.getByText('Accept & save').waitFor();
	await guest.click('#choose-folder');
	await guest.waitForSelector('#save-all');
	assert.match(await guest.innerText('#save-all p'), /2 earlier files/);
	assert.ok(await guest.getByText('Accept & save').isHidden());
	await guest.click('#save-all .action');
	await guest.getByText('Saved as old (1).txt', { exact: false }).waitFor();
	await host.getByText('You · Saved by peer').nth(1).waitFor({ timeout: 60000 });
	assert.match(await guest.innerText('#choose-folder'), /Photos/);

	const files = await guest.evaluate(async () => {
		const results = {};
		for await (const [name, handle] of window.folder) {
			const file = await handle.getFile();
			results[name] = file.size > 100 ? file.size : await file.text();
		}

		return results;
	});
	assert.deepEqual(files, {
		'old.txt': 'original',
		'old (1).txt': 'old.txt',
		'other.txt': 'other.txt',
		'empty.txt': '',
		'pending.bin': 50 * MiB,
	});

	const photo = await host.locator('.brand img').screenshot();
	await host.setInputFiles('#files', { name: 'new.png', mimeType: 'image/png', buffer: photo });
	await guest.getByRole('button', { name: 'View new.png' }).waitFor();
	await guest.click('#unset-folder');
	await dropFiles(host, [['manual-again.txt', 7]]);
	await guest.waitForSelector('[download="manual-again.txt"]');
	await guest.click('#choose-folder');
	await guest.waitForSelector('#save-all');
	assert.match(await guest.innerText('#save-all p'), /the earlier file/);
	await guest.click('#save-all .outline');
	assert.ok(await guest.isVisible('[download="manual-again.txt"]'));
	await dropFiles(host, [['after-skip.txt', 8]]);
	await host.getByText('You · Saved by peer').nth(3).waitFor();
	assert.deepEqual(await guest.evaluate(async () => {
		const names = [];
		for await (const name of window.folder.keys()) names.push(name);
		return [names.includes('manual-again.txt'), names.includes('after-skip.txt')];
	}), [false, true]);
});

test('denied folder access leaves earlier files available and allows retrying a pending file', async (t) => {
	const { host, guest } = await pair(t);
	await useTestFolder(guest);
	await dropFiles(host, [['before.txt', 4]]);
	await guest.waitForSelector('[download="before.txt"]');
	await guest.evaluate(() => {
		window.showDirectoryPicker = async () => ({
			name: 'Read only',
			async getFileHandle() {
				throw new DOMException('Denied', 'NotAllowedError');
			},
		});
	});

	await guest.click('#choose-folder');
	await guest.click('#save-all .action');
	await guest.getByText('Peer · Save failed').waitFor();
	assert.ok(await guest.isVisible('[download="before.txt"]'));
	await dropFiles(host, [['pending.txt', 3]]);
	await guest.getByText('Accept & save').waitFor();
	await useTestFolder(guest);
	await guest.click('#choose-folder');
	await guest.click('#save-all .action');
	await guest.getByText('Peer · Saved to disk').nth(1).waitFor();
	await host.getByText('You · Saved by peer').waitFor();
});

test('disconnect during finalization preserves a successful local save', async (t) => {
	const { host, guest } = await pair(t);
	await guest.evaluate(() => {
		window.showSaveFilePicker = async () => {
			const root = await navigator.storage.getDirectory();
			window.handle = await root.getFileHandle('final.bin', { create: true });
			return {
				createWritable: async () => {
					const writer = await window.handle.createWritable();
					return {
						write: (part) => writer.write(part),
						abort: () => writer.abort(),
						close: async () => {
							await writer.close();
							await new Promise((resolve) => (window.finishSave = resolve));
						},
					};
				},
			};
		};
	});

	await dropFiles(host, [['final.bin', 50 * MiB]]);
	await guest.getByText('Accept & save').click();
	await guest.waitForFunction(() => !!window.finishSave, null, {
		timeout: 60000,
	});

	await host.close();
	await guest.waitForSelector('.offline');
	await guest.evaluate(() => window.finishSave());
	await guest.getByText('Saved to disk', { exact: false }).waitFor();
	assert.equal(
		await guest.evaluate(async () => (await window.handle.getFile()).size),
		50 * MiB,
	);
});

test('only bytes above the cumulative receive budget require approval', async (t) => {
	const { host, guest } = await pair(t);
	const photo = ['photo.jpg', 10 * MiB];
	await dropFiles(host, [photo]);

	const download = guest.waitForEvent('download');
	await guest.getByText('Save file', { exact: true }).click();
	await (await download).path();

	await dropFiles(host, [
		['a', 40 * MiB],
		['b', 40 * MiB],
		['c', 5 * MiB],
		photo,
		['fits', 5 * MiB],
		['d', 1],
	]);

	await guest.getByText('Accept & save').waitFor({ timeout: 60000 });

	const offer = guest.locator('article').filter({ hasText: 'Accept & save' });
	assert.match(await offer.innerText(), /photo\.jpg/);
	assert.match(await offer.innerText(), /100 MiB memory limit/);
	assert.equal(await guest.getByText('Save file', { exact: true }).count(), 4);
	await guest.getByText('Decline', { exact: true }).click();
	await host.getByText('You · Declined').waitFor();
	await offer.getByText('d', { exact: true }).waitFor();
	assert.equal(await guest.getByText('Save file', { exact: true }).count(), 5);
	await guest.getByText('Decline', { exact: true }).click();
	assert.ok(await guest.locator('#feed').getByText('100 MiB memory limit', { exact: false }).isHidden());
});

test('simultaneous file transfers deliver the correct bytes both ways', async (t) => {
	const { host, guest } = await pair(t);
	const send = async (from, to, name) => {
		const buffer = randomBytes(2 * MiB + 17);
		await from.setInputFiles('#files', {
			name,
			mimeType: 'application/octet-stream',
			buffer,
		});

		const download = to.waitForEvent('download');
		await to.getByText('Save file', { exact: true }).click();
		assert.deepEqual(await readFile(await (await download).path()), buffer);
	};

	await Promise.all([
		send(host, guest, 'out.bin'),
		send(guest, host, 'in.bin'),
	]);
});

test('repeated native misses fall back to the bundled QR reader', async (t) => {
	const scanner = await pageFor(t),
		source = await pageFor(t);
	await source.goto(url);
	await scanner.goto(url);
	await scanner.click('#tab-b');
	await scanCode(scanner, source, '#scan-invite', { nativeMisses: true });
	await scanner.waitForSelector('#guest');
	assert.ok(await scanner.evaluate(() => window.misses >= 3));
});

test('a broken invite offers a fresh start without network diagnostics', async (t) => {
	const page = await pageFor(t, { viewport: { width: 320, height: 640 } });
	await page.goto(`${url}#invalid`);
	await page.waitForSelector('#error');
	assert.ok(await page.isHidden('#error details'));
	assert.ok(await page.isHidden('#retry-mode'));
	assert.ok(await page.isHidden('#dismiss-error'));
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await page.click('#restart');
	await page.waitForSelector('#enlarge:enabled');
	assert.ok(await page.isHidden('#error'));
});

test('a valid invite restores pairing after an invalid fragment in the same tab', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t);
	await host.goto(url);
	await guest.goto(`${url}#invalid`);
	await guest.waitForSelector('#error');
	await guest.goto(await readCode(host));
	await guest.waitForSelector('#guest');
	assert.ok(await guest.locator('#error').isHidden());
	await paste(host, await readCode(guest));
	await host.waitForSelector('#room');
	await guest.waitForSelector('#room');
});

test('reject a reply with the wrong network mode and keep the original session usable', async (t) => {
	const host = await pageFor(t);
	const guest = await pageFor(t);
	await host.goto(url);
	await guest.goto(await readCode(host));

	const reply = await readCode(guest);
	await paste(host, reply.replace('#1a', '#1A'));
	await host.waitForSelector('#error');
	assert.ok(await host.locator('#scan').isEnabled());
	await paste(host, reply);
	await host.waitForSelector('#room');
	await guest.waitForSelector('#room');
});
