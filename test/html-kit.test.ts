import { describe, expect, it } from 'vitest'
import type { DomMiddlewareHandler } from '../src/middleware'
import { defineDomMiddleware, htmlKit } from '../src/middleware'
import { parseDocument } from './helpers'

const mockContext = {
	site: new URL('http://localhost:4321'),
	url: new URL('http://localhost:4321/'),
}

function htmlResponse(html: string, contentType = 'text/html') {
	return new Response(html, {
		headers: { 'content-type': contentType },
	})
}

function jsonResponse(json: string) {
	return new Response(json, {
		headers: { 'content-type': 'application/json' },
	})
}

const context = mockContext as unknown as Parameters<ReturnType<typeof htmlKit>>[0]

async function callMiddleware(
	middleware: ReturnType<typeof htmlKit>,
	html: string,
	contentType = 'text/html',
): Promise<Response> {
	// eslint-disable-next-line ts/promise-function-async
	return (await middleware(context, () =>
		Promise.resolve(htmlResponse(html, contentType)),
	)) as Response
}

const addCustomAttribute: DomMiddlewareHandler = (_context, document) => {
	document.body.dataset.custom = 'true'
	return document
}

const addFirstAttribute = defineDomMiddleware((_context, document) => {
	document.body.dataset.first = 'true'
	return document
})

const addSecondAttribute = defineDomMiddleware((_context, document) => {
	document.body.dataset.second = 'true'
	return document
})

describe('htmlKit', () => {
	it('passes HTML through linkedom even with no handlers enabled', async () => {
		const middleware = htmlKit()
		const response = await callMiddleware(middleware, '<html><body><p>Hello</p></body></html>')
		const result = await response.text()
		expect(result).toContain('<p>Hello</p>')
	})

	it('processes HTML responses with a charset parameter', async () => {
		const middleware = htmlKit({ annotateExternalLinks: true })
		const response = await callMiddleware(
			middleware,
			'<html><body><a href="https://example.com">Ext</a></body></html>',
			'text/html; charset=utf-8',
		)
		const result = await response.text()
		expect(result).toContain('data-external-link')
	})

	it('skips non-HTML responses', async () => {
		const middleware = htmlKit()
		const jsonBody = '{"key": "value"}'
		// eslint-disable-next-line ts/require-await
		const response = (await middleware(context, async () => jsonResponse(jsonBody))) as Response
		expect(await response.text()).toBe(jsonBody)
	})

	it('runs enabled built-in handlers', async () => {
		const middleware = htmlKit({ annotateExternalLinks: true })
		const response = await callMiddleware(
			middleware,
			'<html><body><a href="https://example.com">Ext</a></body></html>',
		)
		const result = await response.text()
		expect(result).toContain('data-external-link')
	})

	it('does not run disabled handlers', async () => {
		const middleware = htmlKit()
		const response = await callMiddleware(
			middleware,
			'<html><body><a href="https://example.com">Ext</a></body></html>',
		)
		const result = await response.text()
		expect(result).not.toContain('data-external-link')
	})

	it('runs string handlers on the serialized output', async () => {
		const middleware = htmlKit({ trimTrailingWhitespace: true })
		const response = await callMiddleware(
			middleware,
			'<html><body><p>Line one   \nLine two</p></body></html>',
		)
		const result = await response.text()
		expect(result).toContain('Line one\nLine two')
		expect(result).not.toContain('Line one   ')
	})

	it('runs a single custom handler', async () => {
		const middleware = htmlKit({ customDomHandler: addCustomAttribute })
		const response = await callMiddleware(middleware, '<html><body><p>Test</p></body></html>')
		const result = await response.text()
		expect(result).toContain('data-custom="true"')
	})

	it('runs multiple custom handlers in order', async () => {
		const middleware = htmlKit({ customDomHandler: [addFirstAttribute, addSecondAttribute] })
		const response = await callMiddleware(middleware, '<html><body><p>Test</p></body></html>')
		const result = await response.text()
		expect(result).toContain('data-first="true"')
		expect(result).toContain('data-second="true"')
	})
})

