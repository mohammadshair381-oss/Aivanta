// The local fixture website for browser automation tests (P9-12). No external site is ever used.
// Pages: login (cookie session), a form, a paginated table, slow and dynamic content, failure
// cases, a download (must be blocked) and redirects to private addresses (must be blocked).
//
// Start it with `startFixtureSite()` (import) or by running this file: it then listens on PORT (or
// a free port) and sends `{ type: 'ready', url }` over IPC when forked.
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const PRODUCTS = Array.from({ length: 25 }, (_, i) => ({
  sku: `SKU-${String(i + 1).padStart(3, '0')}`,
  name: ['Kettle', 'Toaster', 'Blender', 'Mixer', 'Grinder'][i % 5] + ` ${Math.floor(i / 5) + 1}`,
  price: (19.99 + i * 3.5).toFixed(2),
}));

const page = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui;margin:2rem;max-width:40rem} table{border-collapse:collapse} td,th{border:1px solid #ccc;padding:.25rem .5rem}</style>
</head><body>${body}</body></html>`;

const escape = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(new URLSearchParams(data)));
  });
}

async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://fixture.local');
  const send = (status, html, headers = {}) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
    res.end(html);
  };
  const loggedIn = /(?:^|;\s*)session=valid(?:;|$)/.test(req.headers.cookie ?? '');

  switch (url.pathname) {
    case '/':
      return send(
        200,
        page(
          'Fixture site',
          `<h1>Fixture site</h1><nav><ul>
          <li><a href="/login">Log in</a></li><li><a href="/form">Form</a></li>
          <li><a href="/products?page=1">Products</a></li><li><a href="/dynamic">Dynamic content</a></li>
          </ul></nav>`,
        ),
      );
    case '/login':
      if (req.method === 'POST') {
        const form = await readBody(req);
        if (form.get('username') === 'demo' && form.get('password') === 'correct-horse') {
          return send(303, '', { location: '/account', 'set-cookie': 'session=valid; Path=/; HttpOnly' });
        }
        return send(
          401,
          page('Log in', '<h1>Log in</h1><p role="alert" id="error">Wrong username or password</p>'),
        );
      }
      return send(
        200,
        page(
          'Log in',
          `<h1>Log in</h1><form method="post" action="/login">
          <label>Username <input name="username" id="username" autocomplete="username"></label>
          <label>Password <input name="password" id="password" type="password"></label>
          <button type="submit">Sign in</button></form>`,
        ),
      );
    case '/account':
      if (!loggedIn) return send(302, '', { location: '/login' });
      return send(
        200,
        page(
          'Account',
          '<h1>Account</h1><p id="welcome">Welcome back, demo</p><p data-testid="balance">Balance: 42.50 EUR</p>',
        ),
      );
    case '/form':
      return send(
        200,
        page(
          'Form',
          `<h1>Order form</h1><form method="get" action="/form/result">
          <label>Name <input name="name" id="name"></label>
          <label>Size <select name="size" id="size"><option value="s">Small</option><option value="m">Medium</option><option value="l">Large</option></select></label>
          <label><input type="checkbox" name="gift" id="gift" value="yes"> Gift wrap</label>
          <button type="submit">Place order</button></form>`,
        ),
      );
    case '/form/result':
      return send(
        200,
        page(
          'Order placed',
          `<h1>Order placed</h1><dl id="summary"><dt>Name</dt><dd id="r-name">${escape(url.searchParams.get('name') ?? '')}</dd>
          <dt>Size</dt><dd id="r-size">${escape(url.searchParams.get('size') ?? '')}</dd>
          <dt>Gift</dt><dd id="r-gift">${url.searchParams.get('gift') === 'yes' ? 'yes' : 'no'}</dd></dl>`,
        ),
      );
    case '/products': {
      const pageNo = Math.max(1, Math.min(3, Number(url.searchParams.get('page') ?? 1)));
      const rows = PRODUCTS.slice((pageNo - 1) * 10, pageNo * 10)
        .map(
          (p) =>
            `<tr class="product"><td class="sku">${p.sku}</td><td class="name">${p.name}</td><td class="price">${p.price}</td></tr>`,
        )
        .join('');
      const next = pageNo < 3 ? `<a id="next" href="/products?page=${pageNo + 1}">Next page</a>` : '';
      return send(
        200,
        page(
          `Products page ${pageNo}`,
          `<h1>Products</h1><table id="products"><thead><tr><th>SKU</th><th>Name</th><th>Price</th></tr></thead><tbody>${rows}</tbody></table>${next}`,
        ),
      );
    }
    case '/dynamic':
      return send(
        200,
        page(
          'Dynamic',
          `<h1>Dynamic content</h1><p id="status">Loading…</p>
          <script>setTimeout(() => { document.getElementById('status').textContent = 'Loaded: 3 new messages'; }, 1500);</script>`,
        ),
      );
    case '/slow': {
      const ms = Math.min(30_000, Number(url.searchParams.get('ms') ?? 3000));
      await new Promise((resolve) => setTimeout(resolve, ms));
      return send(200, page('Slow', `<h1 id="slow">Slow page (${ms} ms)</h1>`));
    }
    case '/broken':
      return send(200, page('Broken', '<h1>This page never shows the expected element</h1>'));
    case '/error':
      return send(500, page('Server error', '<h1>Internal error</h1>'));
    case '/download':
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="report.csv"',
      });
      return res.end('a,b\n1,2\n');
    case '/download-page':
      return send(200, page('Download', '<h1>Download</h1><a id="get" href="/download">Get report</a>'));
    case '/to-metadata':
      // Must be refused by the SSRF guard: cloud metadata address.
      return send(302, '', { location: 'http://169.254.169.254/latest/meta-data/' });
    case '/external-image':
      // A page that loads a resource from another domain (blocked by the task's allowlist).
      return send(
        200,
        page('Mixed', '<h1>Mixed</h1><img id="pixel" src="http://other.example/pixel.png" alt="">'),
      );
    default:
      return send(404, page('Not found', '<h1>Not found</h1>'));
  }
}

export function startFixtureSite(port = 0, host = '127.0.0.1') {
  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      res.writeHead(500);
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const address = server.address();
      resolve({
        url: `http://${host}:${address.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const site = await startFixtureSite(Number(process.env.PORT ?? 0));
  process.send?.({ type: 'ready', url: site.url });
  console.log(`Fixture site on ${site.url}`);
  process.on('message', (message) => {
    if (message?.type === 'shutdown') void site.close().then(() => process.exit(0));
  });
}
