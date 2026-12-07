import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { repositoryDetails } from './repository-details.mjs';
import { createCodash } from './server.mjs';

async function listen(server, context) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('serves the dashboard install manifest and its declared PNG icons', async context => {
  const dataDir = await mkdtemp(join(tmpdir(), 'codash-manifest-test-'));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const dashboard = await listen(await createCodash(dataDir), context);
  const page = await (await fetch(dashboard)).text();
  const manifestPath = page.match(/rel="manifest" href="([^"]+)"/)?.[1];
  assert.ok(manifestPath);
  const response = await fetch(dashboard + manifestPath);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/manifest\+json/);
  const manifest = await response.json();
  assert.equal(manifest.display, 'standalone');
  assert.ok((await fetch(dashboard + manifest.start_url)).ok);
  for (const size of ['192x192', '512x512']) {
    assert.ok(manifest.icons.some(icon => icon.sizes === size && !icon.purpose), `Missing general-purpose ${size} icon`);
  }
  assert.ok(manifest.icons.some(icon => icon.purpose === 'maskable'));
  for (const { src, sizes } of manifest.icons) {
    const icon = await fetch(dashboard + src);
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get('content-type'), 'image/png');
    const png = Buffer.from(await icon.arrayBuffer());
    assert.equal(png.readUInt32BE(0), 0x89504e47);
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes);
  }
});

test('registers, checks, edits, and removes projects through the web API', async context => {
  const dataDir = await mkdtemp(join(tmpdir(), 'codash-test-'));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const fixture = await listen(createServer((req, res) => {
    res.writeHead(req.url === '/health' ? 200 : 503).end('fixture');
  }), context);
  const dashboard = await listen(await createCodash(dataDir), context);
  const projects = `${dashboard}/api/projects`;
  const send = (method, path, value, origin = dashboard) => fetch(path, {
    method,
    headers: { 'content-type': 'application/json', origin },
    body: value === undefined ? undefined : JSON.stringify(value),
  });

  const settings = { name: 'Example', tailnetUrl: 'https://example.test:8798/', localUrl: fixture, healthUrl: fixture + '/health' };
  assert.equal((await send('POST', projects, settings, 'http://example.test')).status, 403);
  assert.equal((await send('POST', projects, { ...settings, localUrl: 'file:///etc/hosts' })).status, 400);
  assert.equal((await send('POST', projects, { name: 'x'.repeat(25_000) })).status, 413);
  const created = await send('POST', projects, settings);
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const [first] = (await (await fetch(projects)).json()).projects;
  assert.equal(first.tailnetUrl, settings.tailnetUrl);
  assert.deepEqual(first.health, { state: 'healthy', httpStatus: 200 });

  const project = `${projects}/${id}`;
  assert.equal((await send('POST', project + '/start')).status, 409);
  assert.equal((await send('PUT', project, { ...settings, name: 'Renamed', healthUrl: '' })).status, 200);
  const reloaded = await listen(await createCodash(dataDir), context);
  const [saved] = (await (await fetch(`${reloaded}/api/projects`)).json()).projects;
  assert.equal(saved.name, 'Renamed');
  assert.deepEqual(saved.health, { state: 'unhealthy', httpStatus: 503 });
  assert.equal((await send('DELETE', project)).status, 200);
  assert.deepEqual((await (await fetch(projects)).json()).projects, []);
});

test('the Tailnet route requires the matching identity and write origin', async context => {
  const dataDir = await mkdtemp(join(tmpdir(), 'codash-test-'));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const origin = 'https://codash.example.ts.net:8860';
  await writeFile(join(dataDir, 'tailnet.json'), JSON.stringify({ origin, login: 'owner@example.test' }));
  const target = (await listen(await createCodash(dataDir), context)) + '/api/projects';
  // The fetch target supplies a loopback Host even for the proxy requests.
  const forwarded = { 'x-forwarded-host': new URL(origin).host, 'x-forwarded-proto': 'https' };
  assert.equal((await fetch(target)).status, 200);
  assert.equal((await fetch(target, { headers: forwarded })).status, 403);
  assert.equal((await fetch(target, { headers: { ...forwarded, 'tailscale-user-login': 'guest@example.test' } })).status, 403);
  const headers = { ...forwarded, 'tailscale-user-login': 'owner@example.test', 'content-type': 'application/json' };
  assert.equal((await fetch(target, { headers: { ...headers, 'tailscale-funnel-request': '?1' } })).status, 403);
  assert.equal((await fetch(target, { headers })).status, 200);
  const write = (sender) => fetch(target, {
    method: 'POST',
    headers: { ...headers, origin: sender },
    body: JSON.stringify({ name: 'Example', localUrl: 'http://127.0.0.1:1/' }),
  });
  assert.equal((await write(new URL(target).origin)).status, 403);
  assert.equal((await write(origin)).status, 201);
});

