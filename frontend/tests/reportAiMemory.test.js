import test from 'node:test';
import assert from 'node:assert/strict';
import { readAnalysis, retainAnalysis, clearReportAiMemory, analysisIsOlder } from '../src/utils/reportAiMemory.js';
let token;
globalThis.localStorage = { getItem: () => token };
const login = id => { token = 'x.' + Buffer.from(JSON.stringify({id})).toString('base64url') + '.x'; };
test('retains last result across reads, ignores empty replacement, replaces on success', () => {
 login('a'); clearReportAiMemory(); const a = {_cacheKey:'one',analysis:'first'};
 assert.equal(readAnalysis('feed'),null); retainAnalysis('feed',a);
 assert.equal(readAnalysis('feed'),a); assert.equal(retainAnalysis('feed',null),a);
 assert.equal(readAnalysis('profit'),null); assert.equal(analysisIsOlder(a,'two'),true);
 const b = {_cacheKey:'two'}; retainAnalysis('feed',b); assert.equal(readAnalysis('feed'),b);
});
test('isolates accounts and clears on logout', () => {
 login('a'); retainAnalysis('profit',{analysis:'a'}); login('b'); assert.equal(readAnalysis('profit'),null);
 retainAnalysis('profit',{analysis:'b'}); clearReportAiMemory(); assert.equal(readAnalysis('profit'),null);
});
test('fresh module starts empty like browser reload', async () => {
 login('a'); retainAnalysis('expense',{analysis:'a'});
 const fresh = await import('../src/utils/reportAiMemory.js?fresh'); assert.equal(fresh.readAnalysis('expense'),null);
});
