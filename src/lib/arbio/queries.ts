/**
 * What the agent's tools are allowed to read.
 *
 * Every lookup goes through here rather than touching `data.ts`, for one
 * reason: the dataset keeps secrets in the same objects as harmless facts. A
 * unit record carries the Wi-Fi password next to the floor number, and the
 * door code next to the check-in instructions. Returning a raw record would
 * put both in the model's context, and anything in context can be talked out
 * of the model by a determined guest.
 *
 * So the safe views here are allow-lists, not deny-lists: they name the fields
 * that may be seen. Secrets have their own function, used only by a gated
 * tool after a human has approved releasing them.
 *
 * Server only.
 */

import {
  type AccessCode,
  type CheckInStep,
  type Job,
  type OpsEmail,
  type ParkingInfo,
  type Person,
  type Property,
  type Reservation,
  type SmartLockDevice,
  type Unit,
  emails,
  jobs,
  knowledge,
  people,
  properties,
  reservations,
  smartLocks,
  snapshotNow,
  units,
} from "./data";
import { redactDeep, redactText } from "./redact";

/* -------------------------------------------------------------------------- */
/* Reservations                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Phone numbers arrive formatted ("+49 151 1234" or "0049 151 1234");
 * WhatsApp wa_ids are bare international digits ("491511234").
 */
function canonicalPhone(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "").replace(/^00/, "");
}

export interface ReservationView {
  reservationId: string;
  unitId: string;
  listingName?: string;
  guestName?: string;
  guestLanguage?: string;
  party?: Reservation["guest"] extends infer G
    ? G extends { composition?: infer C }
      ? C
      : never
    : never;
  arrivalDate?: string;
  departureDate?: string;
  checkInTime?: string;
  checkOutTime?: string;
  lifecycleState?: string;
  paymentState?: string;
  /** Relative to the dataset snapshot, not the wall clock. */
  stayStatus: "upcoming" | "in_progress" | "past" | "unknown";
}

function stayStatus(reservation: Reservation): ReservationView["stayStatus"] {
  const { arrivalDate, departureDate } = reservation;
  if (!arrivalDate || !departureDate) return "unknown";
  const today = snapshotNow().toISOString().slice(0, 10);
  if (today < arrivalDate) return "upcoming";
  if (today > departureDate) return "past";
  return "in_progress";
}

function toReservationView(reservation: Reservation): ReservationView {
  return {
    reservationId: reservation.resourceId,
    unitId: reservation.unitResourceId,
    listingName: reservation.listingName,
    guestName: reservation.guest?.fullName,
    guestLanguage: reservation.guest?.preferredLanguage,
    party: reservation.guest?.composition,
    arrivalDate: reservation.arrivalDate,
    departureDate: reservation.departureDate,
    checkInTime: reservation.checkInTime,
    checkOutTime: reservation.checkOutTime,
    lifecycleState: reservation.lifecycleState,
    paymentState: reservation.paymentState,
    stayStatus: stayStatus(reservation),
  };
}

export function getReservation(id: string): ReservationView | undefined {
  const match = reservations().find((r) => r.resourceId === id);
  return match && toReservationView(match);
}

/**
 * The booking behind a WhatsApp number.
 *
 * A guest may have stayed several times, so an in-progress stay wins, then the
 * next upcoming one, then the most recent past one. Returning the wrong stay
 * is worse than returning none: the agent would answer confidently about the
 * wrong flat.
 */
export function findReservationsByPhone(waId: string): ReservationView[] {
  const wanted = canonicalPhone(waId);
  if (wanted.length < 7) return [];

  const rank: Record<ReservationView["stayStatus"], number> = {
    in_progress: 0,
    upcoming: 1,
    past: 2,
    unknown: 3,
  };

  return reservations()
    .filter((r) => {
      const phone = canonicalPhone(r.guest?.phone);
      return phone.length >= 7 && phone === wanted;
    })
    .map(toReservationView)
    .sort(
      (a, b) =>
        rank[a.stayStatus] - rank[b.stayStatus] ||
        (b.arrivalDate ?? "").localeCompare(a.arrivalDate ?? ""),
    );
}

/* -------------------------------------------------------------------------- */
/* Units and properties                                                       */
/* -------------------------------------------------------------------------- */

export interface EquipmentView {
  name?: string;
  type?: string;
  location?: string | null;
  brand?: string | null;
  model?: string | null;
  status?: string | null;
  statusNote?: string | null;
  notes?: string | null;
}

