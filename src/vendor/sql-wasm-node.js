import {createRequire} from 'node:module';

globalThis.require ??= createRequire(import.meta.url);

const {default: initSqlJs} = await import('./sql-wasm-inline.js');
export default initSqlJs;
