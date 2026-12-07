import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { declaredScripts, repositoryDetails } from './repository-details.mjs';

const iconTypes = { '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' };
const iconPaths = [
  'public/favicon.svg', 'public/favicon.ico', 'public/favicon.png', 'public/icon.svg', 'public/icon.png',
  'app/favicon.ico', 'app/icon.svg', 'src/favicon.svg', 'web/mark.svg', 'favicon.svg', 'favicon.ico', 'favicon.png',
];

function problem(status, message) {
  return Object.assign(new Error(message), { status });
}

function within(parent, child) {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith('../') && !isAbsolute(path);
}

async function boundedFile(folder, path, limit) {
  try {
    const file = await realpath(join(folder, path));
    if (!within(folder, file)) return null;
    const info = await stat(file);
    if (!info.isFile() || info.size > limit) return null;
    const data = await readFile(file);
    return data.length <= limit ? data : null;
  } catch {
    return null;
  }
}

async function packageManifest(folder) {
  const json = await boundedFile(folder, 'package.json', 128 * 1024);
  try {
    return json ? JSON.parse(json) : {};
  } catch {
    return {};
  }
}

async function packageDetails(folder) {
  const pkg = await packageManifest(folder);
  return repositoryDetails(pkg, basename(folder), async path => {
    const text = await boundedFile(folder, path, 256 * 1024);
    return text?.toString('utf8');
  });
}

function xml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export async function openRepositories(dataDir) {
  const settingsPath = join(dataDir, 'repositories.json');
  let settings;
  try {
    settings = JSON.parse(await readFile(settingsPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    settings = {};
  }
  const roots = new Map();
  for (const input of settings.roots ?? [join(homedir(), 'Repositories')]) {
    const root = await realpath(resolve(input.replace(/^~(?=\/|$)/, homedir()))).catch(() => null);
    if (!root || !(await stat(root)).isDirectory()) continue;
    const id = createHash('sha256').update(root).digest('base64url').slice(0, 16);
    roots.set(id, { id, name: basename(root), root });
  }

  async function directory(reference) {
    const root = roots.get(reference?.root);
    const path = reference?.path;
    if (!root || typeof path !== 'string' || path.length > 2048 || (path && path.split('/').some(part =>
      !part || part.startsWith('.') || part.includes('\0')))) {
      throw problem(400, 'Choose a folder inside a configured repository directory.');
    }
    const folder = await realpath(join(root.root, path)).catch(() => null);
    if (!folder || !within(root.root, folder)) throw problem(404, 'That folder is unavailable.');
    if (!(await stat(folder)).isDirectory()) throw problem(400, 'Choose a folder.');
    return folder;
  }

  function defaultReference() {
    if (roots.has(settings.defaultDirectory?.root)) return settings.defaultDirectory;
    return roots.size ? { root: roots.keys().next().value, path: '' } : null;
  }

  async function browse(reference) {
    const defaultDirectory = defaultReference();
    let selected = reference ?? defaultDirectory;
    const locations = [...roots.values()].map(({ id, name }) => ({ id, name }));
    if (!selected) return { roots: locations, folders: [] };
    const folder = await directory(selected).catch(error => {
      if (reference) throw error;
      selected = { root: selected.root, path: '' };
      return directory(selected);
    });
    const entries = await readdir(folder, { withFileTypes: true });
    const folders = await Promise.all(entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
      .map(async entry => {
        const child = join(folder, entry.name);
        const info = await Promise.all(['.git', 'package.json'].map(name => lstat(join(child, name)).catch(() => null)));
        return { name: entry.name, project: info.some(item => item && !item.isSymbolicLink()) };
      }));
    folders.sort((a, b) => Number(b.project) - Number(a.project) || a.name.localeCompare(b.name, undefined, { numeric: true }));
    return { roots: locations, defaultDirectory, directory: selected, folders, details: await packageDetails(folder) };
  }

  async function saveDefault(reference) {
    await directory(reference);
    const next = { ...settings, defaultDirectory: { root: reference.root, path: reference.path } };
    const temporary = `${settingsPath}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, settingsPath);
    settings = next;
    return next.defaultDirectory;
  }

  async function validate(reference) {
    const folder = await directory(reference);
    const { root, script } = reference;
    const path = relative(roots.get(root).root, folder);
    if (script && !declaredScripts(await packageManifest(folder)).some(([name]) => name === script)) {
      throw problem(400, 'Choose a script listed in this repository.');
    }
    return { root, path, ...(script ? { script } : {}) };
  }

  async function icon(reference) {
    if (!reference) return null;
    const folder = await directory(reference).catch(() => null);
    if (!folder) return null;
    for (const path of iconPaths) {
      const body = await boundedFile(folder, path, 512 * 1024);
      if (body?.length) return { body, type: iconTypes[extname(path)] };
    }
    return null;
  }

  const agentsDir = join(dataDir, 'repository-agents');

  function agent(project) {
    if (process.platform !== 'darwin' || !project.repository?.script) return null;
    const label = `nz.j20.codash.project.${project.id}`;
    return { label, plist: join(agentsDir, `${label}.plist`), repository: true };
  }

  async function prepareAgent(project, { label, plist }) {
    const { script } = await validate(project.repository);
    const folder = await directory(project.repository);
    await mkdir(agentsDir, { recursive: true, mode: 0o700 });
    const npm = join(dirname(process.execPath), 'npm');
    const args = [npm, 'run', script].map(value => `<string>${xml(value)}</string>`).join('');
    await writeFile(plist, `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${xml(label)}</string>
<key>ProgramArguments</key><array>${args}</array>
<key>WorkingDirectory</key><string>${xml(folder)}</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(process.env.PATH ?? '/usr/bin:/bin')}</string></dict>
<key>StandardOutPath</key><string>${xml(join(agentsDir, label + '.log'))}</string>
<key>StandardErrorPath</key><string>${xml(join(agentsDir, label + '.log'))}</string>
<key>RunAtLoad</key><true/>
</dict></plist>
`, { mode: 0o600 });
  }

  return { browse, details: async reference => packageDetails(await directory(reference)), saveDefault, validate, icon, agent, prepareAgent };
}
