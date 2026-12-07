/**
 * Email signups for a newsletter on Buttondown. A form on your site posts an address here;
 * the plugin passes it to Buttondown with your API key, which never reaches a browser, and
 * Buttondown sends the reader a confirmation email before they are subscribed.
 */
import { definePlugin } from '@otso/core';
import { subscribe, type SubscribeResult } from './buttondown';

export { applyNewsletterTheme, looksLikeEmail, readNewsletter, subscribe, type NewsletterSummary, type SubscribeResult } from './buttondown';

export interface NewsletterSettings {
	apiKey?: string;
	path: string;
	returnPath: string;
	clientIpHeader?: string;
}

const PRIVATE = { 'cache-control': 'no-store' };
const PATH = /^\/[A-Za-z0-9/_-]*$/;
const STATUS: Record<string, number> = { invalid: 400, unavailable: 503, failed: 502 };

export const buttondownNewsletter = definePlugin<NewsletterSettings>({
	manifest: {
		id: 'newsletter-buttondown', kind: 'endpoint', version: '0.1.0', name: 'Buttondown newsletter',
		description: 'Signs readers up for your Buttondown newsletter from a form on your own site, with a confirmation email.',
		capabilities: ['net:api.buttondown.com', 'secrets:read'],
		settings: {
			apiKey: { type: 'secret', title: 'Buttondown API key', optional: true, description: 'From Buttondown, Settings, API. Without it the form answers that signup is not set up.' },
			path: { type: 'string', title: 'Signup path', default: '/api/subscribe', description: 'Where your form posts to.' },
			returnPath: { type: 'string', title: 'Page to return to', default: '/', description: 'Where a form posted without JavaScript goes back to when it did not come from a page on your site.' },
			clientIpHeader: { type: 'string', title: 'Visitor address header', optional: true, description: 'The request header your host sets to the visitor\'s address, such as cf-connecting-ip on Cloudflare. Buttondown uses it to spot spam signups.' }
		},
		provides: { routes: ['/api/subscribe'] }
	},
	setup(kit) {
		const { apiKey, path, returnPath, clientIpHeader } = kit.settings;
		if (!PATH.test(path) || !PATH.test(returnPath)) throw new Error('newsletter-buttondown path and returnPath must be paths on your site, such as /api/subscribe');
		const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => kit.fetch(String(input), init)) as typeof fetch;
		/**
		 * `{ "email": "..." }` as JSON answers with JSON. A plain form post goes back to the page
		 * it came from with `?subscribe=<status>`, so the form works without JavaScript.
		 */
		kit.route('POST', path, async (request, { url }) => {
			if (Number(request.headers.get('content-length')) > 4096) return Response.json({ ok: false, status: 'invalid', message: 'That doesn’t look like an email address.' }, { status: 400, headers: PRIVATE });
			const json = request.headers.get('content-type')?.includes('application/json') ?? false;
			const parsed: unknown = json ? await request.json().catch(() => null) : Object.fromEntries(await request.formData().catch(() => new FormData()));
			// JSON can be `null`, a list or a number: only an object has fields.
			const fields = (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}) as Record<string, unknown>;
			// A field people never see; bots that fill it are told they succeeded.
			const trap = typeof fields.website === 'string' && fields.website !== '';
			const email = typeof fields.email === 'string' ? fields.email.trim() : '';
			const result: SubscribeResult = trap
				? { ok: true, status: 'subscribed' }
				: await subscribe(apiKey, email, { ip: clientIpHeader ? request.headers.get(clientIpHeader) : null }, fetcher);
			if (json) return Response.json(result, { status: result.ok ? 200 : STATUS[result.status], headers: PRIVATE });
			let back = new URL(returnPath, kit.origin);
			try {
				const referrer = new URL(request.headers.get('referer') ?? '');
				// A path that starts with two slashes would be read as another site's address.
				if (referrer.origin === url.origin && !referrer.pathname.startsWith('//')) back = referrer;
			} catch { /* no usable referrer */ }
			back.searchParams.set('subscribe', result.status);
			return new Response(null, { status: 303, headers: { location: `${back.pathname}${back.search}`, ...PRIVATE } });
		});
	}
});
export default buttondownNewsletter;
