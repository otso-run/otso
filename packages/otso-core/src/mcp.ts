/**
 * What a plugin needs to offer tools to AI clients over the Model Context Protocol
 * (https://modelcontextprotocol.io/). A plugin provides tools through the `mcp-tools` slot;
 * the MCP plugin serves them. Nothing here speaks the protocol.
 */
import { defineSlot } from './kit';

export type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export interface McpToolResult { content: McpContent[]; isError?: boolean; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> }

export interface McpTool {
	name: string;
	title?: string;
	description: string;
	/** JSON Schema for the arguments. */
	inputSchema: Record<string, unknown>;
	annotations?: Record<string, boolean | string>;
	_meta?: Record<string, unknown>;
	/** Only for a client that draws MCP Apps: a tool that opens a view, or one a view calls itself. */
	app?: boolean;
	/** A thrown error becomes the tool's answer, marked as an error, for the model to act on. */
	call(args: Record<string, unknown>): Promise<McpToolResult>;
}

/** Who is calling: already checked to hold a live access token for this site. */
export interface McpCaller {
	/** The `Authorization` header as sent, to pass on to an endpoint that checks scopes itself. */
	authorization: string;
	me: string;
	clientId?: string;
}
/** Makes a plugin's tools for one caller. A tool must check the caller's scopes for what it does. */
export type McpToolProvider = (caller: McpCaller) => McpTool[];
export const MCP_TOOLS = defineSlot<McpToolProvider>('mcp-tools', { multiple: true });

/**
 * A resource on this site that clients sign in for (RFC 8707), such as the MCP endpoint.
 * An authorization server offers `scopes` to a client that names the resource and asks for none.
 */
export interface ProtectedResource { resource: string; scopes: string[] }
export const PROTECTED_RESOURCES = defineSlot<ProtectedResource>('protected-resources', { multiple: true });
