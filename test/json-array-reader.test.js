'use strict';

const {test} = require('node:test');
const assert = require('assert');
const {load} = require('./helpers/harness');

const {JsonArrayReader, firstLine} = load('lib/AthomApi.js');

function readInPieces(text, size) {
  const items = [];
  const reader = new JsonArrayReader((item) => items.push(item));
  for (let i = 0; i < text.length; i += size) reader.write(text.slice(i, i + size));
  reader.end();
  return items;
}

const tricky = [
  {stack: 'Error: "quoted" {not a brace} [nor this]\n\tat x', count: 2, createdAt: '2026-01-01T00:00:00.000Z'},
  {stack: 'back\\slash at the end \\', nested: {a: [1, {b: '}'}], c: null}, n: -1.5e3},
  {stack: 'unicode: héllo — 日本 🚀 \u0000  ', empty: {}, list: []},
  [1, 2, {x: ']'}],
  {},
];

test('reads every element of an array, whatever the pieces', () => {
  const pretty = JSON.stringify(tricky, null, 2);
  const compact = JSON.stringify(tricky);
  for (const text of [compact, pretty, ` \n${compact}\n `]) {
    for (let size = 1; size <= text.length; size++) {
      assert.deepStrictEqual(readInPieces(text, size), tricky, `piece size ${size}`);
    }
  }
});

test('reads an empty array', () => {
  assert.deepStrictEqual(readInPieces('[]', 1), []);
  assert.deepStrictEqual(readInPieces(' [ \n ] ', 2), []);
});

test('rejects what is not a complete array of objects', () => {
  assert.throws(() => readInPieces('{"a":1}', 3), /Expected a JSON array/);
  assert.throws(() => readInPieces('[1,2]', 3), /Expected objects/);
  assert.throws(() => readInPieces('[{"a":1}', 3), /Incomplete JSON array/);
  assert.throws(() => readInPieces('[{"a":1},', 3), /Incomplete JSON array/);
  assert.throws(() => readInPieces('[{"a":1}] x', 3), /Unexpected data/);
  assert.throws(() => readInPieces('[{"a":tru}]', 3), SyntaxError);
  assert.throws(() => readInPieces('', 3), /Incomplete JSON array/);
});

test('firstLine keeps the first non-empty line of a stack', () => {
  assert.strictEqual(firstLine('\n  \n  Error: boom  \n    at x'), 'Error: boom');
  assert.strictEqual(firstLine(''), 'Unknown error');
  assert.strictEqual(firstLine(undefined), 'Unknown error');
  assert.strictEqual(firstLine('\n\n'), 'Unknown error');
});
