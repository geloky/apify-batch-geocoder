// node --test test/ : the Actor's work against a fake Geloky API, without the Apify SDK or the network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BATCH_LIMIT, FREE_PLAN_LIMIT, GelokyError, MAX_LIST_CHARS, batches, lookUp, normalizePoint, run, toRow } from '../src/geloky.js';

/** A fake API: answers each item, counts lookups like ApifyController, and records the calls. */
function fakeApi({ status = [], notFound = [] } = {}) {
    const calls = [];
    const fetchImpl = async (url, options) => {
        const parsed = new URL(url);
        const list = JSON.parse(parsed.searchParams.get(parsed.pathname.endsWith('reverse-geocode-batch') ? 'coordinates' : 'addresses'));
        calls.push({ url, list, secret: options.headers['X-Geloky-Apify-Secret'], extras: parsed.searchParams.get('fields') === 'all' });
        const code = status.length ? status.shift() : 200;
        if (code !== 200) {
            return { ok: false, status: code, headers: new Headers(), json: async () => ({}) };
        }
        const extras = parsed.searchParams.get('fields') === 'all';
        const answers = list.map((item) => (notFound.includes(item)
            ? { address: '', latitude: '', longitude: '' }
            : { address: `Found: ${item}`, latitude: 1.5, longitude: 2.5, ...(extras ? { timezone: 'UTC', match_level: 'building' } : {}) }));
        return { ok: true, status: 200, headers: new Headers({ 'X-Geloky-Lookups': String(list.length * (extras ? 2 : 1)) }), json: async () => answers };
    };
    return { calls, fetchImpl };
}

function harness({ input, freePlan = false, limit = Infinity, api = fakeApi(), secret = 's3cret' }) {
    const pushed = [];
    const charges = [];
    let left = limit;
    const messages = [];
    const promise = run({
        input,
        secret,
        freePlan,
        charge: async (count) => {
            charges.push(count);
            left -= count;
            return { eventChargeLimitReached: left <= 0 };
        },
        chargeableLookups: () => left,
        pushData: async (rows) => { pushed.push(...rows); },
        log: { info: (m) => messages.push(m), warning: (m) => messages.push(m) },
        fetchImpl: api.fetchImpl,
        base: 'https://example.test/api/apify',
        sleep: async () => {},
    });
    return { promise, pushed, charges, messages, api };
}

test('batches: at most 100 items, and the encoded list stays under the limit', () => {
    const many = Array.from({ length: 250 }, (_, i) => `${i} Main St, Springfield`);
    const calls = batches(many);
    assert.deepEqual(calls.map((c) => c.length), [100, 100, 50]);
    const long = Array.from({ length: 100 }, (_, i) => `${i} ${'Long Address Line '.repeat(8)}`);
    for (const call of batches(long)) {
        assert.ok(call.length <= BATCH_LIMIT);
        assert.ok(encodeURIComponent(JSON.stringify(call)).length <= MAX_LIST_CHARS);
    }
    assert.equal(batches(long).flat().length, 100);
});

test('points: latitude,longitude only, on Earth', () => {
    assert.equal(normalizePoint(' 40.74838 , -73.98485 '), '40.74838,-73.98485');
    assert.equal(normalizePoint('91,0'), null);
    assert.equal(normalizePoint('10,181'), null);
    assert.equal(normalizePoint('Main St'), null);
});

test('a run geocodes addresses, reverse geocodes points and charges what the API counted', async () => {
    const h = harness({ input: { addresses: ['A street', '  ', 'B street'], points: ['1,2', 'not a point'] } });
    const result = await h.promise;
    assert.equal(result.rows, 4);
    assert.equal(result.lookups, 3);
    assert.deepEqual(h.charges, [2, 1]);
    assert.equal(h.api.calls.length, 2);
    assert.equal(h.api.calls[0].secret, 's3cret');
    const bad = h.pushed.find((r) => r.input === 'not a point');
    assert.equal(bad.found, false);
    assert.match(bad.error, /latitude,longitude/);
    assert.ok(h.pushed.find((r) => r.input === 'A street').found);
    assert.equal(h.pushed.find((r) => r.input === '1,2').kind, 'point');
});

test('extra columns count 2 lookups each', async () => {
    const h = harness({ input: { addresses: ['A', 'B', 'C'], extraColumns: true } });
    const result = await h.promise;
    assert.deepEqual(h.charges, [6]);
    assert.equal(result.lookups, 6);
    assert.ok(h.api.calls[0].extras);
    assert.equal(h.pushed[0].timezone, 'UTC');
});

test('the free plan looks up 100 a run', async () => {
    const h = harness({ input: { addresses: Array.from({ length: FREE_PLAN_LIMIT + 20 }, (_, i) => `addr ${i}`) }, freePlan: true });
    const result = await h.promise;
    assert.equal(result.rows, FREE_PLAN_LIMIT);
    assert.match(result.stopped, /free plan/);
});

test('the spending limit stops the run before it is passed', async () => {
    const h = harness({ input: { addresses: ['A', 'B', 'C'], extraColumns: true }, limit: 5 });
    const result = await h.promise;
    assert.deepEqual(h.charges, [4]);
    assert.equal(result.rows, 2);
    assert.match(result.stopped, /maximum cost/);
});

test('not found: found false and nulls', () => {
    const row = toRow('address', 'zzz', { address: '', latitude: '', longitude: '' });
    assert.deepEqual([row.found, row.address, row.latitude, row.longitude], [false, null, null, null]);
});

test('a refused secret stops the run with nothing charged', async () => {
    const h = harness({ input: { addresses: ['A'] }, api: fakeApi({ status: [403] }) });
    await assert.rejects(h.promise, GelokyError);
    assert.deepEqual(h.charges, []);
});

test('server errors are retried', async () => {
    const api = fakeApi({ status: [502, 500] });
    const { answers, lookups } = await lookUp({ kind: 'address', items: ['A'], extraColumns: false, secret: 's', fetchImpl: api.fetchImpl, base: 'https://example.test/api/apify', sleep: async () => {} });
    assert.equal(api.calls.length, 3);
    assert.equal(answers.length, 1);
    assert.equal(lookups, 1);
});

test('no input, or no secret, is a clear error', async () => {
    await assert.rejects(harness({ input: {} }).promise, /at least one address or point/);
    await assert.rejects(harness({ input: { addresses: ['A'] }, secret: '' }).promise, /GELOKY_APIFY_SECRET/);
});