test('uses Projects Hub state and forwards only the current action for a mapped project', async context => {
  const dataDir = await mkdtemp(join(tmpdir(), 'codash-projects-hub-test-'));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const id = 'a98950f8-3c84-4080-8f36-21767484c7eb';
  const unmapped = 'a98950f8-3c84-4080-8f36-21767484c7ec';
  let state = 'stopped';
  let hubAvailable = true;
  let startAllowed = true;
  let sawStatus = 0;
  const forwarded = [];
  const manager = await listen(createServer((req, res) => {
    if (req.url === '/health') return res.writeHead(503).end('Unhealthy service');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/status/local') {
      sawStatus++;
      if (!hubAvailable) return res.writeHead(503).end('{}');
      return res.end(JSON.stringify({ projects: [{
        id: 'example-service', state,
        controls: { start: startAllowed, stop: state === 'running' },
        services: [{ managed: state === 'running' }],
      }] }));
    }
    const action = /^\/api\/projects\/example-service\/(start|stop)$/.exec(req.url)?.[1];
    if (req.method !== 'POST' || !action) return res.writeHead(404).end('{}');
    forwarded.push(action);
    state = action === 'start' ? 'running' : 'stopped';
    return res.end('{"ok":true}');
  }), context);
  const localUrl = manager + '/health';
  await writeFile(join(dataDir, 'projects.json'), JSON.stringify([
    { id, name: 'Mapped project', localUrl },
    { id: unmapped, name: 'Unmapped project', localUrl },
  ]));
  await writeFile(join(dataDir, 'projects-hub.json'), JSON.stringify({
    port: Number(new URL(manager).port), projects: { [id]: 'example-service' },
  }));
  const dashboard = await listen(await createCodash(dataDir), context);
  const endpoint = dashboard + '/api/projects';
  const post = (project, action, origin = dashboard) => fetch(`${endpoint}/${project}/${action}`, {
    method: 'POST', headers: { origin },
  });
  const projects = async () => (await (await fetch(endpoint)).json()).projects;

  assert.deepEqual((await projects()).map(project => project.control), ['start', null]);
  assert.equal(sawStatus, 1);
  assert.equal((await post(id, 'start', manager)).status, 403);
  assert.equal((await post(unmapped, 'start')).status, 409);
  assert.equal((await post(id, 'stop')).status, 409);
  assert.deepEqual(forwarded, []);

  assert.equal((await post(id, 'start')).status, 200);
  assert.equal((await projects())[0].control, 'stop');
  startAllowed = false;
  assert.equal((await projects())[0].control, null);
  assert.equal((await post(id, 'stop')).status, 409);
  startAllowed = true;
  assert.equal((await post(id, 'stop')).status, 200);
  assert.equal((await projects())[0].control, 'start');
  assert.deepEqual(forwarded, ['start', 'stop']);

  hubAvailable = false;
  assert.equal((await projects())[0].controlNote, 'Projects Hub is currently unavailable.');
  assert.equal((await post(id, 'start')).status, 503);
  hubAvailable = true;
  assert.equal((await post(id, 'archive')).status, 200);
  assert.equal((await post(id, 'start')).status, 409);
  assert.deepEqual(forwarded, ['start', 'stop']);
});

