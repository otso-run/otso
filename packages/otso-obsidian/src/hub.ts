/**
 * The drafts hub's HTTP and WebSocket API (`@otso/drafts-hub`). HTTP goes through a `request`
 * function so Obsidian can use `requestUrl`, which isn't held to CORS; sockets carry the token
 * as a subprotocol, since a browser WebSocket can't send an Authorization header.
 */
import { bearerProtocol, SUBPROTOCOL } from '@otso/drafts-hub/protocol';

export interface DraftSummary { id: string; type: string; title: string; modified: number; deleted: boolean; posted?: number; heads: string[] }

export interface HttpRequest { url: string; method: string; headers: Record<string, string>; body?: ArrayBuffer | string }
export interface HttpResponse { status: number; arrayBuffer: ArrayBuffer; text: string }
export type Http = (request: HttpRequest) => Promise<HttpResponse>;

/** The part of a WebSocket the sync code needs. */
export interface Socket {
	binaryType: string;
	readyState: number;
	send(data: Uint8Array | string): void;
	close(): void;
	addEventListener(type: 'open' | 'close' | 'error', listener: () => void): void;
	addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}
export type SocketFactory = (url: string, protocols: string[]) => Socket;

export class HubError extends Error {
	constructor(message: string, readonly status: number) { super(message); }
}

const octets = 'application/octet-stream';

export class HubClient {
	constructor(
		readonly base: string,
		private readonly token: () => string,
		private readonly http: Http,
		private readonly socket: SocketFactory
	) {}

	private url(path: string): string { return this.base.replace(/\/+$/, '') + path; }

	private async call(path: string, method: string, accept: string, body?: Uint8Array): Promise<HttpResponse> {
		const headers: Record<string, string> = { Authorization: `Bearer ${this.token()}`, Accept: accept };
		if (body) headers['Content-Type'] = octets;
		const response = await this.http({ url: this.url(path), method, headers, body: body ? body.slice().buffer : undefined });
		if (response.status === 401 || response.status === 403) throw new HubError('The drafts hub didn’t accept your sign-in. Sign in again in Otso’s settings.', response.status);
		return response;
	}

	/** Every draft the hub has, deleted ones too, newest first. */
	async list(): Promise<DraftSummary[]> {
		const response = await this.call('/v1/drafts', 'GET', 'application/json');
		if (response.status !== 200) throw new HubError(`The drafts hub answered ${response.status}.`, response.status);
		const value = JSON.parse(response.text) as { drafts?: DraftSummary[] };
		return Array.isArray(value.drafts) ? value.drafts : [];
	}

	/** The draft's whole Automerge document, or null when the hub has none. */
	async get(id: string): Promise<Uint8Array | null> {
		const response = await this.call(`/v1/drafts/${id}`, 'GET', octets);
		if (response.status === 404) return null;
		if (response.status !== 200) throw new HubError(`The drafts hub answered ${response.status}.`, response.status);
		return new Uint8Array(response.arrayBuffer);
	}

	/** Sends a saved document; the hub merges it and answers with the merged document. */
	async post(id: string, document: Uint8Array): Promise<Uint8Array> {
		const response = await this.call(`/v1/drafts/${id}`, 'POST', octets, document);
		if (response.status !== 200) throw new HubError(`The drafts hub answered ${response.status}.`, response.status);
		return new Uint8Array(response.arrayBuffer);
	}

	/**
	 * Marks the draft deleted on every device. A draft the hub never had is fine too. `posted`: it was
	 * posted, so a device that hadn't heard can't bring it back by editing it.
	 */
	async remove(id: string, posted = false): Promise<void> {
		const response = await this.call(`/v1/drafts/${id}${posted ? '?posted=1' : ''}`, 'DELETE', '*/*');
		if (response.status !== 204 && response.status !== 404) throw new HubError(`The drafts hub answered ${response.status}.`, response.status);
	}

	private open(path: string): Socket {
		const url = this.url(path).replace(/^http/, 'ws');
		const socket = this.socket(url, [SUBPROTOCOL, bearerProtocol(this.token())]);
		socket.binaryType = 'arraybuffer';
		return socket;
	}

	/** A socket of Automerge sync messages for one draft. */
	live(id: string): Socket { return this.open(`/v1/drafts/${id}/sync`); }

	/** A socket that says `{"type":"changed","draft":{...}}` whenever any draft changes. */
	events(): Socket { return this.open('/v1/drafts/events'); }
}

/** Bytes from a socket message, whichever form the runtime delivers them in. */
export function messageBytes(data: unknown): Uint8Array | null {
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	return null;
}
