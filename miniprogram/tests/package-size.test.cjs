const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dist = path.resolve(__dirname, "../dist");
// 微信主包上限 2 MB。上传包由构建产物经平台压缩得到，这里直接约束构建产物总量并留出余量。
const LIMIT = 2097152;
const BUDGET = 1900000;

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(file) : [{ file, size: fs.statSync(file).size }];
  });
}

test("built package stays well under the 2 MB main-package limit", () => {
  const files = walk(dist);
  const total = files.reduce((sum, { size }) => sum + size, 0);
  const largest = files
    .sort((a, b) => b.size - a.size)
    .slice(0, 12)
    .map(({ file, size }) => `${String(size).padStart(8)}  ${path.relative(dist, file)}`)
    .join("\n");
  assert.ok(
    total <= BUDGET,
    `构建产物 ${total} 字节，超出预算 ${BUDGET} 字节（微信主包上限 ${LIMIT} 字节）。\n` +
      `体积最大的文件：\n${largest}`,
  );
});
