# The land between the airports

The site carries the ground around HPN, 30 squares of a quarter of a degree. The route from HPN to the Pacific needs 754 more: what the wheels
feel, the colour, the woods and the roads, 3,000 files and about half a gigabyte (docs/country.md says what each file is). They are on a host of their own,
`https://gradsim-land.ivar.workers.dev/`, so that a release of the site never sends them again. An airplane asks only for the squares around it,
45 to 81 MB over a leg of the route.

`web/files.js` COUNTRY says what is where: `home` is the box of squares that comes with the site, `far` the address of the others, and
`web/country.js` landAt picks. The lists (index, pictures, airports) are always the site's own. If the far host is silent, HPN flies as it did,
and beyond it a flight waits for its ground and says so.

- `cells.json`: the squares, by row and column.
- `make.sh`: makes every file from its public source (USGS 3DEP and National Transportation Dataset, ESA WorldCover, Copernicus Sentinel-2; no key).
- `check.mjs`: is every file there, and is it what its name says? For a directory, or for the public address, where it also reads the two
  headers that matter: any page may read the file (`Access-Control-Allow-Origin: *`), and it keeps for a year (`immutable`; its name is its content).
- `build.mjs`, `cloudflare.config.ts`, `worker.js`, `_headers`: what Cloudflare is given. A Worker with static files: no data, no secret, no
  domain, no timer. Static files cost nothing to keep or to send (a Worker version holds up to 100,000 files of 25 MiB on a paid account).
- `.github/workflows/land.yml` makes the land on GitHub when one of these changes and keeps it two weeks. `land-online.yml` reads the public address.

## Sending it

From a computer that is signed in to Cloudflare (`cf`) and GitHub (`gh`), in a checkout of the commit whose "Make the land" run passed:

    npm ci --ignore-scripts
    run=$(gh run list --workflow land.yml --commit "$(git rev-parse HEAD)" --status success --json databaseId --jq '.[0].databaseId')
    work=$(mktemp -d) && gh run download "$run" --name gradsim-land --dir "$work" && tar -xf "$work/gradsim-land.tar" -C "$work"
    node land/check.mjs "$work/gradsim-land/.cloudflare/output/v1/workers/default/assets"        # 0 faults, or stop
    (cd "$work/gradsim-land" && CF_SEND_TELEMETRY=false "$OLDPWD/node_modules/.bin/cf" deploy --prebuilt)
    node land/check.mjs https://gradsim-land.ivar.workers.dev/                                    # 0 faults: it is there

More squares later: add them to `cells.json`, make the lists again, keep the old index in COUNTRY.before (a link to a flight of then goes on
over it to the bit), and send the whole set again; Cloudflare takes only the files it does not have.
