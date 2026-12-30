/**
 * 模拟用户的项目，检查发布的类型声明能否在不同版本的 @types/react 中使用。
 * 用法：node scripts/checkTypes.cjs 17 18 19
 */
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { promisify } = require('util');

const run = promisify(execFile);
const root = path.resolve(__dirname, '..');
const versions = process.argv.slice(2);
// 用户的项目可能使用的模块解析方式
const resolutions = [['esnext', 'bundler'], ['esnext', 'node10'], ['node16', 'node16'], ['nodenext', 'nodenext']];

const check = async (version, tmp, tarball) => {
  const dir = path.join(tmp, `react-${version}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "private": true }');
  await run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', tarball, `react@${version}`, `@types/react@${version}`, 'typescript@5'], { cwd: dir });
  fs.copyFileSync(path.join(root, 'test/types/index.ts'), path.join(dir, 'index.ts'));

  const tsc = async (...options) => {
    const { stdout } = await run(process.execPath, [
      'node_modules/typescript/bin/tsc', '--noEmit', '--skipLibCheck', '--listFiles',
      '--target', 'es2020', ...options, 'index.ts',
    ], { cwd: dir, maxBuffer: 1 << 26 });
    const sources = stdout.split('\n').filter((line) => line.includes('node_modules/femo/src/'));
    if (sources.length) throw new Error(`类型声明不应该引用 src 中的文件：\n${sources.join('\n')}`);
  };
  await Promise.all([
    ...resolutions.map(([module, moduleResolution]) => tsc('--module', module, '--moduleResolution', moduleResolution, '--strict')),
    tsc('--module', 'esnext', '--moduleResolution', 'bundler', '--strict', 'false'),
  ]);
  const installed = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules/@types/react/package.json'), 'utf8')).version;
  if (installed.split('.')[0] !== version) throw new Error(`安装的 @types/react 版本不对：${installed}`);
  console.log(`类型检查通过：@types/react@${installed}`);
};

const main = async () => {
  if (!versions.length) throw new Error('请传入要检查的 React 版本');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'femo-types-'));
  try {
    const { stdout } = await run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', tmp], { cwd: root, maxBuffer: 1 << 26 });
    const tarball = path.join(tmp, JSON.parse(stdout)[0].filename);
    const results = await Promise.allSettled(versions.map((version) => check(version, tmp, tarball)));
    const errors = results.filter(({ status }) => status === 'rejected').map(({ reason }) => reason.stdout || reason.stderr || reason.message);
    // --listFiles 会输出所有文件，只保留报错
    if (errors.length) throw new Error(errors.map((text) => text.split('\n').filter((line) => !/^\/.*\.ts$/.test(line)).join('\n')).join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