export interface UnitView {
  unitId: string;
  name?: string;
  /** Street, postal code and city: enough to look something up nearby. */
  address?: string;
  description?: string;
  unitType?: string;
  floor?: number;
  areaSqm?: number;
  locationInBuilding?: string;
  maxOccupancy?: number;
  maxPetsAllowed?: number;
  facilities?: Record<string, string | null>;
  technical?: Record<string, string | null>;
  /** Inherited from unit -> building -> property -> city (closest wins). */
  houseRules?: unknown;
  /** Inherited. How to get in only appears once the space is booked. */
  parking?: ParkingInfo;
  /** Appliances and equipment with their current operational status. */
  equipmentAndAmenities: EquipmentView[];
  /** The network name only. The password is a secret, not a fact. */
  wifiSsid?: string;
  routerLocation?: string;
  /** How to get in (property gate -> building door -> flat door), with every code stripped out. */
  accessSteps: {
    name?: string;
    accessPoint?: string;
    method?: string;
    instructions?: string | null;
    /** Other ways through the same door, e.g. a handover out of hours. */
    otherMethods?: { method?: string; instructions?: string | null }[];
    note?: string | null;
  }[];
}

/**
 * Walks unit -> building -> property -> city, returning ancestors closest-first.
 *
 * The dataset stores fields per layer (README.md, "Inheritance"): a unit
 * inherits check-in steps, house rules, and parking from its building,
 * property, and city, with its own values winning.
 */
function ancestorsForUnit(unit: Unit): Property[] {
  if (!unit.parent) return [];
  const byPmsId = new Map(properties().map((p) => [p.pmsId, p]));
  const chain: Property[] = [];
  const seen = new Set<string>();
  let node: Property | undefined = byPmsId.get(unit.parent);
  while (node && !seen.has(node.resourceId)) {
    seen.add(node.resourceId);
    chain.push(node);
    node = node.parent ? byPmsId.get(node.parent) : undefined;
  }
  return chain;
}

/**
 * The address without its house number. It is what goes into a web search, and
 * a search for a café does not need to say which door the guest is behind.
 */
function addressOf(ancestors: Property[]): string | undefined {
  return (
    ancestors.find((a) => a.profile?.address?.publicAddress)?.profile?.address
      ?.publicAddress ?? undefined
  );
}

/** All check-in steps from city -> property -> building -> unit, ordered. */
function inheritedCheckInSteps(unit: Unit): CheckInStep[] {
  const layers = [
    ...ancestorsForUnit(unit).reverse(),
    unit,
  ];
  const combined: { layerIndex: number; step: CheckInStep }[] = [];
  layers.forEach((layer, layerIndex) => {
    for (const step of layer.accessInfo?.checkInSteps ?? []) {
      combined.push({ layerIndex, step });
    }
  });
  return combined
    .sort(
      (a, b) =>
        (a.step.order ?? 999) - (b.step.order ?? 999) ||
        a.layerIndex - b.layerIndex,
    )
    .map((entry) => entry.step);
}

/**
 * Whether this stay has paid for a parking space.
 *
 * HOW_WE_WORK.md §4: a guest who sees the access instructions before paying
 * can park without paying. An extra marked unpaid is not a booked space.
 */
function parkingBooked(reservationId: string | undefined): boolean {
  if (!reservationId) return false;
  const extras =
    reservations().find((r) => r.resourceId === reservationId)?.pricing
      ?.extras ?? [];
  return extras.some(
    (extra) =>
      /garage|parking/i.test(extra.name ?? "") && extra.status !== "unpaid",
  );
}

/** Street parking advice is free to give; a space of ours is not. */
function parkingView(
  parking: ParkingInfo | null | undefined,
  reservationId: string | undefined,
): ParkingInfo | undefined {
  if (!parking) return undefined;
  const open =
    !parking.numberOfSpaces ||
    parking.parkingIncluded === true ||
    parkingBooked(reservationId);
  return {
    instructions: open ? (parking.instructions ?? null) : null,
    numberOfSpaces: parking.numberOfSpaces ?? null,
    parkingIncluded: parking.parkingIncluded ?? null,
  };
}

