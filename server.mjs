import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { faviconPath, loadFavicon } from './favicons.mjs';
import { hubAction, openProjectsHub } from './projects-hub.mjs';
import { openRepositories } from './repositories.mjs';

const exec = promisify(execFile);
const probeTimeout = 1800;
const urlFields = ['localUrl', 'tailnetUrl', 'otherUrl', 'healthUrl'];
const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/appearance.js': ['appearance.js', 'text/javascript; charset=utf-8'],
  '/repository-picker.js': ['repository-picker.js', 'text/javascript; charset=utf-8'],
  '/repository-batch.js': ['repository-batch.js', 'text/javascript; charset=utf-8'],
  '/sections.js': ['sections.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/mark.svg': ['mark.svg', 'image/svg+xml'],
  '/cosuite.svg': ['cosuite.svg', 'image/svg+xml'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  '/icons/codash-192.png': ['icons/codash-192.png', 'image/png'],
  '/icons/codash-512.png': ['icons/codash-512.png', 'image/png'],
  '/icons/codash-maskable-512.png': ['icons/codash-maskable-512.png', 'image/png'],
};

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readJSON(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

function validateUrl(input) {
  if (typeof input !== 'string' || input.length > 2048) {
    throw new RequestError(400, 'Enter an HTTP or HTTPS address of up to 2048 characters.');
  }
  if (!input.trim()) return undefined;
  const url = URL.parse(input);
  if (!url) throw new RequestError(400, 'Start each address with http:// or https://.');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new RequestError(400, 'Use HTTP or HTTPS addresses without embedded credentials.');
  }
  return url.href;
}

function validateProject(value, agents) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RequestError(400, 'Enter a project name and at least one link.');
  }
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!name || name.length > 80) throw new RequestError(400, 'Enter a name of up to 80 characters.');
  const project = { name };
  for (const field of urlFields) {
    const url = validateUrl(value[field] ?? '');
    if (url) project[field] = url;
  }
  if (value.extraUrls !== undefined) {
    if (!Array.isArray(value.extraUrls)) throw new RequestError(400, 'Provide a list of named links.');
    const links = value.extraUrls.map(link => {
      const name = typeof link?.name === 'string' ? link.name.trim() : '';
      const url = validateUrl(link?.url ?? '');
      if (!name || name.length > 80 || !url) {
        throw new RequestError(400, 'Enter a name of up to 80 characters and an address for each added link.');
      }
      return { name, url };
    });
    if (links.length) project.extraUrls = links;
  }
  if (!project.localUrl && !project.tailnetUrl && !project.otherUrl && !project.extraUrls?.length) {
    throw new RequestError(400, 'Add at least one link to open this project.');
  }
  if (value.launchAgent) {
    if (typeof value.launchAgent !== 'string' || !agents.has(value.launchAgent)) {
      throw new RequestError(400, 'Select an available LaunchAgent.');
    }
    project.launchAgent = value.launchAgent;
  }
  return project;
}

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError(415, 'Send JSON data.');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 24_000) {
      // Finish reading in the background so the client can receive the error.
      req.resume();
      throw new RequestError(413, 'The project details are too large.');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'The project details could not be read.');
  }
}

async function checkHealth(project) {
  const url = project.healthUrl || project.localUrl || project.tailnetUrl || project.otherUrl || project.extraUrls?.[0]?.url;
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(probeTimeout),
      redirect: 'manual',
      headers: { 'user-agent': 'Codash' },
    });
    await response.body?.cancel();
    const healthy = project.healthUrl ? response.ok : response.status < 400;
    return { state: healthy ? 'healthy' : 'unhealthy', httpStatus: response.status };
  } catch {
    return { state: 'offline' };
  }
}

async function readAgents(path) {
  const agents = new Map();
  const config = await readJSON(path, {});
  if (process.platform !== 'darwin') return agents;
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('launch-agents.json must map names to absolute plist paths.');
  }
  for (const [name, plist] of Object.entries(config)) {
    if (!name.trim() || typeof plist !== 'string' || !isAbsolute(plist)) {
      throw new Error('Each LaunchAgent needs a name and an absolute plist path.');
    }
    const { stdout } = await exec('/usr/bin/plutil', ['-extract', 'Label', 'raw', '-o', '-', plist]);
    const label = stdout.trim();
    if (!/^[A-Za-z0-9._-]+$/.test(label) || [...agents.values()].some(agent => agent.label === label)) {
      throw new Error(`Invalid or duplicate LaunchAgent label for ${name}.`);
    }
    agents.set(name, { label, plist });
  }
  return agents;
}

