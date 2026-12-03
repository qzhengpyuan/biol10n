// 0.18.0：词库改成 gzip + base85 打包（GreasyFork 2,097,152 字符上限）。
// 这里独立实现一遍解码，守住 build.mjs 的编码与 boot.js 的解码不漂移。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const A = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+,-./:;<=>?@[]_";

function decodeB85(s) {
  const rev = {};
  for (let i = 0; i < 85; i++) rev[A[i]] = i;
  const out = new Uint8Array(Math.ceil(s.length * 4 / 5));
  let o = 0;
  let i = 0;
  while (i + 5 <= s.length) {
    let v = 0;
    for (let k = 0; k < 5; k++) v = v * 85 + rev[s[i + k]];
    out[o++] = (v >>> 24) & 255;
    out[o++] = (v >>> 16) & 255;
    out[o++] = (v >>> 8) & 255;
    out[o++] = v & 255;
    i += 5;
  }
  const rem = s.length - i;
  if (rem > 1) {
    let v = 0;
    for (let k = 0; k < rem; k++) v = v * 85 + rev[s[i + k]];
    for (let k = rem; k < 5; k++) v = v * 85 + 84;
    for (let b = 0; b < rem - 1; b++) out[o++] = (v >>> (24 - b * 8)) & 255;
  }
  return out.subarray(0, o);
}

test("base85 字母表 85 个字符，且不含引号与反斜杠", () => {
  assert.equal(A.length, 85);
  assert.ok(!/["\\]/.test(A), "字母表里不能有会被 JSON 转义的字符");
  assert.equal(new Set(A).size, 85, "字符不能重复");
});

test("base85 尾组（1–3 字节）可逆，且与构建期字符一致", () => {
  const vectors = [
    [[], ""],
    [[0], "00"],
    [[1], "0R"],
    [[0, 1], "009"],
    [[0, 1, 2], "009C"],
    [[0, 1, 2, 3], "009C6"],
    [[72, 101, 108, 108, 111], "NM&qnZv"],
    [[255, 254, 253, 252, 251], "[Ni_>?v"]
  ];
  for (const [bytes, text] of vectors) {
    assert.deepEqual(Array.from(decodeB85(text)), bytes, "解码失败: " + JSON.stringify(text));
  }
});

test("dist 里 118 册词库都能解回构建时的 JSON", () => {
  const distPath = path.join(root, "../dist/biol10n.user.js");
  const dist = fs.readFileSync(distPath, "utf8");
  const start = dist.indexOf("var DICT_SRC = ");
  const end = dist.indexOf(";\n  var SITES", start);
  assert.ok(start > 0, "dist 里找不到 DICT_SRC");
  assert.ok(end > start, "dist 里找不到 DICT_SRC 结束位置");
  const packed = JSON.parse(dist.slice(start + "var DICT_SRC = ".length, end));
  const books = Object.keys(packed).sort();
  assert.equal(books.length, 118, "dist 里应有 118 册词库");
  let checked = 0;
  for (const id of books) {
    const raw = zlib.gunzipSync(Buffer.from(decodeB85(packed[id]))).toString("utf8");
    const want = JSON.parse(fs.readFileSync(path.join(root, "../dict", id + ".json"), "utf8"));
    delete want.meta;
    assert.equal(raw, JSON.stringify(want), "词库解包后与盘上不一致: " + id);
    checked++;
  }
  assert.equal(checked, 118);
});