test('uses declared favicons and persists a validated project order', async context => {
  const dataDir = await mkdtemp(join(tmpdir(), 'codash-test-'));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  let iconRequests = 0;
  const fixture = await listen(createServer((req, res) => {
    if (req.url === '/app/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<link HREF="../assets/mark.svg" rel="shortcut icon"><title>Test project</title>');
    }
    if (req.url === '/assets/mark.svg') {
      iconRequests++;
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>');
    }
    if (req.url === '/favicon.ico') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(Buffer.from([0, 0, 1, 0]));
    }
    res.writeHead(404).end();
  }), context);
  const dashboard = await listen(await createCodash(dataDir), context);
  const directory = dashboard + '/api/projects';
  const send = (url, method, value) => fetch(url, {
    method,
    headers: { 'content-type': 'application/json', origin: dashboard },
    body: JSON.stringify(value),
  });
  for (const [name, localUrl] of [['Declared icon', fixture + '/app/'], ['Fallback icon', fixture], ['No icon', 'http://127.0.0.1:1/']]) {
    assert.equal((await send(directory, 'POST', { name, localUrl })).status, 201);
  }
  const { projects } = await (await fetch(directory)).json();
  const addresses = projects.map(project => dashboard + project.faviconPath);
  const declared = await fetch(addresses[0]);
  assert.equal(declared.headers.get('content-type'), 'image/svg+xml');
  assert.match(declared.headers.get('content-security-policy'), /^sandbox; default-src 'none'/);
  assert.match(await declared.text(), /<svg/);
  const cached = await fetch(addresses[0]);
  await cached.arrayBuffer();
  assert.equal(iconRequests, 1);
  assert.equal((await fetch(addresses[1])).headers.get('content-type'), 'image/x-icon');
  assert.equal((await fetch(addresses[2])).status, 204);

  const ids = projects.map(project => project.id);
  assert.equal((await send(directory + '/order', 'PUT', { id: ids[0], targetId: ids[0], after: true })).status, 400);
  assert.equal((await send(directory + '/order', 'PUT', { id: ids[0], targetId: 'missing', after: true })).status, 409);
  assert.equal((await send(directory + '/order', 'PUT', { id: ids[0], targetId: ids[2], after: true })).status, 200);
  const reloaded = await listen(await createCodash(dataDir), context);
  const persisted = await (await fetch(reloaded + '/api/projects')).json();
  assert.deepEqual(persisted.projects.map(project => project.id), [ids[1], ids[2], ids[0]]);
});

