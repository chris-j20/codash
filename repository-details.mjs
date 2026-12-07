const preferredScripts = ['dev', 'start', 'preview'];
const viteConfigs = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.mts', 'vite.config.cjs', 'vite.config.cts'];

function scriptRank(name) {
  const index = preferredScripts.indexOf(name);
  return index < 0 ? preferredScripts.length : index;
}

export function declaredScripts(pkg) {
  return Object.entries(pkg?.scripts ?? {}).filter(([name, command]) =>
    /^[\da-z][\w:.-]*$/i.test(name) && typeof command === 'string')
    .sort(([a], [b]) => scriptRank(a) - scriptRank(b) || a.localeCompare(b));
}

function label(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/<[^>]*>/g, '').replace(/&(?:amp|quot|lt|gt|apos|nbsp);/g, entity => ({
    '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>', '&apos;': "'", '&nbsp;': ' ',
  }[entity])).replace(/\s+/g, ' ').trim().slice(0, 80);
}

function usefulName(text) {
  const name = label(text);
  return name && !/^(?:app|document|untitled|vite(?:\s*\+.*)?|react app)$/i.test(name) ? name : '';
}

async function projectName(pkg, folderName, read) {
  for (const value of [pkg?.productName, pkg?.displayName, pkg?.build?.productName]) {
    const name = usefulName(value);
    if (name) return name;
  }
  for (const file of ['public/manifest.json', 'public/manifest.webmanifest', 'manifest.webmanifest']) {
    const text = await read(file);
    if (!text) continue;
    try {
      const manifest = JSON.parse(text);
      const name = usefulName(manifest?.name) || usefulName(manifest?.short_name);
      if (name) return name;
    } catch {}
  }
  for (const file of ['index.html', 'web/index.html', 'public/index.html']) {
    const title = (await read(file))?.match(/<title\b[^>]*>([^<]+)<\/title\s*>/i)?.[1];
    const name = usefulName(title);
    if (name) return name;
  }
  const heading = (await read('README.md'))?.match(/^#\s+([^\n]+)$/m)?.[1];
  const name = usefulName(heading);
  if (name) return name;
  const raw = typeof pkg?.name === 'string' ? pkg.name.split('/').at(-1) : folderName;
  return label(raw.replace(/[-_]+/g, ' ').replace(/(^|\s)[a-z]/g, letter => letter.toUpperCase())) || folderName.slice(0, 80);
}

function portNumber(value) {
  if (!/^\d{1,5}$/.test(String(value))) return undefined;
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : undefined;
}

function firstExpression(text, stopAtBrace = false) {
  let depth = 0;
  let quote;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (quote) {
      if (character === '\\') index++;
      else if (character === quote) quote = undefined;
    } else if (character === "'" || character === '"' || character === '`') {
      quote = character;
    } else if (character === '(' || character === '[' || character === '{') {
      depth++;
    } else if (character === ')' || character === ']' || character === '}') {
      if (!depth) return (!stopAtBrace || character === '}') ? text.slice(0, index) : '';
      depth--;
    } else if (!stopAtBrace && character === ',' && !depth) {
      return text.slice(0, index);
    }
  }
  return text;
}