async function agentLoaded(domain, agent) {
  if (!agent) return null;
  try {
    await exec('/bin/launchctl', ['print', `${domain}/${agent.label}`], { timeout: 1400 });
    return true;
  } catch (error) {
    if (error.stderr?.includes('Could not find service')) return false;
    return null;
  }
}

export async function createCodash(dataDir) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const registryPath = join(dataDir, 'projects.json');
  const sectionsPath = join(dataDir, 'sections.json');
  const agents = await readAgents(join(dataDir, 'launch-agents.json'));
  const projectsHub = openProjectsHub(await readJSON(join(dataDir, 'projects-hub.json'), null));
  const repositories = await openRepositories(dataDir);
  const tailnet = await readJSON(join(dataDir, 'tailnet.json'), null);
  let tailnetHost;
  if (tailnet) {
    const origin = URL.parse(tailnet.origin);
    if (origin?.protocol !== 'https:' || origin.origin !== tailnet.origin
      || typeof tailnet.login !== 'string' || !tailnet.login.trim()) {
      throw new Error('Set tailnet.json to an HTTPS origin and a Tailscale login.');
    }
    tailnetHost = origin.host;
  }
  let projects = await readJSON(registryPath, []);
  if (!Array.isArray(projects)) throw new Error('projects.json must contain a list of projects.');
  let sections = await readJSON(sectionsPath, []);
  if (!Array.isArray(sections)) throw new Error('sections.json must contain a list of sections.');
  const domain = `gui/${process.getuid?.()}`;
  let writes = Promise.resolve();
  const favicons = new Map();
  let pendingStatus;

  async function writeList(path, next) {
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      await rename(temp, path);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }

  async function save(next) {
    await writeList(registryPath, next);
    projects = next;
  }

  async function saveSections(next) {
    await writeList(sectionsPath, next);
    sections = next;
    return { sections };
  }

  function sectionName(value) {
    const name = typeof value?.name === 'string' ? value.name.trim() : '';
    if (!name || name.length > 80) throw new RequestError(400, 'Enter a section name of up to 80 characters.');
    return name;
  }

  function checkSection(id) {
    if (id && !sections.some(section => section.id === id)) {
      throw new RequestError(409, 'That section has been deleted. Choose another section.');
    }
  }

  function updateRegistry(change) {
    const result = writes.then(change);
    writes = result.catch(() => {});
    return result;
  }

  async function projectFields(value) {
    const fields = validateProject(value, agents);
    if (value.sectionId != null && typeof value.sectionId !== 'string') throw new RequestError(400, 'Choose a section.');
    if (value.sectionId) fields.sectionId = value.sectionId;
    if (value.repository) {
      fields.repository = await repositories.validate(value.repository);
      if (fields.launchAgent && fields.repository.script) {
        throw new RequestError(400, 'Choose a repository script or a LaunchAgent for service control.');
      }
    }
    return fields;
  }

  function serviceAgent(project) {
    return agents.get(project.launchAgent) || repositories.agent(project);
  }

  function hubProjectId(project) {
    if (project.launchAgent || project.repository?.script) return;
    return projectsHub?.ids.get(project.id);
  }

  async function describe(project, hubStatus) {
    const hubId = hubProjectId(project);
    if (hubId) {
      const [health, status] = await Promise.all([checkHealth(project), hubStatus]);
      const control = hubAction(status?.get(hubId));
      const controlNote = control ? undefined : status
        ? 'Projects Hub has no action available for this project.'
        : 'Projects Hub is currently unavailable.';
      return { ...project, faviconPath: faviconPath(project), health, control, controlNote };
    }
    const agent = serviceAgent(project);
    const [health, loaded] = await Promise.all([checkHealth(project), agentLoaded(domain, agent)]);
    const control = loaded === null ? null : loaded ? 'stop' : health.state === 'offline' ? 'start' : null;
    return { ...project, faviconPath: faviconPath(project), health, control };
  }

  async function list() {
    if (pendingStatus?.projects === projects && pendingStatus.sections === sections) return pendingStatus.result;
    const snapshot = projects;
    const sectionSnapshot = sections;
    const result = (async () => {
      const order = new Map(sectionSnapshot.map((section, index) => [section.id, index]));
      const rank = project => order.get(project.sectionId) ?? order.size;
      const grouped = snapshot.map(project => {
        if (!project.sectionId || order.has(project.sectionId)) return project;
        const { sectionId, ...unsectioned } = project;
        return unsectioned;
      }).sort((a, b) => rank(a) - rank(b));
      const active = grouped.filter(project => !project.archived);
      const hubStatus = active.some(hubProjectId) ? projectsHub.status() : null;
      const checked = [];
      for (let index = 0; index < active.length; index += 16) {
        checked.push(...await Promise.all(active.slice(index, index + 16).map(project => describe(project, hubStatus))));
      }
      const archivedProjects = grouped.filter(project => project.archived)
        .map(project => ({ ...project, faviconPath: faviconPath(project) }));
      return { projects: checked, archivedProjects, sections: sectionSnapshot, launchAgents: [...agents.keys()], checkedAt: Date.now() };
    })();
    pendingStatus = { projects: snapshot, sections: sectionSnapshot, result };
    try {
      return await result;
    } finally {
      if (pendingStatus?.result === result) pendingStatus = undefined;
    }
  }

  function find(id) {
    const project = projects.find(item => item.id === id);
    if (!project) throw new RequestError(404, 'Project not found.');
    return project;
  }

  async function serveFavicon(res, project) {
    const path = faviconPath(project);
    let entry = favicons.get(project.id);
    if (entry?.path !== path || entry.expires <= Date.now()) {
      entry = { path, expires: Infinity };
      favicons.set(project.id, entry);
      entry.icon = repositories.icon(project.repository).then(icon => icon || loadFavicon(project)).then(icon => {
        entry.expires = Date.now() + (icon ? 300_000 : 30_000);
        return icon;
      });
    }
    const icon = await entry.icon;
    if (!icon) return res.writeHead(204).end();
    res.writeHead(200, {
      'cache-control': 'private, max-age=300',
      'content-type': icon.type,
      'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    });
    res.end(icon.body);
  }

  async function control(id, action) {
    const project = find(id);
    if (project.archived) throw new RequestError(409, 'Restore this project before controlling it.');
    const hubId = hubProjectId(project);
    if (hubId) {
      const status = await projectsHub.status();
      if (!status) throw new RequestError(503, 'Projects Hub is currently unavailable.');
      if (hubAction(status.get(hubId)) !== action) {
        throw new RequestError(409, `Projects Hub cannot ${action} this service in its current state. Refresh to see the available action.`);
      }
      try {
        if (!await projectsHub.control(hubId, action)) {
          throw new RequestError(502, 'Projects Hub did not confirm the request. Check its service status before trying again.');
        }
      } finally {
        pendingStatus = undefined;
      }
      return;
    }
    const agent = serviceAgent(project);
    if (!agent) throw new RequestError(409, 'Choose a repository script or a configured LaunchAgent to control this project.');
    const loaded = await agentLoaded(domain, agent);
    if (loaded === null) throw new RequestError(503, 'The macOS service manager is unavailable.');
    if (loaded === (action === 'start')) return;
    if (action === 'start') {
      if ((await checkHealth(project)).state !== 'offline') {
        throw new RequestError(409, 'This address is already responding. Check which process owns it before starting.');
      }
      if (agent.repository) await repositories.prepareAgent(project, agent);
    }
    const args = action === 'start'
      ? ['bootstrap', domain, agent.plist]
      : ['bootout', `${domain}/${agent.label}`];
    try {
      await exec('/bin/launchctl', args, { timeout: 6000 });
      pendingStatus = undefined;
    } catch (error) {
      console.error(`LaunchAgent ${action} failed:`, error.stderr || error.message);
      throw new RequestError(502, `macOS could not ${action} this service. Check the LaunchAgent and try again.`);
    }
  }

  async function requireStopped(project, action) {
    const agent = repositories.agent(project);
    if (agent && (await agentLoaded(domain, agent)) !== false) {
      throw new RequestError(409, `Stop this service before ${action}.`);
    }
  }

  function json(res, status, body) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }

  return createServer({ requestTimeout: 10_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('content-security-policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const port = req.socket.localPort;
      const host = req.headers.host;
      const forwardedHost = req.headers['x-forwarded-host'];
      const forwardedProto = req.headers['x-forwarded-proto'];
      const login = req.headers['tailscale-user-login'];
      const funnel = req.headers['tailscale-funnel-request'];
      const localHost = host === `localhost:${port}` || host === `127.0.0.1:${port}`;
      // Serve supplies forwarded headers even if the remote caller sends a loopback Host.
      const remote = !localHost || [forwardedHost, forwardedProto, req.headers['x-forwarded-for'], login, funnel]
        .some(value => value !== undefined);
      if (remote && (!tailnet || forwardedProto !== 'https' || forwardedHost !== tailnetHost
        || login !== tailnet.login || funnel !== undefined)) {
        throw new RequestError(403, 'Use the local dashboard or sign in to its configured Tailscale account.');
      }
      const path = req.url.split('?')[0];
      if (req.method === 'GET' && path === '/health') return json(res, 200, { ok: true });
      if (req.method === 'GET' && Object.hasOwn(assets, path)) {
        const [file, type] = assets[path];
        const body = await readFile(new URL(`./web/${file}`, import.meta.url));
        res.writeHead(200, { 'content-type': type });
        return res.end(body);
      }
      if (req.method === 'GET' && path === '/api/projects') return json(res, 200, await list());
      if (req.method === 'GET' && path === '/api/sections') return json(res, 200, { sections });
      if (req.method === 'GET' && (path === '/api/repositories' || path === '/api/repositories/details')) {
        const query = new URLSearchParams(req.url.split('?')[1]);
        const reference = query.has('root') ? { root: query.get('root'), path: query.get('path') ?? '' } : undefined;
        if (path.endsWith('/details')) return json(res, 200, await repositories.details(reference));
        return json(res, 200, await repositories.browse(reference));
      }
      const favicon = /^\/api\/projects\/([\da-f-]+)\/favicon$/.exec(path);
      if (req.method === 'GET' && favicon) return await serveFavicon(res, find(favicon[1]));
      if (!req.method || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        throw new RequestError(404, 'Page not found.');
      }
      if (req.headers.origin !== (remote ? tailnet.origin : `http://${host}`)) {
        throw new RequestError(403, 'Make changes from the Codash dashboard.');
      }
      if (req.method === 'POST' && path === '/api/sections') {
        const name = sectionName(await readBody(req));
        const section = { id: randomUUID(), name };
        const result = await updateRegistry(() => saveSections([...sections, section]));
        return json(res, 201, { ...result, section });
      }
      if (req.method === 'PUT' && path === '/api/sections/order') {
        const { ids } = (await readBody(req)) ?? {};
        if (!Array.isArray(ids)) throw new RequestError(400, 'Choose an order for the sections.');
        const result = await updateRegistry(() => {
          const current = new Map(sections.map(section => [section.id, section]));
          if (ids.length !== current.size || new Set(ids).size !== ids.length || ids.some(id => !current.has(id))) {
            throw new RequestError(409, 'The sections changed. Refresh and try again.');
          }
          return saveSections(ids.map(id => current.get(id)));
        });
        return json(res, 200, result);
      }
      const sectionRoute = /^\/api\/sections\/([\da-f-]+)$/.exec(path);
      if (sectionRoute && ['PUT', 'DELETE'].includes(req.method)) {
        const [, id] = sectionRoute;
        const name = req.method === 'PUT' ? sectionName(await readBody(req)) : undefined;
        const result = await updateRegistry(() => {
          if (!sections.some(section => section.id === id)) throw new RequestError(404, 'Section not found.');
          return saveSections(name
            ? sections.map(section => section.id === id ? { id, name } : section)
            : sections.filter(section => section.id !== id));
        });
        return json(res, 200, result);
      }
      if (req.method === 'PUT' && path === '/api/repositories/default') {
        return json(res, 200, await repositories.saveDefault(await readBody(req)));
      }
      if (req.method === 'POST' && path === '/api/projects') {
        const fields = await projectFields(await readBody(req));
        const project = { id: randomUUID(), ...fields };
        await updateRegistry(() => {
          checkSection(project.sectionId);
          return save([...projects, project]);
        });
        return json(res, 201, project);
      }
      if (req.method === 'POST' && path === '/api/projects/batch') {
        const body = await readBody(req);
        if (!Array.isArray(body?.projects) || !body.projects.length || body.projects.some(project => !project?.repository)) {
          throw new RequestError(400, 'Choose at least one repository to add.');
        }
        const additions = await Promise.all(body.projects.map(async input => {
          try {
            return { id: randomUUID(), ...await projectFields(input) };
          } catch (error) {
            if (!error.status || typeof input.name !== 'string') throw error;
            throw new RequestError(error.status, `${input.name.slice(0, 80)}. ${error.message}`);
          }
        }));
        await updateRegistry(() => {
          const key = ({ root, path }) => `${root}/${path}`;
          const included = new Set(projects.filter(project => project.repository).map(project => key(project.repository)));
          for (const project of additions) {
            checkSection(project.sectionId);
            const folder = key(project.repository);
            if (included.has(folder)) throw new RequestError(409, `${project.name} is already in Codash.`);
            included.add(folder);
          }
          return save([...projects, ...additions]);
        });
        return json(res, 201, { projects: additions });
      }
      if (req.method === 'PUT' && path === '/api/projects/order') {
        const { id, targetId, after, sectionId } = (await readBody(req)) ?? {};
        const bySection = targetId === undefined && typeof sectionId === 'string';
        if (typeof id !== 'string' || (!bySection && (typeof targetId !== 'string' || typeof after !== 'boolean' || id === targetId))) {
          throw new RequestError(400, 'Provide a project and a different destination.');
        }
        await updateRegistry(() => {
          const project = projects.find(item => item.id === id);
          const next = projects.filter(item => item.id !== id);
          const target = next.findIndex(item => item.id === targetId);
          if (!project || project.archived || (!bySection && (target < 0 || next[target].archived))) {
            throw new RequestError(409, 'The project list changed. Refresh and try reordering again.');
          }
          if (bySection) checkSection(sectionId);
          const destination = bySection ? sectionId : next[target].sectionId;
          const moved = { ...project };
          if (sections.some(section => section.id === destination)) moved.sectionId = destination;
          else delete moved.sectionId;
          next.splice(bySection ? next.length : target + Number(after), 0, moved);
          return save(next);
        });
        return json(res, 200, { id });
      }
      const route = /^\/api\/projects\/([\da-f-]+)(?:\/(start|stop|archive|restore))?$/.exec(path);
      if (!route) throw new RequestError(404, 'Page not found.');
      const [, id, action] = route;
      if (req.method === 'PUT' && !action) {
        const value = await readBody(req);
        const fields = await projectFields(value);
        const project = await updateRegistry(async () => {
          const current = find(id);
          checkSection(fields.sectionId);
          if (JSON.stringify(current.repository) !== JSON.stringify(fields.repository) || current.launchAgent !== fields.launchAgent) {
            await requireStopped(current, 'changing its service settings');
          }
          const replacement = { id, ...fields };
          if (!Object.hasOwn(value, 'sectionId') && sections.some(section => section.id === current.sectionId)) {
            replacement.sectionId = current.sectionId;
          }
          if (current.archived) replacement.archived = true;
          await save(projects.map(item => item.id === id ? replacement : item));
          return replacement;
        });
        return json(res, 200, project);
      }
      if (req.method === 'POST' && (action === 'archive' || action === 'restore')) {
        await updateRegistry(() => {
          const { archived, ...project } = find(id);
          const replacement = action === 'archive' ? { ...project, archived: true } : project;
          return save(projects.map(item => item.id === id ? replacement : item));
        });
        return json(res, 200, { id });
      }
      if (req.method === 'DELETE' && !action) {
        await updateRegistry(async () => {
          await requireStopped(find(id), 'deleting the project');
          return save(projects.filter(item => item.id !== id));
        });
        favicons.delete(id);
        return json(res, 200, { id });
      }
      if (req.method === 'POST' && action) {
        await updateRegistry(() => control(id, action));
        return json(res, 200, { id });
      }
      throw new RequestError(404, 'Page not found.');
    } catch (error) {
      if (!error.status) console.error(error);
      json(res, error.status ?? 500, error.status ? { error: error.message } : { error: 'Codash could not complete the request.' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dataDir = process.env.CODASH_DATA_DIR || join(homedir(), 'Library', 'Application Support', 'Codash');
  const port = Number(process.env.CODASH_PORT || 4360);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Set CODASH_PORT to a port from 1024 to 65535.');
  const local = await createCodash(dataDir);
  local.listen(port, '127.0.0.1');
  await once(local, 'listening');
  // Projects Hub's detached Screen sessions can close without signaling their child.
  const screenPid = Number(process.env.STY?.match(/^(\d+)\./)?.[1]);
  if (Number.isSafeInteger(screenPid) && screenPid > 1) {
    const timer = setInterval(() => {
      try {
        process.kill(screenPid, 0);
      } catch (error) {
        if (error.code === 'ESRCH') {
          local.close();
          local.closeAllConnections();
          clearInterval(timer);
        }
      }
    }, 500);
    timer.unref();
  }
  console.log(`Codash at http://127.0.0.1:${port}`);
}