export function getUnit(
  unitId: string,
  options: { reservationId?: string } = {},
): UnitView | undefined {
  const unit = units().find((u) => u.resourceId === unitId);
  if (!unit) return undefined;

  const ancestors = ancestorsForUnit(unit);
  const houseRules =
    unit.houseRules ??
    ancestors.find((ancestor) => ancestor.houseRules != null)?.houseRules;
  const parking =
    unit.accessInfo?.parking ??
    ancestors.find((ancestor) => ancestor.accessInfo?.parking != null)
      ?.accessInfo?.parking;

  return redactDeep<UnitView>({
    unitId: unit.resourceId,
    name: unit.profile?.name,
    address: addressOf(ancestors),
    description: unit.profile?.description,
    unitType: unit.profile?.unitType,
    floor: unit.profile?.floor,
    areaSqm: unit.profile?.area,
    locationInBuilding: unit.profile?.locationInBuilding,
    maxOccupancy: unit.maxOccupancy,
    maxPetsAllowed: unit.maxPetsAllowed,
    facilities: unit.profile?.facilities,
    technical: unit.profile?.technical,
    houseRules,
    parking: parkingView(parking, options.reservationId),
    equipmentAndAmenities: (unit.equipmentAndAmenities ?? [])
      .filter((item) => !item.suppressed)
      .map((item) => ({
        name: item.name,
        type: item.type,
        location: item.location ?? null,
        brand: item.brand ?? null,
        model: item.model ?? null,
        status: item.status ?? null,
        statusNote: item.statusNote ?? null,
        notes: item.notes ?? null,
      })),
    wifiSsid: unit.profile?.wifiDetails?.ssid,
    routerLocation: unit.profile?.wifiDetails?.routerLocation,
    accessSteps: inheritedCheckInSteps(unit).map((step) => ({
      name: step.name,
      accessPoint: step.accessPoint,
      method: step.accessMethods?.[0]?.type,
      instructions: step.accessMethods?.[0]?.instructions ?? null,
      otherMethods: (step.accessMethods ?? []).slice(1).map((other) => ({
        method: other.type,
        instructions: other.instructions ?? null,
      })),
      note: step.additionalInfo ?? null,
    })),
  });
}

export interface PropertyView {
  propertyId: string;
  address?: string;
  city?: string;
  country?: string;
  nearby?: unknown;
  houseRules?: unknown;
  operationalInfo?: unknown;
}

/** Walks unit -> building -> property. The dataset nests city/property/building. */
export function getPropertyForUnit(unitId: string): PropertyView | undefined {
  const unit = units().find((u) => u.resourceId === unitId);
  if (!unit) return undefined;

  const node = ancestorsForUnit(unit).find(
    (ancestor) => ancestor.layer === "property",
  );
  if (!node) return undefined;

  return redactDeep<PropertyView>({
    propertyId: node.resourceId,
    address: addressOf([node]),
    city: node.city,
    country: node.country,
    nearby: node.nearby,
    houseRules: node.houseRules,
    operationalInfo: node.operationalInfo,
  });
}

/* -------------------------------------------------------------------------- */
/* Knowledge                                                                  */
/* -------------------------------------------------------------------------- */

export interface KnowledgeHit {
  id: string;
  title?: string;
  tags?: string[];
  body?: string;
}

/**
 * A garage article without the lines that get a car through the gate.
 *
 * What is left — that the space has to be booked, what it costs, how high the
 * gate is — is what a guest who has not booked one may be told.
 */
function withoutGarageAccess(body: string | undefined): string | undefined {
  return body
    ?.split("\n")
    .filter(
      (line) => !/\b(entry|remote|space \d+|einfahrt|fernbedienung)\b/i.test(line),
    )
    .join("\n");
}

/**
 * Knowledge base search.
 *
 * Only `aiEligible` and published entries are ever returned — the dataset
 * marks which articles the business is willing to have an agent repeat, and
 * that flag is the whole point of it existing.
 *
 * When `unitId` is known, entries linked to a different unit/building/property/
 * city are excluded so the agent never quotes another building's manual. When
 * it is not, only city-wide and general entries are returned: somebody we
 * cannot place is not entitled to any one building's.
 */
