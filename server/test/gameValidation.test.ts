/**
 * Unit tests for the shared game-result input validation
 * (server/src/utils/gameValidation.ts) — audit round 7.
 *
 * The format check delegates to the canonical shared parser (string2long via
 * validateGameResult), so these tests pin what the client can actually store:
 * multi-digit ranks, W/L/D/S letters, optional double score, the 4-player
 * form, and the optional single trailing confirmed "_".
 */
import { describe, it, expect } from 'vitest';
import {
  isValidResultFormat,
  isValidGameResultInput,
  isValidPlayerRowShape,
  firstInvalidPlayerRow,
} from '../src/utils/gameValidation';

describe('isValidResultFormat', () => {
  it('accepts everything the client validator accepts', () => {
    for (const v of ['2W1', '12W13', '5D3', '2L1_', '12W13_', '12WD13', '1:2W3:4', '10:12WD13:14']) {
      expect(isValidResultFormat(v), v).toBe(true);
    }
  });

  it('rejects anything the client validator rejects', () => {
    for (const v of ['', '_', 'hello', '2X1', '3H4', '5S3', '5s3', 'W', '12 13', '12W13x', '12W13__', 'BYE', '1:2W1:1']) {
      expect(isValidResultFormat(v), v).toBe(false);
    }
  });
});

describe('isValidGameResultInput', () => {
  it('requires numeric playerRank/round and string result', () => {
    expect(isValidGameResultInput({ playerRank: 1, round: 2, result: '2W1' })).toBe(true);
    expect(isValidGameResultInput({ playerRank: 1, round: 2 })).toBe(false);
    expect(isValidGameResultInput({ playerRank: '1', round: 2, result: '2W1' })).toBe(false);
    expect(isValidGameResultInput(null)).toBe(false);
    expect(isValidGameResultInput('nope')).toBe(false);
  });
});

describe('isValidPlayerRowShape / firstInvalidPlayerRow', () => {
  const goodRow = {
    rank: 1,
    group: 'A',
    lastName: 'Doe',
    firstName: 'Jane',
    gameResults: ['2W1', null],
  };

  it('accepts a well-formed row (gameResults optional)', () => {
    expect(isValidPlayerRowShape(goodRow)).toBe(true);
    expect(isValidPlayerRowShape({ rank: 1, lastName: 'Doe', firstName: 'Jane' })).toBe(true);
  });

  it('rejects malformed rows', () => {
    expect(isValidPlayerRowShape({ ...goodRow, rank: 0 })).toBe(false);
    expect(isValidPlayerRowShape({ ...goodRow, rank: 1.5 })).toBe(false);
    expect(isValidPlayerRowShape({ ...goodRow, rank: '1' })).toBe(false);
    expect(isValidPlayerRowShape({ ...goodRow, firstName: 42 })).toBe(false);
    expect(isValidPlayerRowShape({ ...goodRow, gameResults: ['2W1', 7] })).toBe(false);
    expect(isValidPlayerRowShape(null)).toBe(false);
    expect(isValidPlayerRowShape('nope')).toBe(false);
  });

  it('caps gameResults at NUM_ROUNDS', () => {
    const tooLong = { ...goodRow, gameResults: Array.from({ length: 32 }, () => null) };
    expect(isValidPlayerRowShape(tooLong)).toBe(false);
  });

  it('firstInvalidPlayerRow returns the offending index, -1 when clean, 0 for non-arrays', () => {
    const rows = [goodRow, { ...goodRow, rank: 2 }, { ...goodRow, lastName: 99 }];
    expect(firstInvalidPlayerRow(rows)).toBe(2);
    expect(firstInvalidPlayerRow(rows.slice(0, 2))).toBe(-1);
    // Fail closed: a non-array never slips through to the writer
    expect(firstInvalidPlayerRow('nope')).toBe(0);
    expect(firstInvalidPlayerRow(null)).toBe(0);
  });
});
