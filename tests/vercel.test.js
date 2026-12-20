import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// Each Vercel function is called with req.url set to its own path.
for (const name of ['meta', 'usage', 'summary', 'quality']) {
  test(`api/${name}.js answers as a Vercel function`, async () => {
    const { default: fn } = await import(`../api/${name}.js`);
    const server = createServer(fn);
    await new Promise((r) => server.listen(0, r));
    try {
      const res = await fetch(`http://localhost:${server.address().port}/api/${name}?service=search`);
      assert.equal(res.status, 200);
      assert.ok(await res.json());
    } finally {
      server.close();
    }
  });
}
