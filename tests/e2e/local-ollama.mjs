import { once } from 'node:events';
import { createServer } from 'node:http';
import { URL } from 'node:url';
import { Readable } from 'node:stream';

export async function withLocalOllama(endpoint, run, observeChat) {
  const target = new URL(endpoint);
  if (target.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(target.hostname)) {
    throw new Error('Browser tests require a loopback Ollama endpoint.');
  }
  const relay = createServer(async (incoming, outgoing) => {
    outgoing.setHeader('Access-Control-Allow-Origin', incoming.headers.origin ?? '*');
    outgoing.setHeader('Access-Control-Allow-Headers', 'content-type');
    outgoing.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (incoming.method === 'OPTIONS') { outgoing.writeHead(204).end(); return; }
    if (!['/api/tags', '/api/show', '/api/chat'].includes(incoming.url)) { outgoing.writeHead(404).end(); return; }
    try {
      let body = '';
      for await (const chunk of incoming) body += chunk;
      const result = await globalThis.fetch(target.origin + incoming.url, { method: incoming.method,
        ...(body && { body, headers: { 'Content-Type': 'application/json' } }), signal: globalThis.AbortSignal.timeout(150_000) });
      const contentType = result.headers.get('content-type') ?? 'application/json';
      if (result.body && contentType.includes('ndjson') && !observeChat) {
        outgoing.writeHead(result.status, { 'Content-Type': contentType });
        outgoing.flushHeaders();
        Readable.fromWeb(result.body).pipe(outgoing);
        return;
      }
      const output = await result.text();
      if (incoming.url === '/api/chat' && result.ok && observeChat) {
        const request = JSON.parse(body);
        const events = contentType.includes('ndjson') ? output.trim().split('\n').map((line) => JSON.parse(line)) : null;
        observeChat({ request, input: JSON.parse(request.messages[1].content), options: request.options,
          output: events ? { ...events.at(-1), message: { content: events.map((event) => event.message?.content ?? '').join('') } } : JSON.parse(output) });
      }
      outgoing.writeHead(result.status, { 'Content-Type': contentType }).end(output);
    } catch (error) { outgoing.writeHead(502).end(JSON.stringify({ error: error.message })); }
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  try { return await run(`http://127.0.0.1:${relay.address().port}`); }
  finally {
    relay.closeAllConnections();
    await new Promise((resolve) => relay.close(resolve));
  }
}
