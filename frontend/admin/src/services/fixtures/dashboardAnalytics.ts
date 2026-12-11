import { locationIdentityKey, placeClassificationOf } from "../../lib/locationPolicy";
import type { AnalyticsDestination, DashboardAnalytics, DashboardRange, DestinationType, Location, UserAccountType } from "../../types";
import { mulberry32 } from "./prng";

/**
 * Deterministic fixture for the dashboard's Top destinations, which only the local adapter serves.
 *
 * Every number derives from a seeded PRNG keyed by the absolute Manila calendar day, so
 * every teammate sees identical values on a given day. Real destination names come from
 * the fixture locations. All bucketing uses Asia/Manila (UTC+8, no DST).
 */

const SEED = 20260918;
const HISTORY_DAYS = 84; // 12 weeks, ending today
const TARGET_USERS = 600;
const FIRST_HOUR = 6;
const LAST_HOUR = 21;
const DAY_MS = 86_400_000;
const MANILA_OFFSET_MS = 8 * 3_600_000;

const WEEKDAY_FACTOR = [1.0, 1.05, 1.0, 0.95, 0.85, 0.18, 0.08]; // Mon..Sun
const HOUR_PEAKS: Array<[center: number, weight: number]> = [[7.5, 0.2], [10.5, 0.28], [13, 0.27], [16, 0.25]];
const INDOOR_TYPES: DestinationType[] = ["Room", "Laboratory", "Office", "Restroom"];
const INDOOR_TYPE_SHARE: Record<string, number> = { Room: 0.4, Laboratory: 0.25, Office: 0.2, Restroom: 0.15 };
const INDOOR_TRAFFIC_SHARE = 0.35;

const seededRandom = (dayNumber: number, salt = 0) => mulberry32((SEED ^ Math.imul(dayNumber, 2654435761) ^ salt) | 0);

const manilaDayNumber = (now: number) => Math.floor((now + MANILA_OFFSET_MS) / DAY_MS);
const dayToDate = (dayNumber: number) => new Date(dayNumber * DAY_MS).toISOString().slice(0, 10);
/** 0 = Monday .. 6 = Sunday. Epoch day 0 was a Thursday. */
const weekdayOf = (dayNumber: number) => (((dayNumber + 3) % 7) + 7) % 7;

type Destination = {
  id: string;
  name: string;
  context: string;
  type: DestinationType;
  weight: number;
  arrival: number;
};

type Day = {
  date: string;
  destSearches: number[];
  destVisits: number[];
};

type Model = { days: Day[]; destinations: Destination[] };

const buildDestinations = (locations: Location[]): Destination[] => {
  const rand = mulberry32(SEED);
  const active = locations.filter((location) => location.status === "Active");
  const seenNames = new Set<string>();
  const buildings = active
    .filter((location) => location.type === "Place")
    .filter((location) => (seenNames.has(location.name) ? false : (seenNames.add(location.name), true)))
    .map((location) => ({ location, order: rand() }))
    .sort((a, b) => a.order - b.order)
    .slice(0, 30)
    .map((entry) => entry.location);
  const indoor = active.filter((location) => (INDOOR_TYPES as string[]).includes(location.type));

  const zipf = buildings.map((_, index) => 1 / (index + 1) ** 0.85);
  const zipfTotal = zipf.reduce((sum, value) => sum + value, 0) || 1;
  const destinations: Destination[] = buildings.map((location, index) => ({
    id: locationIdentityKey(location),
    name: location.name,
    context: placeClassificationOf(location) ?? "Unclassified",
    type: "Building",
    weight: (1 - INDOOR_TRAFFIC_SHARE) * (zipf[index] / zipfTotal),
    arrival: 0.85 + (rand() - 0.5) * 0.12,
  }));
  for (const type of INDOOR_TYPES) {
    const group = indoor.filter((location) => location.type === type);
    group.forEach((location) =>
      destinations.push({
        id: locationIdentityKey(location),
        name: location.name,
        context: location.building ? `${type} · ${location.building}` : type,
        type,
        weight: (INDOOR_TRAFFIC_SHARE * INDOOR_TYPE_SHARE[type]) / group.length,
        arrival: 0.85 + (rand() - 0.5) * 0.12,
      }),
    );
  }
  // A few well-searched destinations that users often fail to reach.
  const byWeight = [...destinations].sort((a, b) => b.weight - a.weight);
  [1, 4, 9].forEach((rank, index) => {
    if (byWeight[rank]) byWeight[rank].arrival = [0.48, 0.52, 0.5][index];
  });
  return destinations;
};