function declaration(source, name) {
  return source.match(new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+${name}\\s*=\\s*([^\\r\\n;]+)`, 'm'))?.[1].trim();
}

function cliCondition(expression, source, args) {
  const test = /^\w+$/.test(expression) ? declaration(source, expression) : expression;
  const match = test?.match(/^(process\.argv|\w+)\.(?:includes|has)\(\s*["'](--[\w-]+)["']\s*\)$/);
  if (!match) return undefined;
  const [, argv, flag] = match;
  if (argv !== 'process.argv' && !declaration(source, argv)?.includes('process.argv')) return undefined;
  return args.includes(flag);
}

function resolvePort(value, source, args, env, depth = 0) {
  if (!value || depth > 7) return undefined;
  const expression = value.trim();
  const resolve = inner => resolvePort(inner, source, args, env, depth + 1);
  const quoted = expression.match(/^(["'])(\d+)\1$/);
  const number = portNumber(quoted?.[2] ?? expression);
  if (number) return number;
  if (expression.startsWith('(') && expression.endsWith(')')) return resolve(expression.slice(1, -1));
  const conversion = expression.match(/^(?:Number|(?:Number\.)?parseInt)\s*\((.+)\)$/);
  if (conversion) return resolve(firstExpression(conversion[1]));
  const variable = expression.match(/^process\.env\.([A-Z_][A-Z\d_]*)(?:\s*(?:\|\||\?\?)\s*(.+))?$/);
  if (variable) return Object.hasOwn(env, variable[1]) ? portNumber(env[variable[1]]) : resolve(variable[2]);
  const choice = expression.match(/^(.+?)\s*\?\s*(\d+)\s*:\s*(\d+)$/);
  if (choice) {
    const condition = cliCondition(choice[1].trim(), source, args);
    return condition === undefined ? undefined : portNumber(condition ? choice[2] : choice[3]);
  }
  if (/^[A-Za-z_]\w*$/.test(expression)) return resolve(declaration(source, expression));
}

function listenerPort(source, args, env) {
  const ports = new Set();
  for (const match of source.matchAll(/\.listen\s*\(/g)) {
    const expression = firstExpression(source.slice(match.index + match[0].length, match.index + match[0].length + 600));
    const argument = expression.trim();
    const property = argument.match(/^\{\s*port\s*(?::([^,}]+)|(?=[,}]))/);
    const port = resolvePort(property ? property[1] || 'port' : argument, source, args, env);
    if (port) ports.add(port);
  }
  if (ports.size === 1) return ports.values().next().value;
}

async function vitePort(args, env, read) {
  const configured = args.findIndex(argument => argument === '--config' || argument === '-c');
  const config = configured < 0 ? args.find(argument => argument.startsWith('--config='))?.slice(9) : args[configured + 1];
  const preview = args.includes('preview');
  for (const file of config ? [config] : viteConfigs) {
    const source = await read(file);
    if (!source) continue;
    const section = source.match(new RegExp(`\\b${preview ? 'preview' : 'server'}\\s*:\\s*\\{`));
    if (!section) break;
    const block = firstExpression(source.slice(section.index + section[0].length), true);
    const value = block.match(/(?:^|,)\s*port\s*:\s*/);
    const expression = value && firstExpression(block.slice(value.index + value[0].length));
    const port = resolvePort(expression, source, args, env);
    if (port) return port;
    if (value) return undefined;
    break;
  }
  return preview ? 4173 : 5173;
}

async function scriptPort(name, scripts, read, visited = new Set(), inherited = {}) {
  if (visited.has(name) || !scripts.has(name)) return undefined;
  const history = new Set([...visited, name]);
  for (const part of scripts.get(name).split(/\s*(?:&&|;)\s*/)) {
    const words = (part.match(/[^\s"']+|"[^"]*"|'[^']*'/g) ?? []).map(word => word.replace(/^["']|["']$/g, ''));
    const env = { ...inherited };
    while (words.length && /^(?:[A-Z_][A-Z\d_]*=|cross-env$|env$|npx$)/.test(words[0])) {
      const word = words.shift();
      const equals = word.indexOf('=');
      if (equals >= 0) env[word.slice(0, equals)] = word.slice(equals + 1);
    }
    const [runner, ...args] = words;
    if (!runner || !/^(?:node|tsx|bun|vite|next|npm|pnpm|yarn)$/.test(runner)) continue;
    const flag = args.findIndex(argument => argument === '--port' || argument === '-p');
    const explicit = portNumber(flag >= 0 ? args[flag + 1] : args.find(argument => argument.startsWith('--port='))?.slice(7));
    if (explicit) return explicit;
    const delegated = args[0] === 'run' ? args[1] : args[0] === 'start' ? 'start' : undefined;
    if (['npm', 'pnpm', 'yarn'].includes(runner) && delegated) {
      const port = await scriptPort(delegated, scripts, read, history, env);
      if (port) return port;
    }
    if (runner === 'vite' && !args.includes('build')) return vitePort(args, env, read);
    if (runner === 'next' && ['dev', 'start'].includes(args[0])) return portNumber(env.PORT) ?? 3000;
    if (['node', 'tsx', 'bun'].includes(runner)) {
      const entry = args.findIndex(argument => !argument.startsWith('-') && /\.[cm]?[jt]sx?$/.test(argument));
      if (entry < 0) continue;
      const source = await read(args[entry]);
      if (!source) continue;
      const port = listenerPort(source, args.slice(entry + 1), env);
      if (port) return port;
    }
  }
}

export async function repositoryDetails(pkg, name, readFile) {
  const files = new Map();
  const read = file => {
    if (!files.has(file)) files.set(file, readFile(file));
    return files.get(file);
  };
  const scripts = new Map(declaredScripts(pkg));
  const [displayName, details] = await Promise.all([
    projectName(pkg, name, read),
    Promise.all([...scripts].map(async ([name]) => {
      const port = await scriptPort(name, scripts, read);
      return { name, localUrl: port ? `http://127.0.0.1:${port}` : undefined };
    })),
  ]);
  const suggested = details.find(script => script.localUrl);
  return { name: displayName, scripts: details, localUrl: suggested?.localUrl, suggestedScript: suggested?.name };
}
