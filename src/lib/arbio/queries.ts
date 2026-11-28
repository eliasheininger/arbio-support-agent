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
  type Job,
  type Person,
  type Property,
  type Reservation,
  type SmartLockDevice,
  jobs,
  knowledge,
  people,
  properties,
  reservations,
  smartLocks,
  snapshotNow,
  units,
} from "./data";

/* -------------------------------------------------------------------------- */
/* Reservations                                                               */
/* -------------------------------------------------------------------------- */

/** Phone numbers arrive formatted ("+49 151 1234"); wa_ids are bare digits. */
function digits(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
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
  const wanted = digits(waId);
  if (wanted.length < 6) return [];

  const rank: Record<ReservationView["stayStatus"], number> = {
    in_progress: 0,
    upcoming: 1,
    past: 2,
    unknown: 3,
  };

  return reservations()
    .filter((r) => {
      const phone = digits(r.guest?.phone);
      return (
        phone.length >= 6 &&
        (phone === wanted || phone.endsWith(wanted) || wanted.endsWith(phone))
      );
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

export interface UnitView {
  unitId: string;
  name?: string;
  description?: string;
  unitType?: string;
  floor?: number;
  areaSqm?: number;
  locationInBuilding?: string;
  maxOccupancy?: number;
  maxPetsAllowed?: number;
  facilities?: Record<string, string | null>;
  technical?: Record<string, string | null>;
  /** The network name only. The password is a secret, not a fact. */
  wifiSsid?: string;
  routerLocation?: string;
  /** How to get in, with every code stripped out. */
  accessSteps: {
    name?: string;
    accessPoint?: string;
    method?: string;
    instructions?: string | null;
    note?: string | null;
  }[];
}

export function getUnit(unitId: string): UnitView | undefined {
  const unit = units().find((u) => u.resourceId === unitId);
  if (!unit) return undefined;

  return {
    unitId: unit.resourceId,
    name: unit.profile?.name,
    description: unit.profile?.description,
    unitType: unit.profile?.unitType,
    floor: unit.profile?.floor,
    areaSqm: unit.profile?.area,
    locationInBuilding: unit.profile?.locationInBuilding,
    maxOccupancy: unit.maxOccupancy,
    maxPetsAllowed: unit.maxPetsAllowed,
    facilities: unit.profile?.facilities,
    technical: unit.profile?.technical,
    wifiSsid: unit.profile?.wifiDetails?.ssid,
    routerLocation: unit.profile?.wifiDetails?.routerLocation,
    accessSteps: (unit.accessInfo?.checkInSteps ?? [])
      .slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((step) => ({
        name: step.name,
        accessPoint: step.accessPoint,
        method: step.accessMethods?.[0]?.type,
        instructions: step.accessMethods?.[0]?.instructions ?? null,
        note: step.additionalInfo ?? null,
      })),
  };
}

export interface PropertyView {
  propertyId: string;
  city?: string;
  country?: string;
  nearby?: unknown;
  operationalInfo?: unknown;
}

/** Walks unit -> building -> property. The dataset nests city/property/building. */
export function getPropertyForUnit(unitId: string): PropertyView | undefined {
  const unit = units().find((u) => u.resourceId === unitId);
  if (!unit?.parent) return undefined;

  const byPmsId = new Map(properties().map((p) => [p.pmsId, p]));
  let node: Property | undefined = byPmsId.get(unit.parent);

  // Climb until the ancestor that is a property rather than a building or city.
  while (node) {
    const layer = (node as Property & { layer?: string }).layer;
    if (layer === "property") break;
    const parent = (node as Property & { parent?: string }).parent;
    node = parent ? byPmsId.get(parent) : undefined;
  }
  if (!node) return undefined;

  return {
    propertyId: node.resourceId,
    city: node.city,
    country: node.country,
    nearby: node.nearby,
    operationalInfo: node.operationalInfo,
  };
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
 * Knowledge base search.
 *
 * Only `aiEligible` and published entries are ever returned — the dataset
 * marks which articles the business is willing to have an agent repeat, and
 * that flag is the whole point of it existing.
 *
 * Scoring is deliberately dumb word overlap. A hackathon does not need
 * embeddings to find "wifi" in eighteen articles.
 */
export function searchKnowledge(query: string, limit = 3): KnowledgeHit[] {
  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((term) => term.length > 2);
  if (terms.length === 0) return [];

  return knowledge()
    .filter(
      (entry) => entry.aiEligible === true && entry.status === "published",
    )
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
      const score = terms.reduce(
        (total, term) => total + (haystack.includes(term) ? 1 : 0),
        0,
      );
      return { entry, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ entry }): KnowledgeHit => ({
      id: entry.resourceId,
      title: entry.latestRevision?.title,
      tags: entry.latestRevision?.tags,
      body: entry.latestRevision?.bodyMarkdown,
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
    name: job.name,
    department: job.department,
    status: job.statusName ?? job.status,
    scheduledDate: job.scheduledDate,
    scheduledTime: job.scheduledTime,
    finishedAt: job.finishedAt,
    assignees: job.assignees,
    notes: job.notes,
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

/** Lock health for a flat: flat battery and "last seen" explain most lockouts. */
export function getLocksForUnit(unitId: string): LockView[] {
  const unit = units().find((u) => u.resourceId === unitId);
  const ids = new Set(
    (unit?.accessInfo?.checkInSteps ?? [])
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

export interface PersonView {
  id: string;
  type?: string;
  name?: string;
  description?: string;
  availability?: unknown;
  contacts?: unknown[];
}

function toPersonView(person: Person): PersonView {
  return {
    id: person._id,
    type: person.type,
    name: person.name,
    description: person.description,
    availability: person.attributes?.availability,
    contacts: person.contacts,
  };
}

/** Teams, cleaners, technicians and owners, by free text. */
export function findPeople(query: string, limit = 5): PersonView[] {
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
    .slice(0, limit)
    .map(toPersonView);
}
