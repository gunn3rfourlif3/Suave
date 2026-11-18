import { rowsOf } from '../src/common/database/rows';

describe('rowsOf', () => {
  it('unwraps the [rows, count] pair TypeORM returns for UPDATE and DELETE', () => {
    expect(rowsOf([[{ id: 'a' }], 1])).toEqual([{ id: 'a' }]);
    expect(rowsOf([[], 0])).toEqual([]);
  });
  it('passes plain rows through, even two of them', () => {
    expect(rowsOf([{ id: 'a' }, { id: 'b' }])).toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(rowsOf([])).toEqual([]);
    expect(rowsOf(undefined)).toEqual([]);
  });
});
