/**
 * The price zone of an airport (deep dive §5 "Price zones"; BUILD_PLAN §5
 * step 4). Pure: the host passes the airport's OurAirports codes from
 * airports.db; the tables are content (markets.ts), whose header gives the
 * order the rules are tried in.
 */
import { DEFAULT_PRICE_ZONE, ZONE_BY_CONTINENT, ZONE_BY_COUNTRY, ZONE_BY_ISO_REGION, type PriceZoneId } from '@smuggler/content';

/** The airports.db columns a price zone is decided by. */
export interface ZoneAirport {
  isoCountry: string;
  isoRegion: string;
  continent: string;
}

/** The airport's zone: its ISO region, else its country, else its continent, else International. */
export function priceZoneOf(airport: ZoneAirport): PriceZoneId {
  return (
    ZONE_BY_ISO_REGION[airport.isoRegion] ??
    ZONE_BY_COUNTRY[airport.isoCountry] ??
    ZONE_BY_CONTINENT[airport.continent] ??
    DEFAULT_PRICE_ZONE
  );
}
