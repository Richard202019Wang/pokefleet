import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCoordPoints, coordinateInputError } from '../extension/popup/coordinate_routes.js';
import { locateCollectorError } from '../extension/lib/plan_checks.js';

test('route input preserves ordered, named stations including zero and boundary coordinates', () => {
  const result = parseCoordPoints('# 第一段\r\n0，0，中点\r\n\n-90\t180\tSouth\n90,-180\n0,0,再次访问');
  assert.deepEqual(result.points, [
    { lat: 0, lon: 0, name: '中点' }, { lat: -90, lon: 180, name: 'South' },
    { lat: 90, lon: -180, name: '' }, { lat: 0, lon: 0, name: '再次访问' }
  ]);
  assert.equal(coordinateInputError(result), '');
});

test('a partially invalid itinerary reports physical line numbers, including missing coordinate fields', () => {
  const result = parseCoordPoints('\n# 行号\n1,\n,2\n91,0\n0,-181\n1,2\n3');
  assert.deepEqual(result.bad, [3, 4, 5, 6, 8]);
  assert.match(coordinateInputError(result), /3、4、5、6、8/);
  assert.ok(coordinateInputError(parseCoordPoints('# empty')));
});

test('coordinate diagnostics open the correct formation control', () => {
  for (const [message, field] of [['坐标并发账号数请填大于 0 的整数', 'concurrency'],
    ['坐标停留时间请填 0.1 到 600 秒', 'dwell'], ['坐标第 4 行无效', 'points']]) {
    const issue = locateCollectorError(Error(message));
    assert.equal(issue.step, 'formation');
    assert.equal(issue.field, 'fleet-coord-' + field);
  }
});
