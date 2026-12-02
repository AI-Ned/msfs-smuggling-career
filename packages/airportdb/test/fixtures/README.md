# airportdb test fixtures

`airports-sample.csv`: the OurAirports `airports.csv` header plus 7 real rows
(public domain, https://ourairports.com/data/) covering every relevant `type`,
and 5 **synthetic** rows (ids 900001+, keyword "synthetic row") for edge cases:
quotes and commas in a field, a newline in a field, a missing latitude, an
out-of-range longitude and an empty ident.

`db/`: a **synthetic** OurAirports-shaped set for the airports.db pipeline
(every row is invented; keyword "synthetic row"; countries XA/XB/XC are
user-assigned ISO codes). `airports.csv` has 22 airports and `runways.csv` 21
runways, covering: a heliport, a balloonport, a closed field, a synthetic ident
with and without a GPS code, airports with no runways / only a closed runway /
a runway with no length, an empty ident, a missing latitude, a closed runway
next to an open one, paved + grass and land + water mixes, two seaplane bases
(one with a blank surface), a pair either side of the antimeridian, a pair
either side of the North Pole and a pair at 78°N. `load-db-fixture.ts` reads
them.
