const { execFile, spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const run = promisify(execFile);
const home = path.join(process.env.LOCALAPPDATA || '', 'Superlogical', 'Rex');
const cli = ['bin/rex.exe', 'rex.com'].map((file) => path.join(home, file)).find(existsSync) ?? 'rex';
const app = ['rexapp.exe', 'rex.exe'].map((file) => path.join(home, file)).find(existsSync);
const sessionName = process.env.EGGITOR_REX_SESSION || 'Eggitor';
const json = async (...args) => JSON.parse((await run(cli, [...args, '--json'], { windowsHide: true, timeout: 8000 })).stdout);

// Serialize creation so simultaneous first connections share a single Rex session.
let pending = Promise.resolve();
function launch(label, root, command) {
  const task = pending.then(async () => {
    const { sessions } = await json('ls');
    const session = sessions?.find((entry) => entry.label === sessionName);
    const args = session ? ['window', 'new', '-s', session.session_id, label] : ['new', sessionName, '--window', label];
    await run(cli, [...args, '-c', root, '--shell=none', '--json', '--', ...command], { windowsHide: true, timeout: 8000 });
  });
  pending = task.catch(() => {});
  return task;
}

async function focus() {
  if (!process.env.REX_BLOCK || !app) return;
  const { block } = await json('block', 'inspect', process.env.REX_BLOCK);
  if (!block?.window_id) throw new Error('无法定位当前 Rex 标签');
  const child = spawn(app, [`rex://tab/${block.window_id}`], { detached: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
  child.unref();
}

module.exports = { launch, focus };
