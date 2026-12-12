// Paired devices: devices.json holds a sha256 of each token, never the token.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Device, DeviceKind } from '@gjetr-live/protocol';

export interface DeviceRecord extends Device {
	tokenHash: string;
	createdAt: string;
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export class DeviceRegistry {
	readonly #file: string;
	constructor(file: string) {
		this.#file = file;
	}

	list(): DeviceRecord[] {
		if (!existsSync(this.#file)) return [];
		return JSON.parse(readFileSync(this.#file, 'utf8')) as DeviceRecord[];
	}

	add(name: string, kind: DeviceKind): { device: Device; token: string } {
		const token = randomBytes(24).toString('base64url');
		const device: Device = { id: `${kind}-${randomUUID().slice(0, 8)}`, kind, name };
		this.#write([...this.list(), { ...device, tokenHash: hash(token), createdAt: new Date().toISOString() }]);
		return { device, token };
	}

	remove(idOrName: string): boolean {
		const all = this.list();
		const rest = all.filter((d) => d.id !== idOrName && d.name !== idOrName);
		if (rest.length === all.length) return false;
		this.#write(rest);
		return true;
	}

	authorize(token: string): Device | null {
		const h = hash(token);
		const d = this.list().find((r) => r.tokenHash === h);
		return d ? { id: d.id, kind: d.kind, name: d.name } : null;
	}

	#write(records: DeviceRecord[]): void {
		mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
		const tmp = `${this.#file}.tmp`;
		writeFileSync(tmp, JSON.stringify(records, null, 2) + '\n', { mode: 0o600 });
		renameSync(tmp, this.#file);
	}
}
