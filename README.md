# Geloky Batch Geocoder

Turn a list of addresses into latitude and longitude, anywhere in the world. Paste the addresses, run the Actor, and
download the results as a spreadsheet, CSV or JSON.

It also finds the address at a point: paste points as latitude,longitude under **Points**, and each gets the address
found there. And it cleans a messy address list: turn on **Clean addresses**, and each address comes back in one
spelling, split into street, city, state, ZIP code and country, with its repeats marked.

Made by [Geloky](https://geloky.com), the batch geocoder for spreadsheets.

## What you get

For each address:

- `address`: the address found, written out in full
- `latitude` and `longitude`
- `found`: `false` when nothing was found, with the other fields empty

For each point, the `address` found there, its `type` (address, street, area or place), its `distance` in meters
from the point, and the point's `plus_code`.

Turn on **Extra columns** to add:

- the `timezone`, `utc_offset` and `dst` (whether it uses daylight saving time), anywhere in the world
- in the US: the `county` and `county_fips`, the census `tract` and `block_group`, and the congressional `district`
- the `match_level` of each address

Turn on **Clean addresses** to get each address in one spelling too, anywhere in the world:

- `clean_address`: the whole address on one line, in the country's usual order
- `street`, `unit` (apartment, suite or floor), `city`, `state` (two letters in the US, Canada, Australia and Brazil),
  `zip` (filled in when missing, corrected when wrong), `zip4` (US buildings), `country` and `country_code`
- `status`: `OK`; `Check` when two places fit, only the street or the town was found, it matched a place name or the
  city changed; `Not found`
- `notes`: what changed, such as `ZIP code was 60607` or `City was san fransisco; ZIP code added`
- `duplicate_of`: for an address the run already had, however it was typed, that earlier address as you wrote it

It is cleaning and standardization from map data, not USPS CASS certification: it can't promise delivery or postal
discounts. Points aren't cleaned.

Turn on **US demographics** to add the US Census Bureau's figures for the neighbourhood of each US address or point, its
census block group (a few streets, usually 600 to 3,000 people), from the American Community Survey 5-year estimates.
They come in one `demographics` object:

- `area` (`block group`, or `tract` when only the tract is known), `geoid` and the survey `years`
- `population`, `households`, `persons_per_household`, `age_median`
- `income_median` and its margin of error `income_median_moe`, `income_100k_share` (% of households earning $100,000+)
- `home_value_median` and `home_value_median_moe`, `rent_median`, `homeowners_share`
- `college_share` (bachelor's degree or higher), `unemployment_rate`, `poverty_share`
- `from_tract`: the figures taken from the tract, where the block group has none

Outside the US, or for a place found only to its ZIP code or city, `area` is null and a `note` says why. The figures
describe a neighbourhood, never one household. The dataset's **US demographics** view shows them as columns.

## Input

```json
{
    "addresses": ["350 5th Ave, New York, NY 10118", "10 Downing Street, London"],
    "points": ["40.74838,-73.98485"],
    "extraColumns": true
}
```

With Clean addresses:

```json
{
    "addresses": ["233 s wacker dr chicago il 60607", "n/a", "233 South Wacker Drive, Chicago"],
    "cleanAddresses": true
}
```

## Output

One row per line of the input, in the dataset:

```json
{
    "input": "350 5th Ave, New York, NY 10118",
    "kind": "address",
    "found": true,
    "address": "350 5th Ave, New York, New York, 10118",
    "latitude": 40.748377,
    "longitude": -73.984854,
    "match_level": "building",
    "timezone": "America/New_York",
    "utc_offset": "-05:00",
    "dst": "yes",
    "county": "New York County",
    "county_fips": "36061",
    "tract": "36061007600",
    "block_group": "360610076001",
    "district": "NY-12"
}
```

And with Clean addresses, the third line above, a repeat of the first:

```json
{
    "input": "233 South Wacker Drive, Chicago",
    "kind": "address",
    "found": true,
    "address": "233 S Wacker Dr, Chicago, Illinois, 60606",
    "latitude": 41.878665905389,
    "longitude": -87.635874109173,
    "clean_address": "233 S Wacker Dr, Chicago, IL 60606",
    "street": "233 S Wacker Dr",
    "unit": null,
    "city": "Chicago",
    "state": "IL",
    "zip": "60606",
    "zip4": "60606-7147",
    "country": "United States",
    "country_code": "US",
    "status": "OK",
    "notes": "State added; ZIP code added",
    "duplicate_of": "233 s wacker dr chicago il 60607"
}
```

The dataset's **Clean addresses** view shows just these columns.

## Price

**$1.25 per 1,000 lookups**, and $0.00005 each time a run starts. Each address or point is one lookup; with Extra
columns it counts two. With Clean addresses an address counts two too, $2.50 per 1,000 addresses, and three with
Extra columns as well; empty lines and placeholders such as n/a count nothing. With US demographics, each address or
point that gets figures counts one more; the others count nothing more. A line under Points that isn't
latitude,longitude is skipped and costs nothing.

Set a maximum cost per run in Apify, and the run stops before it. On Apify's free plan, a run looks up the first 100
addresses or points.

## Tips

- Write each address on one line, with the city and country when you have them: `10 Downing Street, London` finds
  more than `10 Downing Street`.
- Points are latitude first: `40.74838,-73.98485`.
- AI agents can run this Actor as a tool through Apify's MCP server.

## More from Geloky

- Upload a whole Excel or CSV file at [geloky.com/geocoding](https://geloky.com/geocoding/) and see the results on a
  map, or clean a whole file at [geloky.com/geocoding/address-cleaning](https://geloky.com/geocoding/address-cleaning).
  With the free plan, 100 rows a day are free.
- The Geloky API and MCP server for your own code and AI assistants: [geloky.com/help-api](https://geloky.com/help-api).
- Geloky's other Actors: [Distance Calculator](https://apify.com/geloky/distance-calculator),
  [Distance Matrix](https://apify.com/geloky/distance-matrix),
  [Nearest Location Finder](https://apify.com/geloky/nearest-location-finder),
  [US ZIP Code, County & City Lookup](https://apify.com/geloky/us-zip-code-county-city-lookup) and
  [ZIP Codes Within Radius](https://apify.com/geloky/zip-codes-within-radius).
- Questions or a problem: [hello@geloky.com](mailto:hello@geloky.com).
