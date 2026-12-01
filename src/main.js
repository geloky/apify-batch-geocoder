import { Actor, log } from 'apify';
import { EVENT, GelokyError, run } from './geloky.js';

await Actor.init();

try {
    const input = (await Actor.getInput()) ?? {};
    const env = Actor.getEnv();
    const paying = env.userIsPaying === true || process.env.APIFY_USER_IS_PAYING === '1';
    const charging = Actor.getChargingManager();

    const result = await run({
        input,
        secret: process.env.GELOKY_APIFY_SECRET ?? '',
        // Apify doesn't pay for what its free-plan users run, so they get Geloky's free allowance
        freePlan: Actor.isAtHome() && !paying,
        charge: (count) => Actor.charge({ eventName: EVENT, count }),
        chargeableLookups: () => {
            const left = Number(charging.calculateMaxEventChargeCountWithinLimit(EVENT));
            return Number.isNaN(left) ? Infinity : left;
        },
        pushData: (rows) => Actor.pushData(rows),
        log,
    });

    await Actor.setStatusMessage(result.stopped || `Done: ${result.rows} rows, ${result.lookups} lookups.`, { isStatusMessageTerminal: true });
    await Actor.exit();
} catch (error) {
    if (!(error instanceof GelokyError)) {
        throw error;
    }
    // a problem the Actor explains: its own words as the run's status, not Apify's "uncaught exception"
    await Actor.fail(error.message);
}
