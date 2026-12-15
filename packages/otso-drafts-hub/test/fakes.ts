import type { NamespaceLike, SocketLike, StateLike, StorageLike, StubLike } from '../src/cloudflare';

export class FakeStorage implements StorageLike {
	data = new Map<string, unknown>();
	alarm: number | null = null;
	async get<T>(key: string) { return this.data.get(key) as T | undefined; }
	async put(key: string, value: unknown) { this.data.set(key, value); }
	async delete(keys: string[]) { let n = 0; for (const key of keys) if (this.data.delete(key)) n++; return n; }
	async list<T>(options: { prefix: string }) {
		return new Map([...this.data].filter(([key]) => key.startsWith(options.prefix)).sort(([a], [b]) => a < b ? -1 : 1)) as Map<string, T>;
	}
	async getAlarm() { return this.alarm; }
	async setAlarm(time: number) { this.alarm = time; }
	async deleteAlarm() { this.alarm = null; }
}

export class FakeSocket implements SocketLike {
	sent: (string | Uint8Array)[] = [];
	attachment: unknown = null;
	closed?: number;
	send(message: string | ArrayBuffer | Uint8Array) { this.sent.push(typeof message === 'string' ? message : new Uint8Array(message as ArrayBuffer)); }
	close(code?: number) { this.closed = code; }
	serializeAttachment(value: unknown) { this.attachment = structuredClone(value); }
	deserializeAttachment() { return this.attachment; }
	take(): (string | Uint8Array)[] { const out = this.sent; this.sent = []; return out; }
}

export class FakeState implements StateLike {
	storage = new FakeStorage();
	sockets: FakeSocket[] = [];
	pending: Promise<unknown>[] = [];
	async blockConcurrencyWhile<T>(work: () => Promise<T>) { return work(); }
	acceptWebSocket(socket: SocketLike) { this.sockets.push(socket as FakeSocket); }
	getWebSockets() { return this.sockets; }
	waitUntil(promise: Promise<unknown>) { this.pending.push(promise); }
}

/** A namespace whose objects are made on first use, one per name. */
export class FakeNamespace<T extends StubLike> implements NamespaceLike {
	objects = new Map<string, T>();
	constructor(private readonly make: (name: string) => T) {}
	idFromName(name: string) { return name; }
	get(id: unknown): StubLike {
		const name = id as string;
		if (!this.objects.has(name)) this.objects.set(name, this.make(name));
		return this.objects.get(name)!;
	}
}
