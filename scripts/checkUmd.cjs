/**
 * 检查 UMD 产物能否在浏览器中直接使用。浏览器没有 process 等 Node.js 的全局变量，所以放在隔离的环境里执行。
 * 在 npm run build 之后自动运行。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const file = path.resolve(__dirname, '../dist/umd/index.js');
const code = fs.readFileSync(file, 'utf8');

const check = async () => {
  assert(!code.includes('process.env'), 'UMD 产物中不应该出现 process.env');

  const context = vm.createContext({ React: {}, console, setTimeout, clearTimeout });
  vm.runInContext(code, context, { filename: file });
  const { femo } = context;

  const model = femo.glue(0);
  model(1);
  assert.strictEqual(model(), 1);
  await model(Promise.resolve(2));
  assert.strictEqual(model(), 2);
  await model.race(Promise.resolve(3));
  assert.strictEqual(model(), 3);
};

check().then(() => {
  console.log('UMD 产物检查通过');
}, (err) => {
  console.error(err);
  process.exit(1);
});
