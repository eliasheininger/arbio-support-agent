/**
 * The Arbio reference dataset, loaded from disk.
 *
 * Server only — it reads the filesystem and holds secrets (Wi-Fi passwords,
 * door codes) that must never reach the browser. Nothing here is exported to
 * a client component; tools call `queries.ts`, which redacts.
 *
 * Files are read once and cached for the life of the process. The dataset is
 * a fixed snapshot, so there is nothing to invalidate.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

const DIRECTORY = path.join(process.cwd(), "data", "arbio");

const cache = new Map<string, unknown>();

function load<T>(file: string): T {
  const cached = cache.get(file);
  if (cached !== undefined) return cached as T;
  const parsed = JSON.parse(
    readFileSync(path.join(DIRECTORY, `${file}.json`), "utf8"),
  ) as T;
  cache.set(file, parsed);
  return parsed;
}

/* -------------------------------------------------------------------------- */
/* Shapes — only the fields the tools actually read. The dataset carries more. */
/* -------------------------------------------------------------------------- */

export interface Meta {
  snapshotAt: string;
  timezone: string;
}

export interface Property {
  resourceId: string;
  pmsId: string;
  layer?: string;
  parent?: string | null;
  city?: string;
  country?: string;
  profile?: {
    name?: string;
    address?: {
      city?: string;
      street?: string;
      fullAddress?: string;
      publicAddress?: string | null;
    } | null;
  } | null;
  nearby?: unknown;
  houseRules?: unknown;
  accessInfo?: {
    parking?: ParkingInfo | null;
    checkInSteps?: CheckInStep[];
  } | null;
  operationalInfo?: unknown;
}

export interface ParkingInfo {
  instructions?: string | null;
  numberOfSpaces?: number | null;
  parkingIncluded?: boolean | null;
}

export interface AccessMethod {
  type?: string;
  instructions?: string | null;
}

export interface CheckInStep {
  order?: number;
  name?: string;
  accessPoint?: string;
  accessMethods?: AccessMethod[];
  lock?: {
    type?: string;
    smartLockResourceId?: string | null;
    defaultCode?: string | null;
    storageType?: string | null;
    additionalInfo?: string | null;
  } | null;
  additionalInfo?: string | null;
}

export interface EquipmentItem {
  resourceId?: string;
  type?: string;
  name?: string;
  description?: string | null;
  location?: string | null;
  brand?: string | null;
  model?: string | null;
  status?: string | null;
  statusNote?: string | null;
  notes?: string | null;
  suppressed?: boolean;
}

export interface Unit {
  resourceId: string;
  idReference?: string;
  parent?: string;
  maxOccupancy?: number;
  maxPetsAllowed?: number;
  minNights?: number;
  maxNights?: number;
  profile?: {
    name?: string;
    headline?: string;
    description?: string;
    unitType?: string;
    floor?: number;
    area?: number;
    locationInBuilding?: string;
    beds?: unknown;
    facilities?: Record<string, string | null>;
    technical?: Record<string, string | null>;
    wifiDetails?: {
      ssid?: string;
      password?: string;
      routerLocation?: string;
      instructions?: string | null;
    } | null;
  };
  houseRules?: unknown;
  equipmentAndAmenities?: EquipmentItem[];
  accessInfo?: {
    parking?: ParkingInfo | null;
    checkInSteps?: CheckInStep[];
  } | null;
  pointOfContacts?: unknown;
  operationalInfo?: unknown;
}

export interface Reservation {
  resourceId: string;
  externalId?: string;
  channelReservationId?: string;
  unitResourceId: string;
  listingName?: string;
  lifecycleState?: string;
  paymentState?: string;
  arrivalDate?: string;
  departureDate?: string;
  checkInTime?: string;
  checkOutTime?: string;
  totalPrice?: number;
  totalPaid?: number;
  pricing?: { extras?: { name?: string; status?: string }[] };
  guest?: {
    firstName?: string;
    lastName?: string;
    fullName?: string;
    email?: string;
    phone?: string | null;
    preferredLanguage?: string;
    composition?: {
      numberOfGuests?: number;
      adults?: number;
      children?: number;
      infants?: number;
      pets?: number;
    };
  };
}

export interface KnowledgeLink {
  resourceType?: string;
  resourceId?: string;
  linkMode?: string;
}

export interface KnowledgeEntry {
  resourceId: string;
  status?: string;
  aiEligible?: boolean;
  links?: KnowledgeLink[];
  latestRevision?: {
    title?: string;
    summary?: string | null;
    tags?: string[];
    bodyMarkdown?: string;
  };
}

export interface Job {
  jobId: number;
  unitResourceId?: string | null;
  reservationResourceId?: string | null;
  name?: string;
  department?: string;
  status?: string;
  statusName?: string;
  scheduledDate?: string | null;
  scheduledTime?: string | null;
  finishedAt?: string | null;
  assignees?: string[];
  notes?: string | null;
}

export interface SmartLockDevice {
  resourceId: string;
  name?: string;
  type?: string;
  deviceKind?: string;
  hasKeypad?: boolean;
  status?: string;
  batteryLevel?: number | null;
  lockState?: string | null;
  lastSeenAt?: string | null;
}

export interface AccessCode {
  resourceId: string;
  smartLockResourceId?: string;
  reservationResourceId?: string | null;
  code?: string;
  validFrom?: string | null;
  validUntil?: string | null;
  status?: string;
}

export interface Person {
  _id: string;
  type?: string;
  name?: string;
  description?: string;
  attributes?: Record<string, unknown>;
  contacts?: unknown[];
  status?: string;
}

export interface OpsEmail {
  id: string;
  receivedAt?: string;
  from?: {
    name?: string;
    email?: string;
  };
  to?: string[];
  cc?: string[];
  subject?: string;
  body?: string;
  attachments?: string[];
  read?: boolean;
  mailbox?: string;
}

/* -------------------------------------------------------------------------- */

export const meta = (): Meta => load<Meta>("_meta");
export const properties = (): Property[] => load<Property[]>("properties");
export const units = (): Unit[] => load<Unit[]>("units");
export const reservations = (): Reservation[] =>
  load<Reservation[]>("reservations");
export const knowledge = (): KnowledgeEntry[] =>
  load<KnowledgeEntry[]>("knowledge");
interface StoredThread {
  reservationResourceId?: string | null;
  messages?: { body?: string; sentBy?: string }[];
}

/**
 * The automatic messages sent for one reservation, oldest first.
 *
 * These carry door codes and Wi-Fi passwords. Only the release of an approved
 * access request may read them; no tool does.
 */
export const guideMessages = (reservationId: string): string[] =>
  load<StoredThread[]>("conversations")
    .filter((thread) => thread.reservationResourceId === reservationId)
    .flatMap((thread) => thread.messages ?? [])
    .filter((message) => message.sentBy === "Arbio (automatic message)")
    .map((message) => message.body ?? "");

export const jobs = (): Job[] => load<Job[]>("cleaning_and_repairs");
export const people = (): Person[] => load<Person[]>("people");
export const emails = (): OpsEmail[] => load<OpsEmail[]>("emails");

export const smartLocks = (): {
  devices: SmartLockDevice[];
  accessCodes: AccessCode[];
} =>
  load<{ devices: SmartLockDevice[]; accessCodes: AccessCode[] }>(
    "smart_locks",
  );

/**
 * The moment the dataset describes.
 *
 * Every "today", "tonight" and "tomorrow" the agent reasons about is relative
 * to this, not to the wall clock — otherwise a demo in March would decide that
 * every booking is long finished.
 */
export function snapshotNow(): Date {
  return new Date(meta().snapshotAt);
}
