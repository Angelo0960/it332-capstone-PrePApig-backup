import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { createAiRequestGuard } from '../middlewares/aiRequestGuard.js';

const invoke = (guard, ownerId) => {
  const response = new EventEmitter();
  response.set = (name, value) => {
    response.headers ||= {};
    response.headers[name] = value;
  };
  response.status = (code) => {
    response.statusCode = code;
    return response;
  };
  response.json = (body) => {
    response.body = body;
    return response;
  };
  guard({ user: { id: ownerId } }, response, () => { response.allowed = true; });
  return response;
};

test('blocks concurrent and repeated requests per owner, isolates owners, then permits retry after cooldown', () => {
  let time = 1_000;
  const guard = createAiRequestGuard({ cooldownMs: 60_000, now: () => time });
  const first = invoke(guard, 'owner-a');
  assert.equal(first.allowed, true);

  const concurrent = invoke(guard, 'owner-a');
  assert.equal(concurrent.statusCode, 429);
  assert.equal(concurrent.body.errorCategory, 'request_in_progress');
  assert.equal(concurrent.headers['Retry-After'], '60');
  assert.equal(invoke(guard, 'owner-b').allowed, true);

  first.emit('finish');
  const repeated = invoke(guard, 'owner-a');
  assert.equal(repeated.statusCode, 429);
  assert.equal(repeated.body.errorCategory, 'quota_rpm');
  assert.equal(repeated.headers['Retry-After'], '60');
  time = 60_999;
  assert.equal(invoke(guard, 'owner-a').headers['Retry-After'], '1');
  time = 61_000;
  assert.equal(invoke(guard, 'owner-a').allowed, true);
});

test('connection close starts cooldown once and expired entries can be reclaimed', () => {
  let time = 0;
  const guard = createAiRequestGuard({ cooldownMs: 60_000, now: () => time });
  const first = invoke(guard, 'owner-a');
  first.emit('close');
  time = 50_000;
  first.emit('finish');
  assert.equal(invoke(guard, 'owner-a').statusCode, 429);
  time = 60_000;
  assert.equal(invoke(guard, 'owner-a').allowed, true);
});
