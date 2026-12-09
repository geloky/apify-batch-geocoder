// The Actor's work, apart from the Apify SDK so it can be tested with plain Node (test/geloky.test.mjs).
// It calls the Geloky API behind this Actor (modules/api/controllers/ApifyController.php in Geloky's code), which
// counts what each call looked up in the X-Geloky-Lookups header; the Actor charges that many "lookup" events.

export const API_BASE = 'https://geloky.com/api/apify';
/** items in one call, as the API takes them */
export const BATCH_LIMIT = 100;
/** the list in one call, URL-encoded: the request line must stay under the server's 8 KB */
export const MAX_LIST_CHARS = 6000;
/** a longer line is no address; the API reads 300 characters at most anyway */
export const MAX_ITEM_CHARS = 500;
/** items one run looks up for a user on Apify's free plan, as Geloky's own free plan */
export const FREE_PLAN_LIMIT = 100;
/** the pay-per-event event: one address or point looked up, one more with extra columns, one more for an address cleaned */
export const EVENT = 'lookup';
/** what Clean addresses adds to an address (growth plan #18, B1), as the API gives it */
export const CLEAN_FIELDS = ['clean_address', 'street', 'unit', 'city', 'state', 'zip', 'zip4', 'country', 'country_code', 'status', 'notes'];

const POINT = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

/** The input's list without blank lines, each item trimmed and cut to MAX_ITEM_CHARS. */
export function cleanList(list) {
    return (Array.isArray(list) ? list : [])
        .map((item) => String(item ?? '').trim().slice(0, MAX_ITEM_CHARS))
        .filter((item) => item !== '');
}

/** "latitude,longitude" as the API takes it, or null when the line isn't a point on Earth. */
export function normalizePoint(line) {
    const match = POINT.exec(String(line));
    if (!match) {
        return null;
    }
    const latitude = Number(match[1]);
    const longitude = Number(match[2]);
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
        return null;
    }
    return `${match[1]},${match[2]}`;
}

/** The items in calls of at most BATCH_LIMIT, each list under MAX_LIST_CHARS once URL-encoded. */
export function batches(items) {
    const calls = [];
    let call = [];
    for (const item of items) {
        const longer = [...call, item];
        if (call.length && (longer.length > BATCH_LIMIT || encodeURIComponent(JSON.stringify(longer)).length > MAX_LIST_CHARS)) {
            calls.push(call);
            call = [item];
        } else {
            call = longer;
        }
    }
    if (call.length) {
        calls.push(call);
    }
    return calls;
}

/** A call the API refused, or that could not be made: the run stops, and nothing is charged for it. */
export class GelokyError extends Error {}

/**
 * Looks one batch up.
 *
 * @param {object} o
 * @param {'address'|'point'} o.kind addresses to geocode, or points to reverse geocode
 * @param {string[]} o.items at most BATCH_LIMIT
 * @param {boolean} o.extraColumns time zone, and in the US county, census tract, block group and district
 * @param {boolean} [o.clean] addresses cleaned too (points never are)
 * @param {boolean} [o.demographics] US demographics: the Census figures of each place's block group
 * @param {string} o.secret the Actor's GELOKY_APIFY_SECRET
 * @returns {Promise<{answers: object[], lookups: number}>} one answer per item, in order, and what was counted
 */
export async function lookUp({ kind, items, extraColumns, clean = false, demographics = false, secret, fetchImpl = fetch, base = API_BASE, sleep = wait, tries = 4 }) {
    const [endpoint, param] = kind === 'point' ? ['reverse-geocode-batch', 'coordinates'] : ['geocode-batch', 'addresses'];
    const url = `${base}/${endpoint}?${param}=${encodeURIComponent(JSON.stringify(items))}&format=geloky${extraColumns ? '&fields=all' : ''}${clean && kind === 'address' ? '&clean=1' : ''}${demographics ? '&demographics=1' : ''}`;
    let problem = '';
    for (let attempt = 1; attempt <= tries; attempt++) {
        let response;
        try {
            response = await fetchImpl(url, { headers: { 'X-Geloky-Apify-Secret': secret, Accept: 'application/json' } });
        } catch (error) {
            problem = `Geloky could not be reached: ${error.message}`;
            response = null;
        }
        if (response && response.status === 403) {
            throw new GelokyError('Geloky refused the Actor\'s calls. Its secret is missing or wrong; please tell hello@geloky.com.');
        }
        if (response && response.ok) {
            const body = await response.json();
            if (!Array.isArray(body)) {
                throw new GelokyError(`Geloky answered: ${body && body.message ? body.message : JSON.stringify(body)}`);
            }
            return { answers: body, lookups: Number.parseInt(response.headers.get('x-geloky-lookups') ?? '0', 10) || 0 };
        }
        if (response) {
            problem = `Geloky answered HTTP ${response.status}.`;
        }
        if (attempt < tries) {
            await sleep(1000 * 3 ** (attempt - 1));
        }
    }
    throw new GelokyError(`${problem} Tried ${tries} times; nothing was charged for this batch.`);
}

/** One row of the output: what was asked, whether a place was found, and the answer. */
export function toRow(kind, input, answer) {
    const row = { input, kind, found: false, address: null, latitude: null, longitude: null };
    if (!answer || typeof answer !== 'object') {
        return row;
    }
    const blank = (value) => value === '' || value === null || value === undefined;
    Object.assign(row, answer);
    row.input = input;
    row.kind = kind;
    for (const key of ['address', 'latitude', 'longitude']) {
        if (blank(row[key])) {
            row[key] = null;
        }
    }
    for (const key of CLEAN_FIELDS) {
        if (key in row && blank(row[key])) {
            row[key] = null;
        }
    }
    row.found = row.latitude !== null && row.longitude !== null;
    return row;
}