const hourShares = (() => {
  const raw: number[] = Array(24).fill(0);
  for (let hour = FIRST_HOUR; hour <= LAST_HOUR; hour += 1) {
    const mid = hour + 0.5;
    raw[hour] = 0.02 + HOUR_PEAKS.reduce((sum, [center, weight]) => sum + weight * Math.exp(-((mid - center) ** 2) / (2 * 0.9 ** 2)), 0);
  }
  const total = raw.reduce((sum, value) => sum + value, 0);
  return raw.map((value) => value / total);
})();

/** Split `total` across `weights` with integer parts that sum to exactly `total`. */
const allocate = (total: number, weights: number[]) => {
  const sum = weights.reduce((acc, value) => acc + value, 0) || 1;
  const parts = weights.map((weight) => Math.floor((total * weight) / sum));
  let remainder = total - parts.reduce((acc, value) => acc + value, 0);
  const largest = weights.indexOf(Math.max(...weights));
  if (largest >= 0) parts[largest] += remainder;
  return parts;
};

const buildModel = (locations: Location[], todayNumber: number): Model => {
  const destinations = buildDestinations(locations);
  const firstDay = todayNumber - HISTORY_DAYS + 1;

  // Registrations first: user count on each day is derived from them.
  const registrations = Array.from({ length: HISTORY_DAYS }, (_, index) => {
    const dayNumber = firstDay + index;
    const rand = seededRandom(dayNumber, 1);
    const weekend = weekdayOf(dayNumber) >= 5 ? 0.4 : 1;
    const expected = (0.4 + 1.6 * Math.exp(-index / 14)) * weekend * (0.7 + 0.6 * rand());
    return { dayNumber, expected, rand };
  });
  const scale = 210 / registrations.reduce((sum, entry) => sum + entry.expected, 0);
  const regCounts = registrations.map(({ expected, rand }) => {
    const count = Math.round(expected * scale);
    const result: Record<UserAccountType, number> = { student: 0, teacher: 0, visitor: 0 };
    for (let i = 0; i < count; i += 1) {
      const roll = rand();
      result[roll < 0.84 ? "student" : roll < 0.92 ? "teacher" : "visitor"] += 1;
    }
    return result;
  });
  const registeredInWindow = regCounts.reduce((sum, entry) => sum + entry.student + entry.teacher + entry.visitor, 0);
  let users = TARGET_USERS - registeredInWindow;

  // Each day reseeds its generator, so a day's numbers depend only on its date and user count.
  const days: Day[] = registrations.map(({ dayNumber }, index) => {
    const reg = regCounts[index];
    users += reg.student + reg.teacher + reg.visitor;
    const rand = seededRandom(dayNumber, 2);
    const dayTotal = (users / 100) * 40 * WEEKDAY_FACTOR[weekdayOf(dayNumber)] * (0.85 + 0.3 * rand());
    let searches = 0;
    for (let hour = FIRST_HOUR; hour <= LAST_HOUR; hour += 1) searches += Math.round(dayTotal * hourShares[hour] * (0.82 + 0.36 * rand()));
    const destSearches = allocate(searches, destinations.map((destination) => destination.weight * (0.7 + 0.6 * rand())));
    const destVisits = destSearches.map((count, i) => Math.min(count, Math.round(count * destinations[i].arrival * (0.95 + 0.1 * rand()))));
    return { date: dayToDate(dayNumber), destSearches, destVisits };
  });
  return { days, destinations };
};

/** The first year with fixture activity, for the range selector. */
export const fixtureFirstAnalyticsYear = (now = Date.now()) => Number(dayToDate(manilaDayNumber(now) - HISTORY_DAYS + 1).slice(0, 4));

export function generateDashboardAnalytics(range: DashboardRange, locations: Location[], now = Date.now()): DashboardAnalytics {
  const { days, destinations } = buildModel(locations, manilaDayNumber(now));
  const length = range === "week" ? 7 : range === "month" ? 30 : days.length;
  const year = range.startsWith("year-") ? range.slice(5) : null;
  const current = year ? days.filter((day) => day.date.startsWith(year)) : days.slice(days.length - length);
  const sumBy = (selector: (day: Day) => number) => current.reduce((sum, day) => sum + selector(day), 0);

  const topDestinations: AnalyticsDestination[] = destinations
    .map((destination, index) => ({ destination, searches: sumBy((day) => day.destSearches[index]), visits: sumBy((day) => day.destVisits[index]) }))
    .filter((entry) => entry.searches > 0)
    .sort((a, b) => b.searches - a.searches)
    .slice(0, 8)
    .map(({ destination, searches, visits }, index) => ({
      rank: String(index + 1),
      locationId: destination.id,
      name: destination.name,
      context: destination.context,
      searches,
      visits,
    }));
  return { range, topDestinations };
}