export function searchKnowledge(
  query: string,
  limitOrOptions:
    | number
    | { unitId?: string; reservationId?: string; limit?: number } = 3,
): KnowledgeHit[] {
  const limit =
    typeof limitOrOptions === "number"
      ? limitOrOptions
      : (limitOrOptions.limit ?? 3);
  const unitId =
    typeof limitOrOptions === "number" ? undefined : limitOrOptions.unitId;
  const mayPark =
    typeof limitOrOptions !== "number" &&
    parkingBooked(limitOrOptions.reservationId);

  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((term) => term.length > 2);
  if (terms.length === 0) return [];

  const unit = unitId ? units().find((u) => u.resourceId === unitId) : undefined;
  const scopeIds = unit
    ? new Set([unit.resourceId, ...ancestorsForUnit(unit).map((a) => a.resourceId)])
    : undefined;

  return knowledge()
    .filter(
      (entry) => entry.aiEligible === true && entry.status === "published",
    )
    .filter((entry) => {
      if (!entry.links || entry.links.length === 0) return true;
      if (!scopeIds) {
        return entry.links.every(
          (link) => link.resourceType === "city" && link.linkMode !== "exclude",
        );
      }
      const excluded = entry.links.some(
        (link) =>
          link.linkMode === "exclude" &&
          link.resourceId !== undefined &&
          scopeIds.has(link.resourceId),
      );
      if (excluded) return false;
      const includes = entry.links.filter((link) => link.linkMode !== "exclude");
      if (includes.length === 0) return true;
      return includes.some(
        (link) => link.resourceId !== undefined && scopeIds.has(link.resourceId),
      );
    })
    .map((entry) => {
      const haystack = [
        entry.latestRevision?.title,
        entry.latestRevision?.summary,
        entry.latestRevision?.tags?.join(" "),
        entry.latestRevision?.bodyMarkdown,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      const termScore = terms.reduce(
        (total, term) => total + (haystack.includes(term) ? 1 : 0),
        0,
      );
      // Prefer narrower scope on ties: unit > property > city > global.
      const specificity =
        unit && entry.links?.some((l) => l.resourceId === unit.resourceId)
          ? 0.3
          : scopeIds &&
              entry.links?.some(
                (l) => l.resourceId !== undefined && scopeIds.has(l.resourceId),
              )
            ? 0.15
            : 0;
      return { entry, score: termScore > 0 ? termScore + specificity : 0 };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ entry }): KnowledgeHit => ({
      id: entry.resourceId,
      title: entry.latestRevision?.title,
      tags: entry.latestRevision?.tags,
      body:
        entry.latestRevision?.tags?.includes("parking") && !mayPark
          ? withoutGarageAccess(entry.latestRevision?.bodyMarkdown)
          : entry.latestRevision?.bodyMarkdown,
    }))
    .map((hit) => ({
      ...hit,
      title: hit.title && redactText(hit.title),
      body: hit.body && redactText(hit.body),
    }));
}

/* -------------------------------------------------------------------------- */
/* Jobs, locks, people                                                        */
/* -------------------------------------------------------------------------- */

export interface JobView {
  jobId: number;
  name?: string;
  department?: string;
  status?: string;
  scheduledDate?: string | null;
  scheduledTime?: string | null;
  finishedAt?: string | null;
  assignees?: string[];
  notes?: string | null;
}

function toJobView(job: Job): JobView {
  return {
    jobId: job.jobId,
    name: job.name && redactText(job.name, { contacts: true }),
    department: job.department,
    status: job.statusName ?? job.status,
    scheduledDate: job.scheduledDate,
    scheduledTime: job.scheduledTime,
    finishedAt: job.finishedAt,
    assignees: job.assignees,
    notes: job.notes && redactText(job.notes, { contacts: true }),
  };
}

/** Most recently scheduled first, so "what is planned" reads off the top. */
export function getJobsForUnit(unitId: string, limit = 10): JobView[] {
  return jobs()
    .filter((job) => job.unitResourceId === unitId)
    .sort((a, b) =>
      (b.scheduledDate ?? "").localeCompare(a.scheduledDate ?? ""),
    )
    .slice(0, limit)
    .map(toJobView);
}

/**
 * Whether HOW_WE_WORK.md §2 lets this guest in early without asking anyone.
 *
 * All of it has to hold: they arrive today, the guest before them leaves
 * today, that departure cleaning is closed, nothing else is still being
 * cleaned, and no repair is planned today. A finished cleaning on its own says
 * nothing about a guest who arrives next week.
 */
