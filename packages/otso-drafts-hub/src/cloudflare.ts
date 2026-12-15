/**
 * The small part of the Workers runtime the hub uses, typed here so the Durable Objects can be
 * tested with fakes in Bun. On Cloudflare these are the real `DurableObjectState`,
 * `DurableObjectNamespace` and hibernatable WebSockets.
 */

export interface StorageLike {
	get<T = unknown>(key: string): Promise<T | undefined>;
	put(key: string, value: unknown): Promise<void>;
	delete(keys: string[]): Promise<number | void>;
	list<T = unknown>(options: { prefix: string }): Promise<Map<string, T>>;
	getAlarm(): Promise<number | null>;
	setAlarm(time: number): Promise<void>;
	deleteAlarm(): Promise<void>;
}

export interface SocketLike {
	send(message: string | ArrayBuffer | Uint8Array): void;
	close(code?: number, reason?: string): void;
	serializeAttachment(value: unknown): void;
	deserializeAttachment(): unknown;
}

export interface StateLike {
	storage: StorageLike;
	blockConcurrencyWhile<T>(work: () => Promise<T>): Promise<T>;
	acceptWebSocket(socket: SocketLike, tags?: string[]): void;
	getWebSockets(tag?: string): SocketLike[];
	waitUntil?(promise: Promise<unknown>): void;
}

export interface StubLike { fetch(request: Request): Promise<Response> }
export interface NamespaceLike { idFromName(name: string): unknown; get(id: unknown): StubLike }

/** `new WebSocketPair()` on Cloudflare; a test passes its own. */
export type SocketPairFactory = () => { client: unknown; server: SocketLike };

export const workersSocketPair: SocketPairFactory = () => {
	const pair = new (globalThis as unknown as { WebSocketPair: new () => Record<0 | 1, SocketLike> }).WebSocketPair();
	return { client: pair[0], server: pair[1] };
};

/** A 101 response that hands the client end of a socket back to the Worker runtime. */
export function upgraded(client: unknown): Response {
	return new Response(null, { status: 101, webSocket: client } as ResponseInit);
}
