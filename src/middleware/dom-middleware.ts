import type { APIContext, MiddlewareHandler } from 'astro'
import { HTMLTitleElement, NodeFilter, parseHTML } from 'linkedom'

/**
 * Handler that runs against the parsed DOM. Handlers may mutate the input
 * `document` directly and return it — the document is shared across the whole
 * sequence so that no extra parse/serialize round-trip is needed per handler.
 */
export type DomMiddlewareHandler = (
	context: APIContext,
	document: Document,
) => Document | Promise<Document>

export type StringMiddlewareHandler = (
	context: APIContext,
	html: string,
) => Promise<string> | string

/**
 * Define a DOM middleware handler that can be used in `domSequence()`.
 *
 * This is a convenience function that allows you to define a middleware handler
 * that operates on the DOM.
 */
export function defineDomMiddleware(fn: DomMiddlewareHandler): DomMiddlewareHandler {
	return fn
}

/**
 * Define a string middleware handler that can be used in `domSequence()`.
 *
 * String handlers run after DOM serialization, operating on the raw HTML
 * string.
 */
export function defineStringMiddleware(fn: StringMiddlewareHandler): StringMiddlewareHandler {
	return fn
}

/**
 * Define a DOM middleware handler in the form of Astro's MiddlewareHandler.
 */
export function defineDomMiddlewareAsMiddleware(fn: DomMiddlewareHandler): MiddlewareHandler {
	return domSequence({ domHandlers: [fn] })
}

export type DomSequenceOptions = {
	domHandlers?: DomMiddlewareHandler[] | undefined
	stringHandlers?: StringMiddlewareHandler[] | undefined
}

/**
 * Escape `&` and `<` the way Astro does when it renders dynamic values.
 */
function escapeHtml(value: string): string {
	return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
}

/**
 * Escape an element's attribute values, and its text if it is the page title.
 */
function escapeElement(element: Element): void {
	for (const attribute of element.attributes) {
		attribute.value = escapeHtml(attribute.value)
	}

	// SVG titles are a different class, which linkedom already escapes.
	if (element instanceof HTMLTitleElement) {
		element.textContent = escapeHtml(element.textContent)
	}
}

/**
 * Restore the escaping that linkedom drops between parsing and serialization.
 *
 * Linkedom decodes character references while parsing, but `toString()` writes
 * attribute values with only `"` escaped and page titles with nothing escaped.
 * Untrusted values that Astro rendered safely could then inject HTML: by
 * closing a surrounding `<noscript>`, `<iframe>`, or `<title>` early, or by
 * turning escaped markup in `srcdoc` live.
 *
 * Mutates the document so that `toString()` emits the escaped values. Call it
 * once, immediately before serialization.
 */
function escapeForSerialization(document: Document): void {
	// A document parsed from an HTML fragment can have several root elements, and
	// a walker created on the document itself only visits the first.
	for (const root of document.children) {
		escapeElement(root)

		const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
		while (walker.nextNode()) {
			escapeElement(walker.currentNode as Element)
		}
	}
}

/**
 * Like Astro's `sequence()` middleware, but passes DOM objects through instead
 * of Response objects, followed by string-level transforms on the serialized
 * HTML.
 *
 * Running as a sequence allows you to run multiple DOM transforms via a single
 * parse and render of the DOM.
 */
export function domSequence(options: DomSequenceOptions): MiddlewareHandler {
	const { domHandlers = [], stringHandlers = [] } = options

	return async (context, next) => {
		const response = await next()
		// Only operate on HTML responses. Astro typically emits
		// `text/html; charset=utf-8`, so match by prefix.
		if (!response.headers.get('content-type')?.startsWith('text/html')) {
			return response
		}

		const html = await response.text()
		let { document } = parseHTML(html)

		// Handlers share one document and mutate it in place, so the whole
		// sequence costs a single parse and serialize.
		for (const domHandler of domHandlers) {
			document = await domHandler(context, document)
		}

		escapeForSerialization(document)

		// Linkedom's Document overrides toString() to serialize back to HTML.
		// eslint-disable-next-line ts/no-base-to-string
		let output = document.toString()

		for (const stringHandler of stringHandlers) {
			output = await stringHandler(context, output)
		}

		return new Response(output, {
			headers: response.headers,
			status: response.status,
			statusText: response.statusText,
		})
	}
}
