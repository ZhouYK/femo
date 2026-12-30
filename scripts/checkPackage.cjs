/**
 * 模拟用户安装 femo，检查打好的包能否正常使用。需要先构建，再运行：node scripts/checkPackage.cjs
 */
const assert = require('assert');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { promisify } = require('util');
const { nodeResolve } = require('@rollup/plugin-node-resolve');
const { rollup } = require('rollup');

const run = promisify(execFile);
const root = path.resolve(__dirname, '..');
// package.json 中声明支持的最低版本
const minReact = '16.8.0';

// 两种引入方式必须得到同一份 femo，否则一份中的 model 在另一份中不能使用
const usage = `
import { createRequire } from 'module';
import React from 'react';
import ReactDOMServer from 'react-dom/server.js';
import { glue, Inject, subscribe, useModel } from 'femo';

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const lib = createRequire(import.meta.url)('femo');
assert(React.version === '${minReact}', 'React 版本不对：' + React.version);
assert(lib.glue === glue, 'import 和 require 得到了两份 femo');

const model = lib.glue(0);
let received = 0;
subscribe([model], (value) => { received = value; }, false);
model(1);
assert(received === 1, '更新后没有收到通知');

const Content = Inject(({ suspenseKeys, name }) => {
  const [value] = useModel(model);
  return React.createElement('p', null, [name, suspenseKeys.length, value].join('-'));
})(2);
const html = ReactDOMServer.renderToString(React.createElement(Content, { name: 'femo' }));
assert(html.includes('femo-2-1'), '渲染的内容不对：' + html);
`;

const checkUsage = async (dir) => {
  fs.writeFileSync(path.join(dir, 'usage.mjs'), usage);
  await run(process.execPath, ['usage.mjs'], { cwd: dir });
  console.log(`引入和渲染检查通过：React ${minReact}`);
};

// 构建工具使用 ES 产物，返回打包后保留的 femo 文件
const bundle = async (dir, name, code) => {
  const input = path.join(dir, `${name}.mjs`);
  fs.writeFileSync(input, code);
  const result = await rollup({
    input,
    external: [/^react($|\/)/, /^@babel\/runtime\//],
    plugins: [nodeResolve()],
    onwarn: (warning) => {
      // 没有使用 femo 时，打包结果本来就是空的
      if (warning.code !== 'EMPTY_BUNDLE') throw new Error(warning.message);
    },
  });
  const { output } = await result.generate({ format: 'es' });
  const femo = `${path.join(fs.realpathSync(dir), 'node_modules/femo')}${path.sep}`;
  return Object.entries(output[0].modules)
    .filter(([id, { renderedLength }]) => id.startsWith(femo) && renderedLength > 0)
    .map(([id]) => path.relative(femo, id).split(path.sep).join('/'));
};

const checkBundle = async (dir) => {
  const used = await bundle(dir, 'used', "import { glue } from 'femo';\nconsole.log(glue(0)());\n");
  assert(used.includes('dist/es/core/glue.js'), `应该使用 ES 产物：${used}`);
  assert(!used.some((file) => file.startsWith('dist/es/hooks/')), `只使用 glue 时，不应该包含 hooks：${used}`);
  const unused = await bundle(dir, 'unused', "import { glue } from 'femo';\n");
  assert.deepStrictEqual(unused, [], '没有使用 femo 时，不应该包含它的代码');
  console.log('打包检查通过');
};

const main = async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'femo-package-'));
  try {
    const { stdout } = await run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', tmp], { cwd: root });
    const tarball = path.join(tmp, JSON.parse(stdout)[0].filename);
    fs.writeFileSync(path.join(tmp, 'package.json'), '{ "private": true }');
    await run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', tarball, `react@${minReact}`, `react-dom@${minReact}`], { cwd: tmp });
    const results = await Promise.allSettled([checkUsage(tmp), checkBundle(tmp)]);
    const errors = results.filter(({ status }) => status === 'rejected').map(({ reason }) => reason.stderr || reason.message);
    if (errors.length) throw new Error(errors.join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