describe('escaping', () => {
	async function roundTrip(body: string, middleware = htmlKit()): Promise<string> {
		const response = await callMiddleware(middleware, `<html><body>${body}</body></html>`)
		return response.text()
	}

	// Payload from https://github.com/withastro/astro/security/advisories/GHSA-j5fq-ph8w-w355
	it.each(['noscript', 'iframe', 'noembed', 'noframes'])(
		'keeps a closing tag in an attribute value from ending a surrounding <%s>',
		async (tag) => {
			const html = `<${tag}><img src="/p.png" alt="Sunset&lt;/${tag}>&lt;script>alert(1)&lt;/script>"></${tag}>`
			expect(await roundTrip(html)).toBe(`<html><body>${html}</body></html>`)
		},
	)

	it('escapes attribute values inside <template>', async () => {
		const html =
			'<template><noscript><p title="&lt;/noscript>&lt;script>alert(1)&lt;/script>">x</p></noscript></template>'
		expect(await roundTrip(html)).toBe(`<html><body>${html}</body></html>`)
	})

	it('does not decode escaped markup in srcdoc into live markup', async () => {
		const html = '<iframe srcdoc="&lt;p>&amp;lt;script>alert(1)&amp;lt;/script>&lt;/p>"></iframe>'
		expect(await roundTrip(html)).toBe(`<html><body>${html}</body></html>`)
	})

	it('keeps element text in place when an attribute value contains "><"', async () => {
		const html = '<textarea title="a>&lt;b">body</textarea>'
		expect(await roundTrip(html)).toBe(`<html><body>${html}</body></html>`)
	})

	it('keeps escaped markup in the page title from becoming live markup', async () => {
		const html = '<title>Sunset&lt;/title>&lt;script>alert(1)&lt;/script> &amp;amp; more</title>'
		expect(await roundTrip(html)).toBe(`<html><body>${html}</body></html>`)
	})

	it('does not escape an SVG title twice', async () => {
		const output = await roundTrip('<svg><title>a &lt; b &amp; c</title></svg>')
		expect(output).toContain('<title>a &lt; b &amp; c</title>')
	})

	it('escapes a page title set by a custom DOM handler', async () => {
		const middleware = htmlKit({
			customDomHandler(_context, document) {
				document.title = 'a </title><script>alert(1)</script>'
				return document
			},
		})
		const response = await callMiddleware(
			middleware,
			'<html><head><title>x</title></head><body></body></html>',
		)
		expect(await response.text()).toContain(
			'<title>a &lt;/title>&lt;script>alert(1)&lt;/script></title>',
		)
	})

	it('leaves script and style content untouched', async () => {
		const html =
			'<script>if (a < b && c) d("&lt;")</script><style>a > b { content: "&lt;" }</style>'
		expect(await roundTrip(html)).toBe(`<html><body>${html}</body></html>`)
	})

	it('passes through text without elements', async () => {
		const response = await callMiddleware(htmlKit(), 'a &lt; b')
		expect(await response.text()).toBe('a &lt; b')
	})

	it('escapes values set by custom DOM handlers', async () => {
		const middleware = htmlKit({
			customDomHandler(_context, document) {
				document.querySelector('p')?.setAttribute('title', '</noscript> & "quoted"')
				return document
			},
		})
		expect(await roundTrip('<noscript><p>x</p></noscript>', middleware)).toContain(
			'<p title="&lt;/noscript> &amp; &quot;quoted&quot;">',
		)
	})

	it('escapes attribute values in HTML fragments', async () => {
		const html = '<p title="a &lt; b">one</p><p title="c &lt; d">two</p>'
		const response = await callMiddleware(htmlKit(), html)
		expect(await response.text()).toBe(html)
	})

	it.each([
		['bare ampersand', '?a=1&b=2', '?a=1&b=2'],
		['escaped ampersand', '?a=1&amp;b=2', '?a=1&b=2'],
		['doubly escaped reference', '&amp;lt;b&amp;gt;', '&lt;b&gt;'],
		['JSON', '{&quot;a&quot;:&quot;&lt;b>&quot;}', '{"a":"<b>"}'],
	])('preserves the parsed value of an attribute: %s', async (_name, source, value) => {
		const output = await roundTrip(`<p data-value="${source}">x</p>`)
		expect(parseDocument(output).querySelector('p')?.dataset.value).toBe(value)
	})
})
