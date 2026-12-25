// Entry of the spreadsheet worker thread (see workbooks.ts). Worker threads do not inherit tsx's
// TypeScript loader from the main thread, so register it here, then load the real worker.
import { register } from 'tsx/esm/api';

register();
await import('./sheetWorker.ts');