test('discovers projects inside configured roots and remembers a default folder', async context => {
  const dataDir = await mkdtemp(join(tmpdir(), 'codash-repository-test-'));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const root = join(dataDir, 'Repositories');
  const folder = join(root, 'Team', 'Sample');
  const outside = join(dataDir, 'outside');
  await mkdir(join(folder, 'public'), { recursive: true });
  await mkdir(outside);
  await symlink(outside, join(root, 'external'));
  await writeFile(join(folder, 'package.json'), JSON.stringify({ name: 'sample', scripts: { dev: 'vite --port 4450' } }));
  await writeFile(join(folder, 'public', 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(join(dataDir, 'repositories.json'), JSON.stringify({ roots: [root] }));
  const url = await listen(await createCodash(dataDir), context);
  const browse = url + '/api/repositories';
  const initial = await (await fetch(browse)).json();
  assert.deepEqual(initial.folders, [{ name: 'Team', project: false }]);
  const rootId = initial.directory.root;
  assert.equal((await fetch(browse + '?' + new URLSearchParams({ root: rootId, path: '../outside' }))).status, 400);
  assert.equal((await fetch(browse + '?' + new URLSearchParams({ root: rootId, path: 'external' }))).status, 404);
  const team = { root: rootId, path: 'Team' };
  const listing = await (await fetch(browse + '?' + new URLSearchParams(team))).json();
  assert.deepEqual(listing.folders, [{ name: 'Sample', project: true }]);
  const headers = { 'content-type': 'application/json', origin: url };
  assert.equal((await fetch(browse + '/default', { method: 'PUT', headers, body: JSON.stringify(team) })).status, 200);
  const restart = await listen(await createCodash(dataDir), context);
  assert.deepEqual((await (await fetch(restart + '/api/repositories')).json()).directory, team);
  const repository = { root: rootId, path: 'Team/Sample', script: 'dev' };
  const project = await (await fetch(browse + '?' + new URLSearchParams({ root: repository.root, path: repository.path }))).json();
  assert.deepEqual(project.details.scripts, [{ name: 'dev', localUrl: 'http://127.0.0.1:4450' }]);
  const create = (script) => fetch(url + '/api/projects', {
    method: 'POST', headers,
    body: JSON.stringify({
      name: 'Sample', localUrl: 'http://127.0.0.1:1',
      repository: { ...repository, script },
    }),
  });
  assert.equal((await create('unlisted')).status, 400);
  assert.equal((await create('dev')).status, 201);
  const [saved] = (await (await fetch(url + '/api/projects')).json()).projects;
  assert.deepEqual(saved.repository, repository);
  const favicon = await fetch(url + saved.faviconPath);
  assert.equal(favicon.headers.get('content-type'), 'image/svg+xml');
  assert.match(await favicon.text(), /<svg/);
});

test('archives, restores, and deletes a project without probing it while archived', async context => {
  const dataDir = await mkdtemp(join(tmpdir(), 'codash-archive-test-'));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  let checks = 0;
  const fixture = await listen(createServer((req, res) => { checks++; res.end('ready'); }), context);
  const url = await listen(await createCodash(dataDir), context);
  const directory = url + '/api/projects';
  const headers = { 'content-type': 'application/json', origin: url };
  const created = await fetch(directory, {
    method: 'POST', headers, body: JSON.stringify({ name: 'Sample', localUrl: fixture }),
  });
  const { id } = await created.json();
  const endpoint = directory + '/' + id;
  const action = name => fetch(endpoint + '/' + name, { method: 'POST', headers });
  assert.equal((await action('archive')).status, 200);
  const reloaded = await listen(await createCodash(dataDir), context);
  const archived = await (await fetch(reloaded + '/api/projects')).json();
  assert.deepEqual(archived.projects, []);
  assert.equal(archived.archivedProjects[0].id, id);
  assert.equal(checks, 0);
  assert.equal((await action('stop')).status, 409);
  assert.equal((await action('restore')).status, 200);
  const restored = await (await fetch(directory)).json();
  assert.equal(restored.projects[0].id, id);
  assert.deepEqual(restored.archivedProjects, []);
  assert.equal(checks, 1);
  assert.equal((await action('archive')).status, 200);
  assert.equal((await fetch(endpoint, { method: 'DELETE', headers })).status, 200);
  assert.deepEqual((await (await fetch(directory)).json()).archivedProjects, []);
});

test('saves named links and checks the first link for a project with only named links', async context => {
  const dataDir = await mkdtemp(join(tmpdir(), 'codash-named-link-test-'));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const fixture = await listen(createServer((req, res) => {
    res.writeHead(req.url === '/admin' ? 200 : 503).end();
  }), context);
  const url = await listen(await createCodash(dataDir), context);
  const directory = url + '/api/projects';
  const headers = { 'content-type': 'application/json', origin: url };
  const create = extraUrls => fetch(directory, {
    method: 'POST', headers, body: JSON.stringify({ name: 'Named links', extraUrls }),
  });
  assert.equal((await create([{ name: ' ', url: fixture }])).status, 400);
  const links = [{ name: 'Admin', url: fixture + '/admin' }, { name: 'Docs', url: fixture + '/docs' }];
  assert.equal((await create(links)).status, 201);
  const project = (await (await fetch(directory)).json()).projects[0];
  assert.deepEqual(project.extraUrls, links);
  assert.deepEqual(project.health, { state: 'healthy', httpStatus: 200 });
});

test('reads display names and ports from entrypoint defaults, script flags, and Vite config', async () => {
  const files = new Map(Object.entries({
    'index.html': '<title>Field Notes &amp; Maps</title>',
    'server/index.js': [
      'throw new Error("The detector must only read this source")',
      'const args = new Set(process.argv.slice(2))',
      'const demo = args.has("--demo")',
      'const port = Number(process.env.APP_PORT || (demo ? 4358 : 4357))',
      'server.listen(port, "127.0.0.1")',
    ].join('\n'),
    'vite.config.ts': 'export default defineConfig({ server: { host: "127.0.0.1", port: 5100 }, preview: { port: 4201 } })',
  }));
  const result = await repositoryDetails({
    name: '@example/field-notes',
    scripts: {
      dev: 'npm run backend',
      backend: 'node server/index.js --dev',
      demo: 'node server/index.js --demo',
      alternate: 'APP_PORT=4380 node server/index.js',
      explicit: 'node server/index.js --port 4414',
      ui: 'vite',
      preview: 'vite preview',
      build: 'vite build',
      cycle: 'npm run cycle',
    },
  }, 'field-notes', async path => files.get(path));
  assert.equal(result.name, 'Field Notes & Maps');
  assert.equal(result.localUrl, 'http://127.0.0.1:4357');
  assert.equal(result.suggestedScript, 'dev');
  const ports = Object.fromEntries(result.scripts.map(script => [script.name, script.localUrl && Number(new URL(script.localUrl).port)]));
  assert.deepEqual(ports, { dev: 4357, preview: 4201, alternate: 4380, backend: 4357, build: undefined, cycle: undefined, demo: 4358, explicit: 4414, ui: 5100 });
  const named = await repositoryDetails({ name: 'another-name', productName: 'Another App' }, 'folder', async () => '');
  assert.equal(named.name, 'Another App');
});

test('adds repository batches atomically and rejects a duplicate retry', async context => {
  const dataDir = await mkdtemp(join(tmpdir(), 'codash-batch-test-'));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const root = join(dataDir, 'Repositories');
  const folders = ['First', 'Second', 'Third', 'Fourth'];
  for (const folder of folders) {
    await mkdir(join(root, folder), { recursive: true });
    await writeFile(join(root, folder, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.js' } }));
  }
  await writeFile(join(dataDir, 'repositories.json'), JSON.stringify({ roots: [root] }));
  const url = await listen(await createCodash(dataDir), context);
  const { directory } = await (await fetch(url + '/api/repositories')).json();
  const registry = url + '/api/projects';
  const created = await fetch(url + '/api/sections', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: url },
    body: JSON.stringify({ name: 'Repository batch' }),
  });
  const { section } = await created.json();
  const send = projects => fetch(registry + '/batch', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: url },
    body: JSON.stringify({ projects }),
  });
  const projects = folders.map(name => ({
    name,
    localUrl: 'http://127.0.0.1:1',
    sectionId: section.id,
    repository: { root: directory.root, path: name, script: 'dev' },
  }));
  const invalid = { ...projects[1], localUrl: '' };
  assert.equal((await send([projects[0], invalid])).status, 400);
  assert.deepEqual((await (await fetch(registry)).json()).projects, []);
  const saved = await send(projects);
  assert.equal(saved.status, 201);
  assert.deepEqual((await saved.json()).projects.map(project => project.name), folders);
  assert.equal((await send(projects)).status, 409);
  const active = (await (await fetch(registry)).json()).projects;
  assert.deepEqual(active.map(project => project.name), folders);
  assert.ok(active.every(project => project.sectionId === section.id));
});