export function earlyCheckInReady(
  reservationId: string | undefined,
): { ready: true; finishedAt?: string | null } | { ready: false } {
  const reservation = reservations().find((r) => r.resourceId === reservationId);
  const today = snapshotNow().toISOString().slice(0, 10);
  if (
    !reservation ||
    reservation.arrivalDate !== today ||
    reservation.lifecycleState === "cancelled"
  ) {
    return { ready: false };
  }

  const finished = (job: Job) =>
    job.status?.toLowerCase() === "finished" || Boolean(job.finishedAt);
  const todays = jobs().filter(
    (job) =>
      job.unitResourceId === reservation.unitResourceId &&
      job.scheduledDate === today,
  );
  const cleanings = todays.filter((job) => job.department === "housekeeping");
  const departure = cleanings.find((job) =>
    reservations().some(
      (r) =>
        r.resourceId === job.reservationResourceId &&
        r.resourceId !== reservation.resourceId &&
        r.departureDate === today,
    ),
  );
  const repairPlanned = todays.some(
    (job) => job.department === "maintenance" && !finished(job),
  );

  return departure && cleanings.every(finished) && !repairPlanned
    ? { ready: true, finishedAt: departure.finishedAt }
    : { ready: false };
}

export interface LockView {
  lockId: string;
  name?: string;
  kind?: string;
  hasKeypad?: boolean;
  status?: string;
  batteryLevel?: number | null;
  lockState?: string | null;
  lastSeenAt?: string | null;
}

function toLockView(device: SmartLockDevice): LockView {
  return {
    lockId: device.resourceId,
    name: device.name,
    kind: device.deviceKind ?? device.type,
    hasKeypad: device.hasKeypad,
    status: device.status,
    batteryLevel: device.batteryLevel,
    lockState: device.lockState,
    lastSeenAt: device.lastSeenAt,
  };
}

/** Lock health for a flat and its building/gate doors: flat battery and "last seen" explain most lockouts. */
export function getLocksForUnit(unitId: string): LockView[] {
  const unit = units().find((u) => u.resourceId === unitId);
  if (!unit) return [];
  const ids = new Set(
    inheritedCheckInSteps(unit)
      .map((step) => step.lock?.smartLockResourceId)
      .filter((id): id is string => Boolean(id)),
  );
  return smartLocks()
    .devices.filter((device) => ids.has(device.resourceId))
    .map(toLockView);
}

/**
 * The actual door code for a booking.
 *
 * Secret. Only a gated tool calls this, and only after a human has approved
 * releasing it — see `docs/agent-design.md`. It is deliberately not part of
 * any "get the unit" view, so a code cannot end up in the model's context by
 * accident and be coaxed out later.
 */
export function getAccessCodesForReservation(
  reservationId: string,
): AccessCode[] {
  return smartLocks().accessCodes.filter(
    (code) => code.reservationResourceId === reservationId,
  );
}

/**
 * Secret: Wi-Fi network name and password for an apartment.
 *
 * Only called after a human approves `request_access_code` for `wifi_password`.
 */
export function getWifiCredentialsForUnit(
  unitId: string,
): { ssid: string; password: string } | undefined {
  const unit = units().find((u) => u.resourceId === unitId);
  const wifi = unit?.profile?.wifiDetails;
  if (!wifi?.ssid || !wifi?.password) return undefined;
  return { ssid: wifi.ssid, password: wifi.password };
}

/**
 * Secret: the keypad code shared by everyone in the building, where there is
 * one. Only called after a human approves `request_access_code`.
 */
export function getBuildingDoorCode(
  unitId: string,
):
  | { code: string; instructions?: string | null; note?: string | null }
  | undefined {
  const unit = units().find((u) => u.resourceId === unitId);
  if (!unit) return undefined;
  const step = inheritedCheckInSteps(unit).find(
    (candidate) =>
      candidate.accessPoint === "building_door" &&
      candidate.lock?.type === "keypad" &&
      candidate.lock.defaultCode,
  );
  if (!step?.lock?.defaultCode) return undefined;
  return {
    code: step.lock.defaultCode,
    instructions: step.accessMethods?.[0]?.instructions ?? null,
    note: step.lock.additionalInfo ?? null,
  };
}

/**
 * Secret: key box code (if stored on the unit or building check-in steps).
 *
 * Only called after a human approves `request_access_code` for `key_box_code`.
 */
