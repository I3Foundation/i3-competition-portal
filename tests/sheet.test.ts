/** The spreadsheet's pure helpers: sorting, filtering, CSV and colours. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compareCells, filterRows, sortRows, toCsv, toneFor } from '../src/lib/sheet';

const rows = [
  { id: 'a', cells: { name: 'beta', n: 10, last: '2026-11-02' }, tags: ['followup'] },
  { id: 'b', cells: { name: 'Alpha', n: 9, last: null }, tags: ['replied'] },
  { id: 'c', cells: { name: 'gamma', n: null, last: '2026-10-30' } },
];

describe('sorting', () => {
  test('text sorts case-insensitively', () => {
    assert.deepEqual(sortRows(rows, 'name', 'asc').map((r) => r.id), ['b', 'a', 'c']);
  });

  test('numbers sort numerically, not as text', () => {
    assert.deepEqual(sortRows(rows, 'n', 'asc', 'num').map((r) => r.id), ['b', 'a', 'c']);
    assert.ok(compareCells(9, 10, 'num') < 0);
  });

  test('empty cells stay last in both directions', () => {
    assert.equal(sortRows(rows, 'n', 'desc', 'num').at(-1)!.id, 'c');
    assert.equal(sortRows(rows, 'last', 'asc', 'date').at(-1)!.id, 'b');
    assert.equal(sortRows(rows, 'last', 'desc', 'date').at(-1)!.id, 'b');
  });

  test('no sort key keeps the server order', () => {
    assert.deepEqual(sortRows(rows, null, 'asc').map((r) => r.id), ['a', 'b', 'c']);
  });
});

describe('filtering', () => {
  test('every search word must match somewhere in the row', () => {
    assert.deepEqual(filterRows(rows, 'ALPHA', null).map((r) => r.id), ['b']);
    assert.deepEqual(filterRows(rows, 'beta 2026-11', null).map((r) => r.id), ['a']);
    assert.deepEqual(filterRows(rows, 'beta gamma', null), []);
  });

  test('a chip keeps only rows with that tag', () => {
    assert.deepEqual(filterRows(rows, '', 'replied').map((r) => r.id), ['b']);
    assert.deepEqual(filterRows(rows, '', 'nothing'), []);
  });

  test('status values match their spoken form', () => {
    const r = [{ id: 'x', cells: { s: 'no_response' } }];
    assert.equal(filterRows(r, 'no response', null).length, 1);
  });
});

describe('CSV', () => {
  test('quotes commas, quotes and newlines', () => {
    const csv = toCsv([{ key: 'v', label: 'Value' }], [
      { id: '1', cells: { v: 'a,b' } }, { id: '2', cells: { v: 'say "hi"' } }, { id: '3', cells: { v: 'two\nlines' } },
    ]);
    assert.equal(csv, 'Value\r\n"a,b"\r\n"say ""hi"""\r\n"two\nlines"');
  });

  test('neutralises formula injection but keeps negative numbers', () => {
    const csv = toCsv([{ key: 'v', label: 'V' }], [
      { id: '1', cells: { v: '=HYPERLINK("x")' } }, { id: '2', cells: { v: '-5' } }, { id: '3', cells: { v: '@SUM(A1)' } },
    ]);
    assert.equal(csv.split('\r\n')[1], `"'=HYPERLINK(""x"")"`);
    assert.equal(csv.split('\r\n')[2], '-5');
    assert.equal(csv.split('\r\n')[3], "'@SUM(A1)");
  });

  test('a column with a detail line exports both', () => {
    const csv = toCsv([{ key: 'name', label: 'Teacher', sub: 'email' }],
      [{ id: '1', cells: { name: 'R. Alvarez', email: 'r@x.org' } }]);
    assert.equal(csv, 'Teacher,Teacher (detail)\r\nR. Alvarez,r@x.org');
  });
});

describe('tones', () => {
  test('statuses get a consistent colour', () => {
    assert.equal(toneFor('replied'), 'green');
    assert.equal(toneFor('bounced'), 'red');
    assert.equal(toneFor('soft_bounce'), 'amber');
    assert.equal(toneFor('something new'), 'slate');
    assert.equal(toneFor(null), 'slate');
  });
});