/**
 * Clean addresses: marks each repeat with the input of the address it repeats, however it was typed, across the
 * whole run. The API looks 100 addresses up a call and gives the Actor the key repeats share (dup_key), which stays
 * out of the dataset; a key of '' or 'r:' never repeats.
 *
 * @param {object[]} rows toRow()'s rows of one call, changed in place
 * @param {Map<string, string>} seen each key's first input so far
 */
export function markRepeats(rows, seen) {
    for (const row of rows) {
        const key = typeof row.dup_key === 'string' ? row.dup_key : '';
        delete row.dup_key;
        row.duplicate_of = null;
        if (key === '' || key === 'r:') {
            continue;
        }
        if (seen.has(key)) {
            row.duplicate_of = seen.get(key);
        } else {
            seen.set(key, row.input);
        }
    }
}

/**
 * The whole run.
 *
 * @param {object} o
 * @param {object} o.input the Actor's input: addresses, points, extraColumns, cleanAddresses, demographics
 * @param {string} o.secret GELOKY_APIFY_SECRET
 * @param {boolean} o.freePlan the user is on Apify's free plan
 * @param {(count: number) => Promise<{eventChargeLimitReached: boolean}>} o.charge charges `count` lookups
 * @param {() => number} o.chargeableLookups how many more lookups the user's spending limit allows
 * @param {(rows: object[]) => Promise<void>} o.pushData
 * @param {{info: Function, warning: Function}} o.log
 * @returns {Promise<{rows: number, lookups: number, stopped: string}>}
 */
export async function run({ input, secret, freePlan, charge, chargeableLookups, pushData, log, fetchImpl = fetch, base = API_BASE, sleep = wait }) {
    const extraColumns = Boolean(input && input.extraColumns);
    const clean = Boolean(input && input.cleanAddresses);
    // US demographics count 1 more only for a place that gets figures (the API's X-Geloky-Lookups says how many)
    const demographics = Boolean(input && input.demographics);
    // the most an item can count: a placeholder cleaned counts nothing, so this never lets a run pass its limit
    const perItem = (kind) => 1 + (extraColumns ? 1 : 0) + (clean && kind === 'address' ? 1 : 0) + (demographics ? 1 : 0);
    const seen = new Map();
    let work = [
        ...cleanList(input && input.addresses).map((line) => ({ kind: 'address', input: line, query: line })),
        ...cleanList(input && input.points).map((line) => ({ kind: 'point', input: line, query: normalizePoint(line) })),
    ];
    if (!work.length) {
        throw new GelokyError('Add at least one address or point to the input.');
    }
    if (!secret) {
        throw new GelokyError('The Actor has no GELOKY_APIFY_SECRET; please tell hello@geloky.com.');
    }

    let stopped = '';
    if (freePlan && work.length > FREE_PLAN_LIMIT) {
        stopped = `Apify's free plan looks up ${FREE_PLAN_LIMIT} addresses or points a run; the first ${FREE_PLAN_LIMIT} were looked up. A paid Apify plan looks up the whole list.`;
        work = work.slice(0, FREE_PLAN_LIMIT);
    }

    // a point that isn't latitude,longitude is answered at once and costs nothing
    const bad = work.filter((item) => item.kind === 'point' && item.query === null);
    if (bad.length) {
        await pushData(bad.map((item) => ({ ...toRow('point', item.input, null), error: 'Not a point: write it as latitude,longitude, like 40.74838,-73.98485.' })));
        log.warning(`${bad.length} line(s) under Points were not latitude,longitude and were skipped, at no cost.`);
    }

    let rows = bad.length;
    let lookups = 0;
    for (const kind of ['address', 'point']) {
        const items = work.filter((item) => item.kind === kind && item.query !== null);
        for (const call of batches(items.map((item) => item.query))) {
            const affordable = Math.floor(chargeableLookups() / perItem(kind));
            if (affordable < 1) {
                stopped = 'The run reached the maximum cost you set for it; the rest was not looked up.';
                break;
            }
            const batch = call.slice(0, affordable);
            const { answers, lookups: counted } = await lookUp({ kind, items: batch, extraColumns, clean, demographics, secret, fetchImpl, base, sleep });
            const done = items.splice(0, batch.length);
            const pushed = done.map((item, i) => toRow(kind, item.input, answers[i]));
            if (clean && kind === 'address') {
                markRepeats(pushed, seen);
            }
            await pushData(pushed);
            rows += done.length;
            lookups += counted;
            if (counted > 0) {
                const charged = await charge(counted);
                if (charged && charged.eventChargeLimitReached) {
                    stopped = 'The run reached the maximum cost you set for it; the rest was not looked up.';
                    break;
                }
            }
            if (batch.length < call.length) {
                stopped = 'The run reached the maximum cost you set for it; the rest was not looked up.';
                break;
            }
            log.info(`Looked up ${rows} of ${work.length}.`);
        }
        if (stopped && !stopped.startsWith('Apify\'s free plan')) {
            break;
        }
    }
    if (stopped) {
        log.warning(stopped);
    }
    return { rows, lookups, stopped };
}

function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