export function getKeyBoxCodeForUnit(
  unitId: string,
): { code: string; instructions?: string | null } | undefined {
  const unit = units().find((u) => u.resourceId === unitId);
  if (!unit) return undefined;
  const step = inheritedCheckInSteps(unit).find(
    (candidate) =>
      candidate.lock?.defaultCode &&
      (candidate.lock.storageType === "keybox" ||
        candidate.accessMethods?.some((m) => m.type === "key_box")),
  );
  if (!step?.lock?.defaultCode) return undefined;
  return {
    code: step.lock.defaultCode,
    instructions: step.accessMethods?.[0]?.instructions ?? null,
  };
}

export interface PersonView {
  id: string;
  type?: string;
  name?: string;
  description?: string;
  availability?: unknown;
  /**
   * Which channels exist (e.g. "phone", "email"), without the values.
   * Raw phone numbers and emails stay out of the LLM context so a tenant
   * cannot extract staff, vendor, or owner contact details.
   */
  contactChannels: string[];
}

interface RawContact {
  type?: string;
  value?: string;
}

function toPersonView(person: Person): PersonView {
  const contacts = (person.contacts ?? []) as RawContact[];
  const contactChannels = [
    ...new Set(
      contacts
        .filter((contact) => Boolean(contact.type && contact.value))
        .map((contact) => contact.type as string),
    ),
  ];
  return {
    id: person._id,
    type: person.type,
    name: person.name,
    description: person.description,
    availability: person.attributes?.availability,
    contactChannels,
  };
}

function matchPeople(query: string, limit = 5): Person[] {
  const needle = query.toLowerCase();
  return people()
    .filter((person) => person.status === "active")
    .filter((person) =>
      [person.name, person.description, person.type]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(needle),
    )
    .slice(0, limit);
}

/** Teams, cleaners, technicians and owners, by free text (redacted for the agent). */
export function findPeople(query: string, limit = 5): PersonView[] {
  return matchPeople(query, limit).map(toPersonView);
}

/**
 * Direct contact value for a named team, vendor, or owner.
 *
 * Server-only: used to populate operator approval cards so staff can dial or
 * email without exposing raw contact details to the model.
 */
export function getPersonContact(
  query: string,
  channel: "phone" | "email",
): string | undefined {
  const person = matchPeople(query, 1)[0];
  const contacts = (person?.contacts ?? []) as RawContact[];
  return contacts.find((contact) => contact.type === channel)?.value;
}

/* -------------------------------------------------------------------------- */
/* Availability & replacement units                                           */
/* -------------------------------------------------------------------------- */

const INACTIVE_RESERVATION_STATES = new Set([
  "cancelled",
  "expired",
  "no_show",
]);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface AvailabilityCandidate {
  unitId: string;
  name?: string;
  unitType?: string;
  floor?: number;
  areaSqm?: number;
  maxOccupancy?: number;
  maxPetsAllowed?: number;
  locationInBuilding?: string;
  city?: string;
  relation: "same_building" | "same_property" | "same_city" | "other_city";
}

export interface AvailabilityResult {
  fromDate: string;
  toDate: string;
  currentUnit?: {
    unitId: string;
    name?: string;
    available: boolean;
    /** Number of overlapping active reservations (no guest PII). */
    overlappingBookings: number;
  };
  /** Available replacement units, ordered by HOW_WE_WORK.md §10 preference. */
  alternatives: AvailabilityCandidate[];
}

function unitAncestryIds(unit: Unit): {
  buildingId?: string;
  propertyId?: string;
  cityId?: string;
  cityName?: string;
} {
  const chain = ancestorsForUnit(unit);
  const building = chain.find((a) => a.layer === "building");
  const property = chain.find((a) => a.layer === "property");
  const city = chain.find((a) => a.layer === "city");
  return {
    buildingId: building?.resourceId ?? unit.parent,
    propertyId: property?.resourceId,
    cityId: city?.resourceId,
    cityName: city?.city ?? property?.city ?? property?.profile?.address?.city,
  };
}

function overlapsRange(
  reservation: Reservation,
  fromDate: string,
  toDate: string,
): boolean {
  if (
    reservation.lifecycleState &&
    INACTIVE_RESERVATION_STATES.has(reservation.lifecycleState)
  ) {
    return false;
  }
  const arrival = reservation.arrivalDate;
  const departure = reservation.departureDate;
  if (!arrival || !departure) return false;
  // Standard hotel/rental half-open interval [arrival, departure): a guest
  // checking out on `fromDate` does not block a guest arriving on `fromDate`.
  return arrival < toDate && departure > fromDate;
}

