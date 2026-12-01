import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const sourceRoot = path.resolve('src');
const appCss = fs.readFileSync(path.join(sourceRoot, 'App.css'), 'utf8');
const feedSource = fs.readFileSync(path.join(sourceRoot, 'pages/FeedsInventoryScreen.jsx'), 'utf8');
const vaccinationSource = fs.readFileSync(path.join(sourceRoot, 'pages/VaccinationScreen.jsx'), 'utf8');

test('all feed and vaccination input modals scope label and submit text colors', () => {
  assert.equal((feedSource.match(/\bfeed-input-modal\b/g) || []).length, 3);
  assert.equal((vaccinationSource.match(/\bvaccination-input-modal\b/g) || []).length, 2);

  const labelRule = appCss.match(/\.dashboard-theme \.feed-input-modal label,[\s\S]*?\{([^}]+)\}/);
  assert.ok(labelRule, 'feed and vaccination labels should have an explicit shared color rule');
  assert.match(labelRule[1], /color:\s*#000000\s*!important/i);

  const submitRule = appCss.match(/\.dashboard-theme \.feed-input-modal \.input-modal-submit,[\s\S]*?\{([^}]+)\}/);
  assert.ok(submitRule, 'feed and vaccination submit buttons should override the responsive modal text color');
  assert.match(submitRule[1], /color:\s*#ffffff\s*!important/i);
});
