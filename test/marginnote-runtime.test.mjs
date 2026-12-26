import test from 'node:test';
import assert from 'node:assert/strict';

test('browser SQLite bundle can write and reopen a MarginNote table', async () => {
  const previous = globalThis.process;
  try {
    globalThis.process = undefined;
    const SQL = await (await import('../src/vendor/sql-wasm-inline.js')).default();
    const db = new SQL.Database();
    db.run("CREATE TABLE ZBOOKNOTE (ZTITLE TEXT); INSERT INTO ZBOOKNOTE VALUES ('测试')");
    const bytes = db.export();
    db.close();
    const reopened = new SQL.Database(bytes);
    assert.deepEqual(reopened.exec('SELECT ZTITLE FROM ZBOOKNOTE')[0].values, [['测试']]);
    reopened.close();
  } finally {
    globalThis.process = previous;
  }
});
