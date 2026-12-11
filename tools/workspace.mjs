import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = 'hacklet.workspace.json';
const DEFAULTS = { let: '../let', applets: '../applets' };
// Folders the applet finder never enters: they hold dependencies, build output, kit copies,
// servelets or kept history, never an applet of their own.
const SKIP = new Set(['node_modules', 'dist', 'build', 'published', 'let', 'legacy', 'servelets', 'target']);
const DEPTH = 6;
const help = `Usage: npm run workspace -- <command>   (or node tools/workspace.mjs <command>)

  path [let|applets]
          print a directory named in ${CONFIG} (default applets)
  applets print every applet the finder sees in the applets folder: id and directory
  repositories
          print the runtime, Hacklet and every git repository in the applets folder
  check   fail unless Hacklet and the applets folder are where ${CONFIG} says and no two
          applets share an id
  typecheck
          build and typecheck the Hacklet packages in the Hacklet checkout

The workspace is a folder that holds runtime/, let/ and applets/ side by side, each its own
repository; the applets folder holds applet repositories at any depth.`;

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function isDirectory(file) {
  try { return statSync(file).isDirectory(); } catch { return false; }
}

/**
 * The Hacklet checkout and the applets folder from `hacklet.workspace.json`. Each `directory` is
 * relative to the runtime root or absolute; the defaults are the runtime's siblings.
 */
export function readWorkspace() {
  const config = existsSync(path.join(root, CONFIG)) ? JSON.parse(readFileSync(path.join(root, CONFIG), 'utf8')) : {};
  const directories = {};
  for (const name of Object.keys(DEFAULTS)) {
    const { directory = DEFAULTS[name] } = config[name] ?? {};
    requireValue(typeof directory === 'string' && directory.trim(), `${CONFIG}: ${name}.directory must be a relative or absolute path`);
    directories[name] = path.resolve(root, directory);
  }
  return { letDirectory: directories.let, appletsDirectory: directories.applets };
}

/** Imports a module of the Hacklet checkout, such as `packages/applet-tools/src/manifest.mjs`. */
export async function importLet(file) {
  return import(pathToFileURL(path.join(readWorkspace().letDirectory, file)).href);
}

/**
 * Every applet in the applets folder, as a map from applet id to its real directory. An applet is
 * a folder with `applet.json`; the finder does not look inside it. Repositories may nest folders
 * up to ${DEPTH} levels deep. Two folders with one id is an error that names both.
 */
export function findApplets(appletsDirectory = readWorkspace().appletsDirectory) {
  const applets = new Map();
  if (!existsSync(appletsDirectory)) return applets;
  const visit = (directory, depth) => {
    if (existsSync(path.join(directory, 'applet.json'))) {
      let id;
      try { id = JSON.parse(readFileSync(path.join(directory, 'applet.json'), 'utf8')).id; }
      catch (error) { throw new Error(`Cannot read ${path.join(directory, 'applet.json')}: ${error.message}`); }
      requireValue(typeof id === 'string' && id, `${path.join(directory, 'applet.json')} names no applet id`);
      const real = realpathSync(directory);
      requireValue(!applets.has(id) || applets.get(id) === real, `Two applets have the id ${id}: ${applets.get(id)} and ${real}. Keep one of them in ${appletsDirectory}.`);
      applets.set(id, real);
      return;
    }
    if (depth === DEPTH) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
      // A linked folder counts too, so an applets folder can link to a checkout elsewhere.
      const child = path.join(directory, entry.name);
      if (entry.isDirectory() || entry.isSymbolicLink() && isDirectory(child)) visit(child, depth + 1);
    }
  };
  visit(appletsDirectory, 0);
  return applets;
}

/** The root of every git repository in the applets folder, up to ${DEPTH} levels deep. */
function appletRepositories(appletsDirectory) {
  const repositories = [];
  if (!existsSync(appletsDirectory)) return repositories;
  const visit = (directory, depth) => {
    if (existsSync(path.join(directory, '.git'))) repositories.push(directory);
    if (depth === DEPTH) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
      visit(path.join(directory, entry.name), depth + 1);
    }
  };
  visit(appletsDirectory, 0);
  return repositories;
}

/** The runtime, the Hacklet checkout and every applet repository, each once. */
export function repositories() {
  const { letDirectory, appletsDirectory } = readWorkspace();
  return [root, letDirectory, ...appletRepositories(appletsDirectory)].filter(directory => existsSync(path.join(directory, '.git')));
}

/**
 * Fails with what to fix when Hacklet or the applets folder is missing or two applets share an id.
 * With `requireApplets: false`, a missing applets folder is accepted: a release checkout has only
 * the runtime and Hacklet, and its bundled applets come from their published releases.
 */
export function checkLayout({ requireApplets = true } = {}) {
  const workspace = readWorkspace();
  const { letDirectory, appletsDirectory } = workspace;
  requireValue(existsSync(path.join(letDirectory, 'packages')), `Missing the Hacklet framework in ${letDirectory}. Clone nirvanacp/let there, or set let.directory in ${CONFIG}.`);
  requireValue(!requireApplets || existsSync(appletsDirectory), `Missing the applets folder ${appletsDirectory}. Create it and clone applet repositories into it, or set applets.directory in ${CONFIG}.`);
  return { ...workspace, applets: findApplets(appletsDirectory) };
}

/** The folder whose node_modules serves an applet: the nearest one up to the applets folder with a package.json. */
function packageRoot(base, appletsDirectory) {
  const top = realpathSync(appletsDirectory);
  for (let directory = base; directory.startsWith(top); directory = path.dirname(directory)) {
    if (existsSync(path.join(directory, 'package.json'))) return directory;
    if (directory === top) break;
  }
  return null;
}

/**
 * Makes the node_modules that serves the applet at `base` hold this workspace's Hacklet framework, for
 * a debug build from applet source: Hacklet's link-framework script reinstalls it when the copy there
 * is missing or came from other framework files, or from the registry.
 */
export async function ensureFramework(base) {
  const { appletsDirectory } = readWorkspace();
  const directory = packageRoot(base, appletsDirectory);
  requireValue(directory, `${base} has no package.json between it and ${appletsDirectory}`);
  (await importLet('scripts/link-framework.mjs')).ensureFramework(directory);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  try {
    if (command === 'path') {
      const name = process.argv[3] ?? 'applets';
      requireValue(name === 'applets' || name === 'let', `Unknown directory ${name}; use let or applets`);
      const { letDirectory, appletsDirectory } = readWorkspace();
      console.log(name === 'let' ? letDirectory : appletsDirectory);
    }
    else if (command === 'applets') for (const [id, directory] of [...findApplets()].sort()) console.log(`${id}\t${directory}`);
    else if (command === 'repositories') for (const directory of repositories()) console.log(directory);
    else if (command === 'check') {
      const { letDirectory, appletsDirectory, applets } = checkLayout();
      console.log(`Workspace matches ${CONFIG}: Hacklet in ${letDirectory}, ${applets.size} applets in ${appletsDirectory} (${[...applets.keys()].sort().join(', ') || 'none'}).`);
    }
    else if (command === 'typecheck') {
      const { letDirectory } = checkLayout({ requireApplets: false });
      const result = spawnSync('npm', ['run', 'typecheck'], { cwd: letDirectory, stdio: 'inherit', shell: false });
      requireValue(!result.error && result.status === 0, `npm run typecheck failed in ${letDirectory}`);
    }
    else { console.log(help); if (command !== '--help') process.exitCode = 1; }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