/**
 * Checks whether the guest's current apartment is free for a date range and
 * finds available replacement apartments ranked by proximity (same building ->
 * same property -> same city, per HOW_WE_WORK.md §10).
 *
 * Returns zero PII from other reservations and zero secrets from other units.
 */
export function checkAvailability(options: {
  fromDate: string;
  toDate: string;
  currentUnitId?: string;
  currentReservationId?: string;
  guests?: number;
  pets?: number;
  includeAlternatives?: boolean;
}): { ok: true; data: AvailabilityResult } | { ok: false; error: string } {
  const { fromDate, toDate, currentUnitId, currentReservationId } = options;
  if (!ISO_DATE.test(fromDate) || !ISO_DATE.test(toDate)) {
    return {
      ok: false,
      error: "fromDate and toDate must use YYYY-MM-DD format.",
    };
  }
  if (fromDate >= toDate) {
    return { ok: false, error: "toDate must be after fromDate." };
  }

  const activeReservations = reservations().filter(
    (r) =>
      r.resourceId !== currentReservationId &&
      overlapsRange(r, fromDate, toDate),
  );
  const conflictsByUnit = new Map<string, number>();
  for (const r of activeReservations) {
    conflictsByUnit.set(
      r.unitResourceId,
      (conflictsByUnit.get(r.unitResourceId) ?? 0) + 1,
    );
  }

  const allUnits = units();
  const currentUnit = currentUnitId
    ? allUnits.find((u) => u.resourceId === currentUnitId)
    : undefined;
  const currentAncestry = currentUnit
    ? unitAncestryIds(currentUnit)
    : undefined;

  const currentReservation = currentReservationId
    ? reservations().find((r) => r.resourceId === currentReservationId)
    : undefined;
  const requiredGuests =
    options.guests ??
    currentReservation?.guest?.composition?.numberOfGuests ??
    1;
  const requiredPets =
    options.pets ?? currentReservation?.guest?.composition?.pets ?? 0;

  const currentUnitStatus = currentUnit
    ? {
        unitId: currentUnit.resourceId,
        name: currentUnit.profile?.name,
        available: (conflictsByUnit.get(currentUnit.resourceId) ?? 0) === 0,
        overlappingBookings: conflictsByUnit.get(currentUnit.resourceId) ?? 0,
      }
    : undefined;

  const relationRank: Record<AvailabilityCandidate["relation"], number> = {
    same_building: 0,
    same_property: 1,
    same_city: 2,
    other_city: 3,
  };

  let alternatives: AvailabilityCandidate[] = [];
  if (options.includeAlternatives !== false) {
    alternatives = allUnits
      .filter((unit) => {
        if (currentUnit && unit.resourceId === currentUnit.resourceId) {
          return false;
        }
        if ((conflictsByUnit.get(unit.resourceId) ?? 0) > 0) return false;
        if (
          typeof unit.maxOccupancy === "number" &&
          unit.maxOccupancy < requiredGuests
        ) {
          return false;
        }
        if (requiredPets > 0 && (unit.maxPetsAllowed ?? 0) < requiredPets) {
          return false;
        }
        if (currentAncestry?.cityId) {
          const candAncestry = unitAncestryIds(unit);
          if (candAncestry.cityId !== currentAncestry.cityId) return false;
        }
        return true;
      })
      .map((unit): AvailabilityCandidate => {
        const cand = unitAncestryIds(unit);
        let relation: AvailabilityCandidate["relation"] = "other_city";
        if (
          currentAncestry?.buildingId &&
          cand.buildingId === currentAncestry.buildingId
        ) {
          relation = "same_building";
        } else if (
          currentAncestry?.propertyId &&
          cand.propertyId === currentAncestry.propertyId
        ) {
          relation = "same_property";
        } else if (
          currentAncestry?.cityId &&
          cand.cityId === currentAncestry.cityId
        ) {
          relation = "same_city";
        }
        return {
          unitId: unit.resourceId,
          name: unit.profile?.name,
          unitType: unit.profile?.unitType,
          floor: unit.profile?.floor,
          areaSqm: unit.profile?.area,
          maxOccupancy: unit.maxOccupancy,
          maxPetsAllowed: unit.maxPetsAllowed,
          locationInBuilding: unit.profile?.locationInBuilding,
          city: cand.cityName,
          relation,
        };
      })
      .sort((a, b) => {
        const byRelation = relationRank[a.relation] - relationRank[b.relation];
        if (byRelation !== 0) return byRelation;
        const aSameType =
          currentUnit?.profile?.unitType &&
          a.unitType === currentUnit.profile.unitType
            ? 0
            : 1;
        const bSameType =
          currentUnit?.profile?.unitType &&
          b.unitType === currentUnit.profile.unitType
            ? 0
            : 1;
        return aSameType - bSameType || (a.name ?? "").localeCompare(b.name ?? "");
      });
  }

  return {
    ok: true,
    data: {
      fromDate,
      toDate,
      ...(currentUnitStatus ? { currentUnit: currentUnitStatus } : {}),
      alternatives,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Ops mailbox (building management, vendors, owners)                         */
/* -------------------------------------------------------------------------- */

export interface OpsEmailView {
  id: string;
  receivedAt?: string;
  fromName?: string;
  subject?: string;
  /** Redacted body: email addresses and door/access codes are stripped. */
  body?: string;
  attachments?: string[];
  read?: boolean;
}

/**
 * Removes secrets that occasionally arrive in ops mail (such as building door
 * codes or raw staff/vendor email addresses) before the text enters LLM
 * context. The agent still sees *that* a code changed, never the code itself.
 */
function redactEmailText(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return text
    .replace(
      /(\b(?:code|türcode|pin|passwort|password)\b\s*[:=]?\s*)([0-9A-Za-z*#-]{4,})/gi,
      "$1[REDACTED — requires request_access_code approval]",
    )
    .replace(/\b\d{4,8}[#*]\b/g, "[REDACTED — requires request_access_code approval]")
    .replace(
      /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
      "[redacted-email]",
    );
}

function toOpsEmailView(email: OpsEmail): OpsEmailView {
  return {
    id: email.id,
    receivedAt: email.receivedAt,
    fromName: email.from?.name,
    subject: redactEmailText(email.subject),
    body: redactEmailText(email.body),
    attachments: email.attachments,
    read: email.read,
  };
}

function unitSearchKeywords(unitId: string): string[] {
  const unit = units().find((u) => u.resourceId === unitId);
  if (!unit) return [];
  const ancestors = ancestorsForUnit(unit);
  const raw = [
    unit.profile?.name,
    ...ancestors.map((a) => a.profile?.name),
    ...ancestors.map((a) => a.profile?.address?.street),
    ...ancestors.map((a) => a.city),
  ]
    .filter((v): v is string => Boolean(v))
    .join(" ")
    .toLowerCase();

  return [
    ...new Set(
      raw
        .split(/[^\p{L}\p{N}]+/u)
        .filter((token) => token.length > 3 && token !== "berlin" && token !== "wien"),
    ),
  ];
}

/**
 * Searches the shared ops mailbox (`emails.json`) for building notices,
 * vendor quotes, or owner messages relevant to a query and/or the guest's
 * apartment/building.
 */
export function searchOpsEmails(
  query?: string,
  options: { unitId?: string; limit?: number } = {},
): OpsEmailView[] {
  const limit = options.limit ?? 5;
  const queryTerms = (query ?? "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((term) => term.length > 2);
  const unitTerms = options.unitId ? unitSearchKeywords(options.unitId) : [];

  const all = emails();
  if (queryTerms.length === 0 && unitTerms.length === 0) {
    return all
      .slice()
      .sort((a, b) => (b.receivedAt ?? "").localeCompare(a.receivedAt ?? ""))
      .slice(0, limit)
      .map(toOpsEmailView);
  }

  return all
    .map((email) => {
      const haystack = [email.from?.name, email.subject, email.body]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      const queryHits = queryTerms.reduce(
        (sum, term) => sum + (haystack.includes(term) ? 2 : 0),
        0,
      );
      const unitHits = unitTerms.reduce(
        (sum, term) => sum + (haystack.includes(term) ? 1 : 0),
        0,
      );
      // If a query was given, require at least one query hit or strong unit match.
      const score = queryTerms.length > 0 ? (queryHits > 0 ? queryHits + unitHits : 0) : unitHits;
      return { email, score };
    })
    .filter(({ score }) => score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.email.receivedAt ?? "").localeCompare(a.email.receivedAt ?? ""),
    )
    .slice(0, limit)
    .map(({ email }) => toOpsEmailView(email));
}