test('sections persist in order, group projects, and release their projects when deleted', async context => {
  const dataDir = await mkdtemp(join(tmpdir(), 'codash-sections-test-'));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const url = await listen(await createCodash(dataDir), context);
  const send = (method, path, value) => fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json', origin: url },
    body: value === undefined ? undefined : JSON.stringify(value),
  });
  const original = { name: 'Existing project', localUrl: 'http://127.0.0.1:1/' };
  const existing = await (await send('POST', '/api/projects', original)).json();
  const { section: cosuite } = await (await send('POST', '/api/sections', { name: 'Cosuite' })).json();
  const { section: work } = await (await send('POST', '/api/sections', { name: 'Work' })).json();
  const second = await (await send('POST', '/api/projects', { ...original, name: 'Work project', sectionId: work.id })).json();
  assert.equal((await send('PUT', `/api/projects/${existing.id}`, { ...original, sectionId: cosuite.id })).status, 200);
  const edited = await send('PUT', `/api/projects/${existing.id}`, { ...original, name: 'Renamed project' });
  assert.equal((await edited.json()).sectionId, cosuite.id);
  assert.equal((await send('PUT', '/api/sections/order', { ids: [cosuite.id, cosuite.id] })).status, 409);
  assert.equal((await send('PUT', '/api/sections/order', { ids: [work.id, cosuite.id] })).status, 200);
  assert.equal((await send('PUT', `/api/sections/${work.id}`, { name: 'Other work' })).status, 200);

  const restarted = await listen(await createCodash(dataDir), context);
  const saved = await (await fetch(restarted + '/api/projects')).json();
  assert.deepEqual(saved.sections.map(section => section.name), ['Other work', 'Cosuite']);
  assert.deepEqual(saved.projects.map(project => project.id), [second.id, existing.id]);
  assert.equal((await send('PUT', '/api/projects/order', { id: second.id, targetId: existing.id, after: true })).status, 200);
  let live = await (await fetch(url + '/api/projects')).json();
  assert.deepEqual(live.projects.map(project => project.sectionId), [cosuite.id, cosuite.id]);
  assert.equal((await send('PUT', '/api/projects/order', { id: second.id, sectionId: work.id })).status, 200);
  assert.equal((await send('POST', `/api/projects/${existing.id}/archive`)).status, 200);
  assert.equal((await send('DELETE', `/api/sections/${cosuite.id}`)).status, 200);
  assert.equal((await send('DELETE', `/api/sections/${work.id}`)).status, 200);
  live = await (await fetch(url + '/api/projects')).json();
  assert.deepEqual(live.sections, []);
  assert.equal(live.projects[0].id, second.id);
  assert.equal(live.projects[0].sectionId, undefined);
  assert.equal(live.archivedProjects[0].id, existing.id);
  assert.equal(live.archivedProjects[0].sectionId, undefined);
  assert.equal((await send('POST', '/api/projects', { ...original, sectionId: work.id })).status, 409);
});
