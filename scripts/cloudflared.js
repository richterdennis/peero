import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

// SHA-256 digests from the official Cloudflare GitHub release.
const version = '2026.12.2';
const digests = {
	'windows-amd64.exe':
		'6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264',
	'linux-amd64':
		'758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2',
	'linux-arm64':
		'4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947',
	'darwin-amd64.tgz':
		'f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97',
	'darwin-arm64.tgz':
		'9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3',
};

export async function cloudflared() {
	if (process.env.CLOUDFLARED_PATH) {
		return resolve(process.env.CLOUDFLARED_PATH);
	}

	const os = process.platform === 'win32' ? 'windows' : process.platform;
	const arch = process.arch === 'x64' ? 'amd64' : process.arch;
	const suffix = os === 'windows' ? '.exe' : os === 'darwin' ? '.tgz' : '';
	const target = `${os}-${arch}${suffix}`;

	if (!digests[target]) {
		throw Error(
			'Install cloudflared and set CLOUDFLARED_PATH to the executable.',
		);
	}

	const dir = resolve('node_modules', '.cache', 'peero', version);
	const name = `cloudflared-${target}`;
	const path = join(dir, name);

	await mkdir(dir, { recursive: true });

	let bytes;
	try {
		bytes = await readFile(path);
	}
	catch (error) {
		if (error.code !== 'ENOENT') throw error;
	}

	const cached = !!bytes;
	if (!cached) {
		console.log(`Downloading cloudflared ${version} from GitHub…`);

		const response = await fetch(
			`https://github.com/cloudflare/cloudflared/releases/download/${version}/${name}`,
			{ signal: AbortSignal.timeout(120000) },
		);

		if (!response.ok) {
			throw Error(`cloudflared download failed: ${response.status}`);
		}

		bytes = Buffer.from(await response.arrayBuffer());
	}

	if (createHash('sha256').update(bytes).digest('hex') !== digests[target]) {
		throw Error(
			`cloudflared checksum mismatch. Remove ${path} and try again.`,
		);
	}

	if (!cached) {
		const temp = `${path}.${process.pid}`;
		await writeFile(temp, bytes, { mode: 0o700 });
		await rename(temp, path);
	}

	if (os !== 'darwin') return path;

	execFileSync('tar', ['-xzf', path, '-C', dir, 'cloudflared']);

	return join(dir, 'cloudflared');
}
