// node --test test/ : the Actor's work against a fake Geloky API, without the Apify SDK or the network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BATCH_LIMIT, FREE_PLAN_LIMIT, GelokyError, MAX_LIST_CHARS, batches, lookUp, markRepeats, normalizePoint, run, toRow } from '../src/geloky.js';

/** A placeholder as the API's cleaning knows it: never looked up, counts nothing. */
const PLACEHOLDERS = ['n/a', 'TBD'];

/**
 * A fake API: answers each item, counts lookups like ApifyController, and records the calls. With clean=1 an address
 * gets the clean fields and the key its repeats share: keys[item], else its letters and digits.
 */
function fakeApi({ status = [], notFound = [], keys = {} } = {}) {
    const calls = [];
    const fetchImpl = async (url, options) => {
        const parsed = new URL(url);
        const list = JSON.parse(parsed.searchParams.get(parsed.pathname.endsWith('reverse-geocode-batch') ? 'coordinates' : 'addresses'));
        const clean = parsed.searchParams.get('clean') === '1';
        calls.push({ url, list, secret: options.headers['X-Geloky-Apify-Secret'], extras: parsed.searchParams.get('fields') === 'all', clean });
        const code = status.length ? status.shift() : 200;
        if (code !== 200) {
            return { ok: false, status: code, headers: new Headers(), json: async () => ({}) };
        }
        const extras = parsed.searchParams.get('fields') === 'all';
        // US demographics: figures for an item whose text holds "US", a note for the others, 1 lookup more with figures
        const demographics = parsed.searchParams.get('demographics') === '1';
        calls[calls.length - 1].demographics = demographics;
        let lookups = 0;
        const answers = list.map((item) => {
            if (clean && PLACEHOLDERS.includes(item)) {
                return { address: '', latitude: '', longitude: '', clean_address: '', street: '', unit: '', city: '', status: 'Not found', notes: 'No address', dup_key: '', duplicate_of: null };
            }
            lookups += 1 + (extras ? 1 : 0) + (clean ? 1 : 0);
            const answer = notFound.includes(item)
                ? { address: '', latitude: '', longitude: '' }
                : { address: `Found: ${item}`, latitude: 1.5, longitude: 2.5, ...(extras ? { timezone: 'UTC', match_level: 'building' } : {}) };
            if (demographics && !notFound.includes(item)) {
                const us = item.includes('US');
                answer.demographics = us ? { area: 'block group', geoid: '530330047011', years: '2020-2024', population: 1188, income_median: 169646, from_tract: [] }
                    : { area: null, note: 'Outside the US' };
                lookups += us ? 1 : 0;
            }
            if (clean) {
                Object.assign(answer, { clean_address: `Clean ${item}`, street: `Street ${item}`, unit: '', city: 'Chicago', status: 'OK', notes: '',
                    dup_key: keys[item] ?? `a:${item.toLowerCase().replace(/[^a-z0-9]/g, '')}`, duplicate_of: 7 });
            }
            return answer;
        });
        return { ok: true, status: 200, headers: new Headers({ 'X-Geloky-Lookups': String(lookups) }), json: async () => answers };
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

test('US demographics: 1 lookup more for each place with figures, the object as the API gives it', async () => {
    const h = harness({ input: { addresses: ['A, US', 'B, Canada'], points: ['47.67,-122.38 US'.replace(' US', '')], demographics: true } });
    const result = await h.promise;
    assert.ok(h.api.calls.every((c) => c.demographics));
    assert.equal(result.lookups, 3 + 1, 'three places, one of them with figures');
    assert.deepEqual(h.charges.reduce((a, b) => a + b, 0), 4);
    const us = h.pushed.find((r) => r.input === 'A, US');
    assert.deepEqual([us.demographics.area, us.demographics.population], ['block group', 1188]);
    assert.deepEqual(h.pushed.find((r) => r.input === 'B, Canada').demographics, { area: null, note: 'Outside the US' });
});

test('US demographics: the spending limit counts the most a place can cost', async () => {
    const h = harness({ input: { addresses: ['A, US', 'B, US', 'C, US'], demographics: true }, limit: 4 });
    const result = await h.promise;
    assert.equal(result.rows, 2, 'two places at 2 lookups each fit a limit of 4');
    assert.match(result.stopped, /maximum cost/);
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

test('clean addresses: 2 lookups an address, placeholders free, the clean fields, points not cleaned', async () => {
    const h = harness({ input: { addresses: ['233 S Wacker Dr', 'n/a', '350 5th Ave'], points: ['1,2'], cleanAddresses: true } });
    const result = await h.promise;
    assert.deepEqual(h.charges, [4, 1]);
    assert.equal(result.lookups, 5);
    assert.ok(h.api.calls[0].clean);
    assert.equal(h.api.calls[1].clean, false, 'points are not cleaned');
    const wacker = h.pushed.find((r) => r.input === '233 S Wacker Dr');
    assert.deepEqual([wacker.clean_address, wacker.status, wacker.unit, wacker.duplicate_of], ['Clean 233 S Wacker Dr', 'OK', null, null]);
    assert.equal('dup_key' in wacker, false, 'the key stays out of the dataset');
    const placeholder = h.pushed.find((r) => r.input === 'n/a');
    assert.deepEqual([placeholder.found, placeholder.status, placeholder.notes, placeholder.clean_address], [false, 'Not found', 'No address', null]);
    assert.equal('clean_address' in h.pushed.find((r) => r.input === '1,2'), false);
});

test('clean addresses: repeats are marked across calls of 100, however they were typed', async () => {
    const addresses = Array.from({ length: 150 }, (_, i) => `${i} Main St`);
    addresses[3] = '233 S Wacker Dr';
    addresses[120] = '233 South Wacker Drive';
    addresses[121] = '233 S Wacker Dr';
    const h = harness({ input: { addresses, cleanAddresses: true }, api: fakeApi({ keys: { '233 South Wacker Drive': 'a:233swackerdr' } }) });
    await h.promise;
    assert.equal(h.api.calls.length, 2);
    assert.deepEqual(h.pushed.filter((r) => r.duplicate_of !== null).map((r) => [r.input, r.duplicate_of]),
        [['233 South Wacker Drive', '233 S Wacker Dr'], ['233 S Wacker Dr', '233 S Wacker Dr']]);
    assert.equal(h.pushed.find((r) => r.input === '5 Main St').duplicate_of, null, "the API's own index within a call is replaced");
});

test('clean addresses: a key of r: never repeats', () => {
    const rows = [{ input: 'Main St', dup_key: 'r:' }, { input: 'Main St', dup_key: 'r:' }, { input: 'x', dup_key: '' }];
    markRepeats(rows, new Map());
    assert.deepEqual(rows.map((r) => r.duplicate_of), [null, null, null]);
});

test('clean addresses with extra columns count 3 lookups, and the spending limit allows for it', async () => {
    const h = harness({ input: { addresses: ['A', 'B', 'C'], extraColumns: true, cleanAddresses: true }, limit: 7 });
    const result = await h.promise;
    assert.deepEqual(h.charges, [6]);
    assert.equal(result.rows, 2);
    assert.match(result.stopped, /maximum cost/);
});
