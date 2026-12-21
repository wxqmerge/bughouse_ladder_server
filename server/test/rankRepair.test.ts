/**
 * Regression tests for the rank-0 repair in readLadderFile (server
 * dataService): rows with a missing/empty Rank column get sequential
 * positive ranks WITHOUT ever colliding with explicit ranks or with each
 * other. The old single pass assigned `nextRank` without advancing or
 * skipping it, so [3,0,4] produced a duplicate 4 and [0,0] produced two
 * 1s — duplicate ranks corrupt identity matching and trophy generation.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { readLadderFile } from '../src/services/dataService';

const HEADER = [
  'Group', 'Last Name', 'First Name', 'Rating', 'Rank', 'NRate', 'Grade',
  'Num Games', 'Attendance', 'Phone', 'Info', 'School', 'Room',
  ...Array(31).fill(''),
].join('\t');

// 13 identity fields + 31 empty round fields; rank column (fields[4]) is the arg.
function makeRow(rank: string, lastName: string): string {
  return ['A', lastName, 'Test', '1200', rank, '1200', '4', '0', '0', '', '', '', '',
    ...Array(31).fill('')].join('\t');
}

describe('readLadderFile rank-0 repair', () => {
  let testDir: string;

  beforeAll(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bughouse-rank0-'));
  });
  afterAll(() => {
    fs.rmSync(testDir, { recursive: true, force: true });
  });

  async function parseContent(rows: string[], name = 'ladder.tab'): Promise<number[]> {
    const file = path.join(testDir, name);
    fs.writeFileSync(file, [HEADER, ...rows].join('\n') + '\n', 'utf-8');
    const data = await readLadderFile(file);
    return data.players.map(p => p.rank);
  }

  it('assigns unique sequential ranks to consecutive rank-0 rows', async () => {
    // Old behavior: both rows got rank 1 (nextRank never advanced).
    const ranks = await parseContent([makeRow('', 'Zero1'), makeRow('', 'Zero2')]);
    expect(ranks).toEqual([1, 2]);
  });

  it('does not collide with a later explicit rank ([3,0,4] case)', async () => {
    // Old behavior: the rank-0 row was assigned 4 — a duplicate of the
    // explicit rank-4 row that followed.
    const ranks = await parseContent([
      makeRow('3', 'Three'),
      makeRow('', 'Zero'),
      makeRow('4', 'Four'),
    ]);
    expect(ranks).toEqual([3, 1, 4]);
    expect(new Set(ranks).size).toBe(3);
  });

  it('skips explicitly used ranks when filling gaps', async () => {
    const ranks = await parseContent([
      makeRow('', 'Zero1'),
      makeRow('2', 'Two'),
      makeRow('', 'Zero2'),
    ]);
    // Zero1 -> 1 (unused); Zero2 -> 3 (2 is explicitly used)
    expect(ranks).toEqual([1, 2, 3]);
    expect(new Set(ranks).size).toBe(3);
  });

  it('leaves explicit ranks untouched', async () => {
    const ranks = await parseContent([makeRow('7', 'Seven'), makeRow('2', 'Two')]);
    expect(ranks).toEqual([7, 2]);
  });
});