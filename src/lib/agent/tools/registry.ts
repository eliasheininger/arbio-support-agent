/**
 * The agent's tools.
 *
 * Ordered the way the work is meant to go (HOW_WE_WORK.md, "Fix first,
 * compensate second"): find out what is going on, try to solve it, and only
 * then ask a human for something that costs money or sends someone out.
 *
 * Reading is free, so the agent is encouraged to look things up. Acting is
 * not, so most of it is gated.
 */

import { snapshotNow } from "@/lib/arbio/data";
import {
  checkAvailability,
  getReservation,
  earlyCheckInReady,
  getJobsForUnit,
  getLocksForUnit,
  getPropertyForUnit,
  getRegisteredPhoneForReservation,
  getUnit,
  listPeople,
  listVendors,
  resolvePerson,
  searchKnowledge,
  searchOpsEmails,
  verifyReservationByBookingAndName,
} from "@/lib/arbio/queries";
import { redactText } from "@/lib/arbio/redact";
import { getConversationByWaId } from "@/lib/conversations/store";
import {
  searchWeb,
  tavilyConfigured,
  type SearchTopic,
} from "@/lib/search/tavily";

import { resolveConversationBookings } from "../booking";
import { loadPlaybook, PLAYBOOKS, playbookIds } from "../playbooks";
import {
  advancePhase,
  closeCase,
  flagForAttention,
  getAgentState,
  getMode,
  isVerificationLocked,
  PHASE_TITLE_MAX,
  recordEvent,
  recordHandover,
  recordVerificationFailure,
  recordVerifiedBooking,
  suggestClose,
  withdrawApproval,
} from "../state";
import {
  asNumber,
  asString,
  CLOSE_REFUSED_TITLE,
  PROGRESS_TOOL,
  type ToolContext,
  type ToolDefinition,
  type ToolDisplay,
  type ToolOutcome,
} from "./types";

const result = (output: unknown): ToolOutcome => ({ kind: "result", output });

/** Plain-language topic names for `load_playbook`, instead of internal IDs. */
const PLAYBOOK_LABELS: Record<string, string> = {
  "something-broken": "Broken appliance or fault",
  "cannot-get-in": "Lockout or access issue",
  wifi: "Wi-Fi or internet",
  "not-clean": "Cleaning issue",
  "move-apartment": "Apartment move",
  "building-emergency": "Building emergency",
  "late-checkout": "Late check-out",
  "early-checkin": "Early check-in",
  "extend-stay": "Stay extension",
  parking: "Parking",
  "missing-item": "Missing item",
  "no-written-process": "General escalation",
};

function outputRecord(outcome?: ToolOutcome): Record<string, unknown> | null {
  if (!outcome || outcome.kind !== "result") return null;
  if (!outcome.output || typeof outcome.output !== "object") return null;
  return outcome.output as Record<string, unknown>;
}

function capitalize(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

function plural(count: number, singular: string, pluralWord = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

/**
 * The number or address for a named vendor, team or owner.
 *
 * Put on the approval so the operator does not have to go and look it up,
 * and so a phone task can be dialled straight from the card.
 */
/**
 * "an electrician", "a plumber".
 *
 * The trade is whatever the model called it, so the article cannot be baked
 * into the string. An operator reading "Agent wants to email a electrician"
 * trusts the card a little less, and the card is the thing we are asking
 * them to trust.
 */
function anArticle(trade: string): string {
  const word = trade.toLowerCase();
  return `${/^[aeiou]/.test(word) ? "an" : "a"} ${word}`;
}

/**
 * Resolves which unit a read tool may inspect.
 *
 * Tenant messages are untrusted input, so a model-supplied `unitId` is only
 * accepted if it matches the conversation's bound unit or belongs to a
 * reservation for this WhatsApp number.
 */
function authorizedUnitId(
  args: Record<string, unknown>,
  context: ToolContext,
): { ok: true; unitId: string } | { ok: false; error: string } {
  const requested = asString(args.unitId);
  if (!requested) {
    return context.unitId
      ? { ok: true, unitId: context.unitId }
      : { ok: false, error: "No apartment known yet. Call find_booking first." };
  }

  if (context.unitId && requested === context.unitId) {
    return { ok: true, unitId: requested };
  }

  if (context.waId || context.conversationId) {
    const allowed = resolveConversationBookings(
      context.conversationId,
      context.waId,
    ).bookings.some((reservation) => reservation.unitId === requested);
    if (allowed) return { ok: true, unitId: requested };
  }

  return {
    ok: false,
    error: "That apartment is not linked to this guest's booking.",
  };
}

/* -------------------------------------------------------------------------- */
/* Reading — auto                                                             */
/* -------------------------------------------------------------------------- */

const findBooking: ToolDefinition = {
  name: "find_booking",
  description:
    "Find the guest's booking from the WhatsApp number they are writing from (or from a booking already verified in this conversation). Call this first for almost anything: it tells you who they are, which apartment they are in, and whether they are staying now, arriving later, or already left. Returns more than one booking if the guest has stayed before.",
  gate: "auto",
  parameters: { type: "object", properties: {} },
  describe(_args, outcome) {
    const out = outputRecord(outcome);
    const bookings = Array.isArray(out?.bookings)
      ? (out.bookings as { guestName?: string; listingName?: string }[])
      : undefined;
    let description: string | undefined;
    if (bookings) {
      if (bookings.length === 0) {
        description = "No booking matched this number";
      } else {
        const first = bookings[0];
        description =
          [first.guestName, first.listingName].filter(Boolean).join(" · ") ||
          plural(bookings.length, "booking");
      }
    }
    return {
      runningTitle: "Looking up booking",
      doneTitle: "Looked up booking",
      description,
    };
  },
  execute(_args, context) {
    const { bookings, verifiedFromAlternatePhone } =
      resolveConversationBookings(context.conversationId, context.waId);
    if (bookings.length > 0) {
      return result(
        verifiedFromAlternatePhone
          ? { bookings, verifiedFromAlternatePhone: true }
          : { bookings },
      );
    }
    return result({
      bookings: [],
      note: "No booking matches this phone number. Ask the guest for their booking number (confirmation code) and full name, then call verify_booking. Do not share apartment or booking details until verified.",
    });
  },
};

const verifyBooking: ToolDefinition = {
  name: "verify_booking",
  description:
    "Verify a guest who is messaging from an unrecognized phone number (for example, a friend's phone or a dead battery) using their booking number and full name. Once verified, binds the booking to this conversation and returns any recent messages from their registered phone's thread so you can pick up where they left off.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      bookingId: {
        type: "string",
        description:
          "The booking / confirmation number the guest gave (Airbnb code, Booking.com number, external ID, or Arbio reservation ID).",
      },
      fullName: {
        type: "string",
        description: "The guest's full name (first and last name) on the booking.",
      },
    },
    required: ["bookingId", "fullName"],
  },
  describe(_args, outcome) {
    const out = outputRecord(outcome);
    let description: string | undefined;
    if (out) {
      if (out.verified === true) {
        const booking = out.booking as
          | { guestName?: string; listingName?: string }
          | undefined;
        description =
          [booking?.guestName, booking?.listingName]
            .filter(Boolean)
            .join(" · ") || "Verified";
      } else if (out.locked === true) {
        description = "Locked after repeated failed attempts";
      } else {
        description = "Booking number and full name did not match";
      }
    }
    return {
      runningTitle: "Verifying guest booking",
      doneTitle: "Verified guest booking",
      description,
    };
  },
  async execute(args, context) {
    if (isVerificationLocked(context.conversationId)) {
      return result({
        verified: false,
        locked: true,
        error:
          "Too many failed verification attempts in this conversation. Escalate to a human colleague so they can verify the guest manually.",
      });
    }

    const bookingId = asString(args.bookingId);
    const fullName = asString(args.fullName);
    if (!bookingId || !fullName) {
      return result({
        verified: false,
        error:
          "Both bookingId and fullName are required to verify a booking from an unrecognized number.",
      });
    }

    const match = verifyReservationByBookingAndName(bookingId, fullName);
    if (!match) {
      const failure = recordVerificationFailure(context.conversationId);
      if (failure.locked) {
        flagForAttention(
          context.conversationId,
          "Repeated failed booking verification attempts",
        );
        return result({
          verified: false,
          locked: true,
          remainingAttempts: 0,
          error:
            "Booking number and full name did not match. Verification is now locked after too many attempts — escalate to a human colleague.",
        });
      }
      return result({
        verified: false,
        remainingAttempts: failure.remaining,
        note: "Booking number and full name did not match any reservation. Ask the guest to double-check both and try again.",
      });
    }

    recordVerifiedBooking(context.conversationId, {
      reservationId: match.reservationId,
      unitId: match.unitId,
    });
    // Bind immediately so subsequent tool calls in the same turn can inspect
    // the guest's apartment without waiting for a second message.
    context.reservationId = match.reservationId;
    context.unitId = match.unitId;

    recordEvent(context.conversationId, {
      type: "note",
      summary: `Verified booking ${match.reservationId}${match.guestName ? ` (${match.guestName})` : ""} from an unrecognized phone number`,
      source: "System",
    });

    // If the guest already had an active conversation from their registered
    // phone, surface a compact redacted summary so they can pick up seamlessly.
    let priorConversation:
      | {
          currentStage?: string;
          openApprovals: string[];
          activeActions: string[];
          recentMessages: { author: string; text: string }[];
        }
      | undefined;

    const registeredPhone = getRegisteredPhoneForReservation(
      match.reservationId,
    );
    if (registeredPhone && registeredPhone !== context.waId) {
      const prior = await getConversationByWaId(registeredPhone);
      if (prior && prior.id !== context.conversationId) {
        const priorState = getAgentState(prior.id);
        const recentMessages = prior.messages
          .filter((m) => m.text && m.text.trim().length > 0)
          .slice(-8)
          .map((m) => ({
            author: m.direction === "inbound" ? "guest" : m.author,
            text: redactText(m.text ?? "", { contacts: true }).slice(0, 400),
          }));
        const openPhase = priorState.phases.find((p) => p.status === "open");
        const openApprovals = priorState.approvals
          .filter((a) => a.status === "pending")
          .map((a) => a.title);
        const activeActions = priorState.actions
          .filter((a) => a.status === "in_progress")
          .map((a) => a.guestLine ?? a.label);

        if (
          recentMessages.length > 0 ||
          openApprovals.length > 0 ||
          activeActions.length > 0
        ) {
          priorConversation = {
            currentStage: openPhase?.title,
            openApprovals,
            activeActions,
            recentMessages,
          };
        }
      }
    }

    return result({
      verified: true,
      booking: match,
      ...(priorConversation ? { priorConversation } : {}),
    });
  },
};

const getApartment: ToolDefinition = {
  name: "get_apartment",
  description:
    "Details of the apartment: street, postal code and city, type, floor, where it is in the building, what is in it, heating and boiler, the fuse box, the Wi-Fi network name and where the router is, and the check-in steps. Door codes and the Wi-Fi password are NOT included — use request_access_code for those.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      unitId: {
        type: "string",
        description: "Defaults to the apartment on the guest's booking.",
      },
    },
  },
  describe(_args, outcome) {
    const out = outputRecord(outcome);
    let description: string | undefined;
    if (out) {
      if (typeof out.error === "string") {
        description = out.error;
      } else {
        const name = asString(out.name);
        const floor =
          typeof out.floor === "number" ? `Floor ${out.floor}` : undefined;
        description = [name, floor].filter(Boolean).join(" · ") || undefined;
      }
    }
    return {
      runningTitle: "Checking apartment details",
      doneTitle: "Checked apartment details",
      description,
    };
  },
  execute(args, context) {
    const resolved = authorizedUnitId(args, context);
    if (!resolved.ok) return result({ error: resolved.error });
    return result(
      getUnit(resolved.unitId, { reservationId: context.reservationId }) ?? {
        error: `No apartment ${resolved.unitId}`,
      },
    );
  },
};

const getBuilding: ToolDefinition = {
  name: "get_building",
  description:
    "The building the apartment is in: city, what is nearby, and building-level operational notes such as who manages it. Use this for anything affecting the whole building rather than one flat — the lift, the house door, heating for everyone.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: { unitId: { type: "string" } },
  },
  describe(_args, outcome) {
    const out = outputRecord(outcome);
    let description: string | undefined;
    if (out) {
      description =
        typeof out.error === "string"
          ? out.error
          : [asString(out.city), asString(out.country)]
              .filter(Boolean)
              .join(", ") || undefined;
    }
    return {
      runningTitle: "Checking building info",
      doneTitle: "Checked building info",
      description,
    };
  },
  execute(args, context) {
    const resolved = authorizedUnitId(args, context);
    if (!resolved.ok) return result({ error: resolved.error });
    return result(
      getPropertyForUnit(resolved.unitId) ?? { error: "No building found" },
    );
  },
};

const openPlaybook: ToolDefinition = {
  name: "load_playbook",
  description: [
    "Load how Arbio handles this kind of case: who is involved, the order of the steps, and the mistakes this process usually produces. Call it as soon as you can tell what the case is about, before doing anything beyond finding the booking — the steps have an order, and the playbook is what tells you a cleaning partner has to be asked before a late check-out is promised, or that nobody touches a building's heating at night.",
    "",
    "Available:",
    ...PLAYBOOKS.map((entry) => `- ${entry.id}: ${entry.when}`),
  ].join("\n"),
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      case_type: { type: "string", enum: playbookIds() },
    },
    required: ["case_type"],
  },
  describe(args) {
    const id = asString(args.case_type);
    const topic = PLAYBOOK_LABELS[id] ?? (id ? capitalize(id.replace(/-/g, " ")) : undefined);
    return {
      runningTitle: "Checking Arbio guidelines",
      doneTitle: "Checked Arbio guidelines",
      description: topic,
    };
  },
  execute(args) {
    const id = asString(args.case_type);
    const playbook = loadPlaybook(id);
    return result(
      playbook
        ? { caseType: id, playbook }
        : {
            error: `No playbook called ${id || "(none)"}`,
            available: playbookIds(),
          },
    );
  },
};

const searchKnowledgeBase: ToolDefinition = {
  name: "search_knowledge",
  description:
    "Search Arbio's knowledge base for an answer before you improvise one: house rules, local tips, what to do about common appliance problems, policies. Only articles cleared for automated use are returned. If nothing comes back, say you do not know rather than guessing.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Free text, e.g. 'washing machine error' or 'late check-out'.",
      },
    },
    required: ["query"],
  },
  describe(args, outcome) {
    const query = asString(args.query);
    const out = outputRecord(outcome);
    const hits = Array.isArray(out?.hits) ? out.hits : undefined;
    let description = query ? `"${query}"` : undefined;
    if (hits) {
      const count = hits.length > 0 ? plural(hits.length, "article") : "no articles found";
      description = query ? `"${query}" · ${count}` : count;
    }
    return {
      runningTitle: "Searching help articles",
      doneTitle: "Searched help articles",
      description,
    };
  },
  execute(args, context) {
    const query = asString(args.query);
    if (!query) return result({ error: "query is required" });
    const hits = searchKnowledge(query, {
      unitId: context.unitId,
      reservationId: context.reservationId,
    });
    return result(
      hits.length > 0
        ? { hits }
        : {
            hits: [],
            note: "Nothing in the knowledge base covers this. Do not invent an answer.",
          },
    );
  },
};

const searchWebTool: ToolDefinition = {
  name: "search_web",
  description:
    "Search the live web (via Tavily) for external facts that are NOT in Arbio's internal data. Use it only after checking internal tools (get_apartment, search_knowledge, find_team_or_vendor) when you need: (1) manufacturer troubleshooting steps or safety guidance for an appliance/router/lock error code (e.g. 'Vaillant boiler F.28', 'FRITZ!Box blinking DSL'), (2) live ISP or utility outage reports for the apartment's postal code/district, (3) real nearby places required by a playbook or guest workaround (nearest parking garage when full, nearby café with Wi-Fi during a quick clean or outage, nearby laundromat, weekend pharmacy / Notdienstapotheke, or nearby hotel), or (4) fallback local 24h services when no contracted vendor is available. Never use this for internal Arbio policies, bookings, door codes, or Wi-Fi passwords, and never delay 112/110 emergency instructions to search. Finding a local vendor or hotel is research only — dispatching or offering reimbursement still requires approval.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Specific search query, including appliance model/error code or the address from get_apartment. Never put a guest's name, phone number, booking or any code in it.",
      },
      topic: {
        type: "string",
        enum: ["general", "news"],
        description:
          "Use 'news' for live ISP/utility outages; 'general' for manuals, error codes, and nearby places.",
      },
    },
    required: ["query"],
  },
  describe(args, outcome) {
    const query = asString(args.query);
    const out = outputRecord(outcome);
    let description = query ? `"${query}"` : undefined;
    if (out) {
      if (typeof out.error === "string") {
        description = out.error;
      } else if (out.configured === false) {
        description = "Web search not configured";
      } else if (Array.isArray(out.results)) {
        const count =
          out.results.length > 0
            ? plural(out.results.length, "result")
            : "no results";
        description = query ? `"${query}" · ${count}` : count;
      }
    }
    return {
      runningTitle: "Searching the web",
      doneTitle: "Searched the web",
      description,
    };
  },
  async execute(args) {
    const query = asString(args.query);
    if (!query) return result({ error: "query is required" });

    if (!tavilyConfigured()) {
      return result({
        configured: false,
        results: [],
        note: "Web search is not configured (TAVILY_API_KEY is not set). Answer from internal tools or hand over to a colleague rather than guessing.",
      });
    }

    const topic: SearchTopic = args.topic === "news" ? "news" : "general";
    const outcome = await searchWeb(query, { topic, maxResults: 5 });
    if (!outcome.ok) return result({ error: outcome.error });

    return result({
      query,
      ...(outcome.answer ? { answer: outcome.answer } : {}),
      results: outcome.results,
    });
  },
};

const getScheduledWork: ToolDefinition = {
  name: "get_scheduled_work",
  description:
    "Cleaning and repair jobs for the apartment, most recent first: what is planned, what is finished, who is assigned and any notes they left. Check this before promising a check-in or check-out time, and before raising a repair that is already booked.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: { unitId: { type: "string" } },
  },
  describe(_args, outcome) {
    const out = outputRecord(outcome);
    const jobs = Array.isArray(out?.jobs) ? out.jobs : undefined;
    let description: string | undefined;
    if (out && typeof out.error === "string") {
      description = out.error;
    } else if (jobs) {
      description =
        jobs.length > 0 ? `${plural(jobs.length, "job")} on file` : "No scheduled jobs";
    }
    return {
      runningTitle: "Checking scheduled jobs",
      doneTitle: "Checked scheduled jobs",
      description,
    };
  },
  execute(args, context) {
    const resolved = authorizedUnitId(args, context);
    if (!resolved.ok) return result({ error: resolved.error });
    return result({ jobs: getJobsForUnit(resolved.unitId) });
  },
};

const getLockStatus: ToolDefinition = {
  name: "get_lock_status",
  description:
    "Health of the smart locks on the guest's doors: battery level, whether the lock is reachable and when it was last seen. Use this whenever a guest cannot get in — a flat battery or an unreachable lock explains most lockouts and changes what you should tell them.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: { unitId: { type: "string" } },
  },
  describe(_args, outcome) {
    const out = outputRecord(outcome);
    const locks = Array.isArray(out?.locks)
      ? (out.locks as { name?: string; status?: string; batteryLevel?: number | null }[])
      : undefined;
    let description: string | undefined;
    if (out && typeof out.error === "string") {
      description = out.error;
    } else if (locks) {
      if (locks.length === 0) {
        description = "No smart locks on file";
      } else {
        const first = locks[0];
        const parts = [
          first.name,
          first.status,
          typeof first.batteryLevel === "number" ? `${first.batteryLevel}% battery` : undefined,
        ].filter(Boolean);
        description =
          parts.join(" · ") + (locks.length > 1 ? ` (+${locks.length - 1} more)` : "");
      }
    }
    return {
      runningTitle: "Checking smart locks",
      doneTitle: "Checked smart locks",
      description,
    };
  },
  execute(args, context) {
    const resolved = authorizedUnitId(args, context);
    if (!resolved.ok) return result({ error: resolved.error });
    return result({ locks: getLocksForUnit(resolved.unitId) });
  },
};

const findTeam: ToolDefinition = {
  name: "find_team_or_vendor",
  description:
    "Return the full directory of Arbio's contracted vendors (technicians, cleaning partners), internal teams, field ops staff, and owners, with each entry's id, city/area, specialty, availability, and contact channels — plus the apartment's city/area when known. Use this to select a vendor in the apartment's area before calling dispatch_vendor.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Optional note of what you are looking for (e.g. 'plumber', 'cleaning'). The full vendor and team list is always returned so nothing is missed.",
      },
    },
  },
  describe(args, outcome) {
    const query = asString(args.query);
    const out = outputRecord(outcome);
    const vendors = Array.isArray(out?.vendors) ? out.vendors : undefined;
    const area =
      out?.apartmentArea && typeof out.apartmentArea === "object"
        ? (out.apartmentArea as { city?: string })
        : undefined;
    let description = query ? `"${query}"` : undefined;
    if (vendors) {
      description = [
        plural(vendors.length, "vendor"),
        area?.city,
      ]
        .filter(Boolean)
        .join(" · ");
    }
    return {
      runningTitle: "Loading vendors & teams",
      doneTitle: "Loaded vendors & teams",
      description,
    };
  },
  execute(_args, context) {
    const property = context.unitId
      ? getPropertyForUnit(context.unitId)
      : undefined;
    const vendors = listVendors();
    const vendorIds = new Set(vendors.map((v) => v.id));
    const teamsAndStaff = listPeople().filter((p) => !vendorIds.has(p.id));
    return result({
      apartmentArea: property
        ? {
            city: property.city,
            country: property.country,
            address: property.address,
          }
        : undefined,
      vendors,
      teamsAndStaff,
    });
  },
};

const checkAvailabilityTool: ToolDefinition = {
  name: "check_availability",
  description:
    "Check whether the guest's current apartment is free for a date range (for stay extensions) and list available replacement apartments in the same building, property, or city (for apartment moves, ordered per HOW_WE_WORK.md §10). Call this before proposing change_booking (extend_stay) or offer_move so the operator gets concrete, verified options. A flat marked needsCheck has a repair or defect on file: say so in the proposal and prefer another. Finding a free flat is research only — never promise a specific apartment to the guest before a human approves.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      fromDate: {
        type: "string",
        description: "Start date (check-in / extension start) in YYYY-MM-DD.",
      },
      toDate: {
        type: "string",
        description: "End date (check-out) in YYYY-MM-DD.",
      },
      guests: {
        type: "number",
        description: "Number of guests to accommodate (defaults to current booking).",
      },
      pets: {
        type: "number",
        description: "Number of pets to accommodate (defaults to current booking).",
      },
      includeAlternatives: {
        type: "boolean",
        description: "Include available replacement units in the same city (default true).",
      },
    },
    required: ["fromDate", "toDate"],
  },
  describe(args, outcome) {
    const fromDate = asString(args.fromDate);
    const toDate = asString(args.toDate);
    const range = fromDate && toDate ? `${fromDate} – ${toDate}` : undefined;
    const out = outputRecord(outcome);
    let description = range;
    if (out) {
      if (typeof out.error === "string") {
        description = out.error;
      } else {
        const current = out.currentUnit as { available?: boolean } | undefined;
        const alternatives = Array.isArray(out.alternatives)
          ? out.alternatives
          : [];
        const parts: string[] = [];
        if (current) {
          parts.push(current.available ? "Current flat free" : "Current flat booked");
        }
        parts.push(
          alternatives.length > 0
            ? plural(alternatives.length, "alternative")
            : "no alternatives",
        );
        description = parts.join(" · ");
      }
    }
    return {
      runningTitle: "Checking apartment availability",
      doneTitle: "Checked apartment availability",
      description,
    };
  },
  execute(args, context) {
    const fromDate = asString(args.fromDate);
    const toDate = asString(args.toDate);
    if (!fromDate || !toDate) {
      return result({ error: "fromDate and toDate are required (YYYY-MM-DD)." });
    }
    if (!context.unitId) {
      return result({
        error: "No apartment known yet. Call find_booking first.",
      });
    }
    const guests = asNumber(args.guests);
    const pets = asNumber(args.pets);
    const includeAlternatives =
      typeof args.includeAlternatives === "boolean"
        ? args.includeAlternatives
        : true;

    const outcome = checkAvailability({
      fromDate,
      toDate,
      currentUnitId: context.unitId,
      currentReservationId: context.reservationId,
      guests,
      pets,
      includeAlternatives,
    });
    if (!outcome.ok) return result({ error: outcome.error });
    return result(outcome.data);
  },
};

const searchOpsEmailsTool: ToolDefinition = {
  name: "search_ops_emails",
  description:
    "Notices from the building management about the guest's own house, e.g. heating maintenance, a water shut-off or a door code that is about to change. They often arrive by email before they reach any other system, so check here when something affects more than one flat. Access codes are removed: you can say that a code changes, and ask for it with request_access_code.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Optional keywords, e.g. 'Heizung' or 'Türcode'. Omit for every notice about the guest's house.",
      },
    },
  },
  describe(args, outcome) {
    const query = asString(args.query);
    const out = outputRecord(outcome);
    const hits = Array.isArray(out?.emails) ? out.emails : undefined;
    let description = query ? `"${query}"` : undefined;
    if (typeof out?.error === "string") {
      description = out.error;
    } else if (hits) {
      const count =
        hits.length > 0 ? plural(hits.length, "notice") : "no notices";
      description = query ? `"${query}" · ${count}` : count;
    }
    return {
      runningTitle: "Checking building notices",
      doneTitle: "Checked building notices",
      description,
    };
  },
  execute(args, context) {
    if (!context.unitId) {
      return result({
        error: "No apartment known yet. Call find_booking first.",
      });
    }
    const query = asString(args.query);
    const matches = searchOpsEmails(query || undefined, {
      unitId: context.unitId,
      limit: 5,
    });
    return result(
      matches.length > 0
        ? { emails: matches }
        : {
            emails: [],
            note: "No notice about this house.",
          },
    );
  },
};

/* -------------------------------------------------------------------------- */
/* Acting — auto, because it is internal, free and reversible                 */
/* -------------------------------------------------------------------------- */

const raiseJob: ToolDefinition = {
  name: "raise_job",
  description:
    "Open a cleaning or repair job so the problem is on record and the right team can pick it up. This does not dispatch anyone and costs nothing, so raise one as soon as a real problem is confirmed — do not wait for approval. Tell the guest it is logged, never when someone will come. A job on record is not somebody coming out: if the fault needs a visit, propose dispatch_vendor as well, in the same turn. A raised job on its own is not an answer to a guest asking when someone will arrive.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      department: { type: "string", enum: ["maintenance", "housekeeping"] },
      summary: {
        type: "string",
        description: "One line, as a technician would read it.",
      },
      priority: { type: "string", enum: ["urgent", "high", "medium", "low"] },
      details: {
        type: "string",
        description: "What the guest reported, and what was already tried.",
      },
    },
    required: ["department", "summary", "priority"],
  },
  describe(args) {
    const department = asString(args.department, "maintenance");
    const summary = asString(args.summary);
    const priority = asString(args.priority);
    const isHousekeeping = department === "housekeeping";
    return {
      runningTitle: isHousekeeping
        ? "Logging housekeeping job"
        : "Logging maintenance job",
      doneTitle: isHousekeeping
        ? "Logged housekeeping job"
        : "Logged maintenance job",
      description: summary
        ? priority
          ? `${summary} (${priority})`
          : summary
        : undefined,
    };
  },
  execute(args, context) {
    // Nothing is written to the real job plan yet — there is no write API in
    // the dataset. The job is reported back so the agent and the transcript
    // both record that it was raised, and the operator can see it.
    return result({
      raised: true,
      simulated: true,
      job: {
        department: asString(args.department, "maintenance"),
        summary: asString(args.summary),
        priority: asString(args.priority, "medium"),
        details: asString(args.details),
        unitId: context.unitId ?? null,
        reservationId: context.reservationId ?? null,
      },
    });
  },
};

const withdrawRequest: ToolDefinition = {
  name: "withdraw_request",
  description:
    "Take back a request on this case that the guest no longer needs — they say the leak stopped, they found the key, they no longer want the late check-out. Use the id from the case record. A request still waiting for a decision is withdrawn at once, since nothing has gone out. One already approved and under way cannot be stopped by you: this tells a person to stop it. Never tell the guest something is cancelled until this has run.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description: "The Request or Action id from the case record.",
      },
      reason: {
        type: "string",
        description: "Why it is no longer needed, in the guest's terms.",
      },
    },
    required: ["id", "reason"],
  },
  describe(args, outcome) {
    const out = outputRecord(outcome);
    return {
      runningTitle: "Withdrawing request",
      doneTitle:
        out?.status === "withdrawn"
          ? "Withdrew request"
          : out?.status === "person_asked_to_stop"
            ? "Asked a person to stop it"
            : "Tried to withdraw request",
      description: asString(args.reason) || undefined,
    };
  },
  execute(args, context) {
    const id = asString(args.id);
    const reason = asString(args.reason, "No longer needed");
    const state = getAgentState(context.conversationId);

    if (state.approvals.some((approval) => approval.id === id)) {
      const withdrawn = withdrawApproval(context.conversationId, id, reason);
      return result(
        withdrawn
          ? {
              status: "withdrawn",
              tellGuest:
                "The request is cancelled; nobody was sent and nothing was charged.",
            }
          : {
              error:
                "That request was already decided, so it cannot be withdrawn. If it was approved, use the Action id instead.",
            },
      );
    }

    const action = state.actions.find((candidate) => candidate.id === id);
    if (action && action.status === "in_progress") {
      // Approved work may already have reached a vendor. Only a person can
      // call it off, so this puts it on their desk rather than pretending.
      flagForAttention(
        context.conversationId,
        `Stop "${action.label}": ${reason}`,
      );
      return result({
        status: "person_asked_to_stop",
        tellGuest:
          "A colleague has been asked to call it off. Do not say it is cancelled yet.",
      });
    }
    if (action) {
      return result({ error: `That action is already ${action.status}.` });
    }
    return result({ error: `No request or action with id ${id} on this case.` });
  },
};

const escalate: ToolDefinition = {
  name: "escalate_to_human",
  description:
    "Hand the conversation to a person and stop answering it yourself. Use it for anything dangerous (gas, smoke, fire, flooding, electrical faults, a break-in, an injury, a child locked in), anything legal or about a complaint against Arbio, when the guest insists on a person, and whenever you are genuinely out of your depth. Say to the guest that a colleague is taking over. Not for a question you have answered from a house rule or the knowledge base — a no-pets rule, parking, check-in times: answer it and keep the conversation, and only hand over if the guest then asks for an exception. Not for a fault, a cleaning problem or a missing item that raise_job or a gated tool covers: use those and stay with the guest. Handing over takes the agent off the conversation, so a needless one leaves the guest waiting for a person.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      reason: { type: "string" },
      urgency: { type: "string", enum: ["urgent", "high", "medium", "low"] },
      channel: {
        type: "string",
        enum: ["phone", "email"],
        description:
          "How to reach them, and it matters. A call usually gets an answer the same day but a person has to make it. An email is free and the reply may not come until the next working day. Choose phone when the guest cannot wait.",
      },
    },
    required: ["reason", "urgency"],
  },
  describe(args) {
    const urgency = asString(args.urgency);
    const reason = asString(args.reason);
    return {
      runningTitle: "Handing over to operator",
      doneTitle: "Handed over to operator",
      description: [urgency ? capitalize(urgency) : undefined, reason]
        .filter(Boolean)
        .join(" · ") || undefined,
    };
  },
  execute(args, context) {
    const urgency = asString(args.urgency, "high");
    const channel = asString(args.channel);

    // Write it down and take the conversation off the agent. The note below
    // used to be the whole of it — a sentence telling the model a human was
    // in charge, while the mode stayed on auto and the agent answered the
    // next message anyway. Saying so does not make it so; this does.
    const handover = recordHandover({
      conversationId: context.conversationId,
      reason: asString(args.reason),
      urgency: (["urgent", "high", "medium", "low"].includes(urgency)
        ? urgency
        : "high") as "urgent" | "high" | "medium" | "low",
      channel: channel === "phone" || channel === "email" ? channel : undefined,
    });

    return result({
      escalated: true,
      reason: handover.reason,
      urgency: handover.urgency,
      note: "A colleague now has this conversation and you can no longer reply to it. Finish this message — tell the guest a colleague is taking over, and anything they must do for their own safety — then stop.",
    });
  },
};

const closeTheCase: ToolDefinition = {
  name: "close_case",
  description:
    "Close the case once the problem is actually fixed and the guest has said so. Do not close because you have arranged something — a booked plumber is not a repaired sink, and a refund alone never closes a case. If anything is still open it will refuse and tell you why.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      reason: {
        type: "string",
        description: "What the guest confirmed, in their words.",
      },
    },
    required: ["reason"],
  },
  describe(args, outcome) {
    const out = outputRecord(outcome);
    const reason = asString(args.reason);
    let doneTitle = "Closed ticket";
    let description: string | undefined = reason || undefined;
    if (out) {
      if (out.asked === true) {
        doneTitle = "Suggested closing ticket";
      } else if (out.closed === false) {
        doneTitle = CLOSE_REFUSED_TITLE;
        if (typeof out.why === "string") description = capitalize(out.why);
      }
    }
    return {
      runningTitle: "Closing ticket",
      doneTitle,
      description,
    };
  },
  execute(args, context) {
    const reason = asString(args.reason);

    // In manual mode this is a proposal, not an act. A person is answering
    // the guest, and ending their case under them is exactly the kind of
    // consequential move AGENTS.md puts behind a human — so the judgement
    // still gets made and recorded, and the dashboard asks the operator.
    if (getMode(context.conversationId) === "manual") {
      const asked = suggestClose(context.conversationId, reason);
      return result(
        asked.suggested
          ? {
              closed: false,
              asked: true,
              note: "A colleague has this conversation. They have been asked whether to close it. Do not tell the guest it is closed.",
            }
          : {
              closed: false,
              why: asked.reason,
              note: "Finish that first, then close.",
            },
      );
    }

    const outcome = closeCase(context.conversationId);
    return result(
      outcome.closed
        ? { closed: true, reason }
        : {
            closed: false,
            why: outcome.reason,
            note: "Finish that first, then close.",
          },
    );
  },
};

/**
 * The case's current stage, named by the agent for the dashboard.
 *
 * Part of the agent's own turn rather than a second model call: the agent
 * already knows what it just did, and it runs on every message anyway. The
 * cost of that choice is that the agent can forget to call it — the stage
 * then stays where it was, which is the right answer most turns.
 */
const updateProgress: ToolDefinition = {
  name: PROGRESS_TOOL,
  description: `Name the stage this case is at, in a few words, for the Arbio team's dashboard: "Investigating the leak", "Arranging a plumber", "Waiting for the repair", "Confirming the fix with the guest". Call it on your first turn once you know what the case is about, and again only when the case moves on — the stage before is checked off automatically. Send it together with your other tool calls or with your reply, never as a step on its own. Do not use it to close: when the guest confirms the problem is fixed, call close_case, which adds the final step itself. If the case was closed and the guest now brings up something new, naming its first stage starts a fresh progress list and reopens the case — so do not call it just to answer a thank-you after closing.`,
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      stage: {
        type: "string",
        description: `What is happening on the case now, present tense, under ${PHASE_TITLE_MAX} characters. Your own summary, not the guest's words.`,
      },
    },
    required: ["stage"],
  },
  describe(args, outcome) {
    const out = outputRecord(outcome);
    const stage = asString(args.stage) || undefined;
    if (out && typeof out.error === "string") {
      return {
        runningTitle: "Updating progress",
        doneTitle: "Could not update progress",
        description: out.error,
      };
    }
    return {
      runningTitle: "Updating progress",
      doneTitle:
        out?.changed === false ? "Kept the current stage" : "Moved to a new stage",
      description: stage,
    };
  },
  execute(args, context) {
    const update = advancePhase(context.conversationId, asString(args.stage));
    if (!update.ok) return result({ error: update.reason });
    return result({
      stage: update.current.title,
      changed: update.changed,
      checkedOff: update.previous?.title,
    });
  },
};

/* -------------------------------------------------------------------------- */
/* Acting — gated. These never run; they ask.                                 */
/* -------------------------------------------------------------------------- */

function buildDispatchVendorDescription(): string {
  const vendors = listVendors();
  const vendorLines = vendors.map((v) => {
    const meta = [
      v.city,
      v.description,
      typeof v.availability === "string"
        ? `Availability: ${v.availability}`
        : undefined,
      v.contactChannels.length > 0
        ? `Channels: ${v.contactChannels.join(", ")}`
        : undefined,
    ]
      .filter(Boolean)
      .join(" | ");
    return `- id="${v.id}" name="${v.name ?? v.id}" (${meta})`;
  });

  return [
    "Ask to send a technician, plumber, electrician, cleaner, or locksmith to the apartment. Costs money and sends a person out, so a human approves it. Try to solve the problem remotely first and say what you tried. Calling this IS how you put the decision to Property Management — the approval is their review, and it is the only way a visit can ever be arranged. So when a confirmed fault needs somebody on site, call it. Do not stop at raising a job, and never tell the guest that arranging a visit is not something you can do. Not promising a time is different from not asking.",
    "",
    "Select the vendor from the list below whose city/area matches the apartment's city and whose specialty fits the trade, and pass both vendorId and vendorName. Only omit vendorId/vendorName if no listed vendor covers that trade in the apartment's area (for example, a locksmith).",
    ...vendorLines,
  ].join("\n");
}

const dispatchVendor: ToolDefinition = {
  name: "dispatch_vendor",
  get description() {
    return buildDispatchVendorDescription();
  },
  gate: "approval",
  parameters: {
    type: "object",
    properties: {
      trade: {
        type: "string",
        description: "Plumber, Electrician, Locksmith, Heating engineer.",
      },
      reason: {
        type: "string",
        description: "What is wrong and what was already tried.",
      },
      urgency: { type: "string", enum: ["urgent", "high", "medium", "low"] },
      channel: {
        type: "string",
        enum: ["phone", "email"],
        description:
          "How to reach them, and it decides who does the work. A call usually gets an answer the same day, but a person has to make it. An email the agent sends itself, and the reply may not come until the next working day. Choose phone when the guest cannot wait.",
      },
      vendorId: {
        type: "string",
        description:
          "Exact id of the selected vendor from the vendor list (matching the apartment's area and trade). Omit only if no listed vendor covers this trade/area.",
      },
      vendorName: {
        type: "string",
        description:
          "Exact name of the selected vendor from the vendor list. Omit only if no listed vendor covers this trade/area.",
      },
      estimatedCost: {
        type: "string",
        description: "If known, e.g. '180 EUR call-out plus hours'.",
      },
    },
    required: ["trade", "reason", "urgency", "channel"],
  },
  describe(args) {
    const trade = asString(args.trade, "technician");
    const vendorId = asString(args.vendorId);
    const vendorName = asString(args.vendorName);
    const resolvedName =
      vendorName || (vendorId ? resolvePerson({ id: vendorId })?.name : undefined);
    const channel = args.channel === "email" ? "Email" : "Call";
    return {
      runningTitle: "Requesting vendor dispatch",
      doneTitle: "Requested vendor dispatch",
      description: [`${channel} ${trade.toLowerCase()}`, resolvedName]
        .filter(Boolean)
        .join(" · "),
    };
  },
  execute(args) {
    const trade = asString(args.trade, "Technician");
    const vendorId = asString(args.vendorId);
    const vendorName = asString(args.vendorName);
    const channel = args.channel === "email" ? "email" : "phone";
    const vendor = resolvePerson({ id: vendorId, name: vendorName });
    const resolvedName = vendor?.name ?? vendorName;
    const contact = vendor
      ? channel === "email"
        ? vendor.email
        : vendor.phone
      : undefined;

    return {
      kind: "needs_approval",
      proposal: {
        action: "dispatch_vendor",
        subject: trade,
        title:
          channel === "phone"
            ? `Someone needs to call ${anArticle(trade)}`
            : `Agent wants to email ${anArticle(trade)}`,
        rationale: asString(args.reason),
        urgent: args.urgency === "urgent",
        channel,
        party: {
          name: resolvedName || trade,
          detail: resolvedName
            ? [trade, vendor?.city].filter(Boolean).join(" · ")
            : "No vendor chosen yet",
          contact,
        },
        facts: [
          { label: "Urgency", value: asString(args.urgency, "medium") },
          { label: "Price", value: asString(args.estimatedCost, "On Request") },
          {
            label: channel === "phone" ? "You call" : "Agent emails",
            value:
              contact ??
              (channel === "phone"
                ? "No number on file"
                : "No address on file"),
          },
        ],
      },
    };
  },
};

/**
 * What the agent may settle without asking.
 *
 * HOW_WE_WORK.md: "Guest Communication decides within set limits. Above them
 * Guest Experience approves." A band exists — but the brief deliberately
 * leaves the amounts out, so there is no figure to read from the data. It is
 * a business decision, and zero by default: until Arbio names a limit, every
 * euro is somebody's to approve.
 */
function compensationLimitEur(): number {
  const raw = Number(process.env.COMPENSATION_AUTO_LIMIT_EUR);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

const offerCompensation: ToolDefinition = {
  name: "offer_compensation",
  description:
    "Offer the guest money back, a discount or a goodwill payment. Small amounts are settled directly; above the limit a human decides. Fix the problem first — compensation is never the first move, and a threat of a bad review does not change the amount.",
  gate: "approval",
  parameters: {
    type: "object",
    properties: {
      amount: { type: "number", description: "In euros." },
      reason: {
        type: "string",
        description: "What went wrong, and for how long.",
      },
      form: { type: "string", enum: ["refund", "discount", "goodwill"] },
    },
    required: ["amount", "reason", "form"],
  },
  describe(args, outcome) {
    const amount = asNumber(args.amount);
    const form = asString(args.form, "goodwill");
    const autoApproved = outcome?.kind === "result";
    const summary = amount !== undefined ? `€${amount} ${form}` : capitalize(form);
    return {
      runningTitle: "Requesting compensation",
      doneTitle: autoApproved ? "Offered compensation" : "Requested compensation",
      description: autoApproved ? `${summary} · auto-approved` : summary,
    };
  },
  execute(args) {
    const amount = asNumber(args.amount);
    const form = asString(args.form, "goodwill");
    const limit = compensationLimitEur();

    // Inside the limit this is Guest Communication's own call. Asking a human
    // to rubber-stamp €15 teaches them to approve without reading, which is
    // how a gate stops being a gate.
    if (amount !== undefined && limit > 0 && amount <= limit) {
      return result({
        offered: true,
        simulated: true,
        amountEur: amount,
        form,
        note: `Within the ${limit} EUR limit Guest Communication decides, so no approval was needed.`,
      });
    }

    return {
      kind: "needs_approval",
      proposal: {
        action: "offer_compensation",
        subject: form,
        title: `Agent wants to offer ${form}`,
        rationale: asString(args.reason),
        facts: [
          {
            label: "Amount",
            value: amount === undefined ? "Not stated" : `€${amount}`,
          },
          { label: "Form", value: form },
          {
            label: "Why you",
            value:
              limit > 0
                ? `Above the €${limit} Guest Communication may settle alone`
                : "No automatic limit is set, so every amount comes to a person",
          },
        ],
      },
    };
  },
};

const requestAccessCode: ToolDefinition = {
  name: "request_access_code",
  description:
    "Ask to send the guest a door code, key box code or the Wi-Fi password. Always a human decision, because anyone can claim to be the guest over WhatsApp. Never guess or repeat a code from memory — you are not given them. Only when the guest is missing the code or password: a Wi-Fi that is down for a guest who already has the password is a fault, not an access question — raise_job or dispatch_vendor for it instead.",
  gate: "approval",
  parameters: {
    type: "object",
    properties: {
      what: {
        type: "string",
        enum: ["door_code", "key_box_code", "wifi_password"],
      },
      reason: {
        type: "string",
        description: "Why the guest needs it and what was already tried.",
      },
      urgent: {
        type: "boolean",
        description:
          "True when the guest is shut out right now — standing outside, at night, with children, in the cold. It tells the operator this cannot wait in the queue.",
      },
    },
    required: ["what", "reason"],
  },
  describe(args) {
    const what = asString(args.what, "door_code");
    const label =
      what === "wifi_password"
        ? "Wi-Fi password"
        : capitalize(what.replace(/_/g, " "));
    return {
      runningTitle: "Requesting access code",
      doneTitle: "Requested access code",
      description: label,
    };
  },
  execute(args, context) {
    const what = asString(args.what, "door_code").replace(/_/g, " ");
    const fromOtherPhone = resolveConversationBookings(
      context.conversationId,
      context.waId,
    ).verifiedFromAlternatePhone;
    return {
      kind: "needs_approval",
      proposal: {
        action: "request_access_code",
        subject: what,
        title: `Agent wants to send the ${what}`,
        rationale: asString(args.reason),
        urgent: args.urgent === true,
        facts: [
          { label: "Requested", value: what },
          // A guest verified from another phone gets the code sent to that
          // phone, not the one on the booking. The operator has to know that
          // before saying yes: the check proves someone knows the booking
          // number and the name, which is less than holding the phone.
          ...(fromOtherPhone
            ? [
                {
                  label: "Writing from",
                  value: "A number not on the booking",
                },
                {
                  label: "Identity checked",
                  value:
                    "Booking number and full name only — approve only if you are satisfied who this is",
                },
              ]
            : [
                {
                  label: "Identity checked",
                  value: "No — approve only if you are satisfied who this is",
                },
              ]),
        ],
      },
    };
  },
};

const offerMove: ToolDefinition = {
  name: "offer_move",
  description:
    "Ask to move the guest to another apartment. A human decides: it affects another booking and the cleaning plan. Only propose it when the problem cannot be fixed within a few hours, and never promise a specific flat to the guest first.",
  gate: "approval",
  parameters: {
    type: "object",
    properties: {
      reason: { type: "string" },
      nights: { type: "number", description: "How many nights are affected." },
      targetUnitId: {
        type: "string",
        description: "If a replacement was identified.",
      },
    },
    required: ["reason"],
  },
  describe(args) {
    const nights = asNumber(args.nights);
    const reason = asString(args.reason);
    return {
      runningTitle: "Requesting apartment move",
      doneTitle: "Requested apartment move",
      description:
        nights !== undefined
          ? `${plural(nights, "night")} affected`
          : reason || undefined,
    };
  },
  execute(args) {
    const nights = asNumber(args.nights);
    return {
      kind: "needs_approval",
      proposal: {
        action: "offer_move",
        subject: "another apartment",
        title: "Agent wants to move the guest",
        rationale: asString(args.reason),
        facts: [
          {
            label: "Nights affected",
            value: nights === undefined ? "Not stated" : String(nights),
          },
          {
            label: "Replacement",
            value: asString(args.targetUnitId, "Not identified yet"),
          },
        ],
      },
    };
  },
};

const changeBooking: ToolDefinition = {
  name: "change_booking",
  description:
    "Change the booking: a late check-out, an early check-in, or extra nights. Late check-outs and extra nights need a human — they depend on the cleaning plan and on whether anyone arrives, and they are paid. An early check-in is answered from the cleaning plan when the departure cleaning is already finished. Do NOT use this just to tell a guest when the flat will be ready: read get_scheduled_work and say so.",
  gate: "approval",
  parameters: {
    type: "object",
    properties: {
      change: {
        type: "string",
        enum: ["late_checkout", "early_checkin", "extend_stay"],
      },
      detail: {
        type: "string",
        description: "e.g. 'until 14:00' or '2 extra nights'.",
      },
      newCheckOutDate: {
        type: "string",
        description:
          "For extend_stay: the new check-out date, YYYY-MM-DD. Required, so the flat can be checked for those nights.",
      },
      reason: { type: "string" },
    },
    required: ["change", "detail"],
  },
  describe(args, outcome) {
    const rawChange = asString(args.change, "late_checkout");
    const detail = asString(args.detail);
    const out = outputRecord(outcome);
    if (out?.earlyCheckInAvailable === true) {
      return {
        runningTitle: "Checking early check-in",
        doneTitle: "Confirmed early check-in",
        description: asString(out.tellGuest) || undefined,
      };
    }
    const label =
      rawChange === "late_checkout"
        ? "Late check-out"
        : rawChange === "early_checkin"
          ? "Early check-in"
          : "Extend stay";
    return {
      runningTitle: "Requesting booking change",
      doneTitle: "Requested booking change",
      description: [label, detail].filter(Boolean).join(" · "),
    };
  },
  execute(args, context) {
    const rawChange = asString(args.change, "late_checkout");
    const change = rawChange.replace(/_/g, " ");

    // HOW_WE_WORK.md §2: on the arrival day, once the cleaner has closed the
    // departure cleaning and no repair is planned, the guest is told the flat
    // is ready — automatically, today, with no human in it. Gating that would
    // be us being more cautious than Arbio asked for.
    if (rawChange === "early_checkin") {
      const early = earlyCheckInReady(context.reservationId);
      if (early.ready) {
        const beforeNoon = snapshotNow().getHours() < 12;
        return result({
          earlyCheckInAvailable: true,
          tellGuest: beforeNoon
            ? "The apartment is ready from 12:00."
            : "The apartment is ready now.",
          basis: `Departure cleaning finished${early.finishedAt ? ` at ${early.finishedAt}` : ""}, no repair planned today.`,
        });
      }
    }
    // An extension only works if the guest's own flat is free for the extra
    // nights. When it is not, the answer is a move, and asking a person to
    // approve an extension of a flat someone else has booked wastes their
    // decision. Checked here, not left to the prompt.
    if (rawChange === "extend_stay") {
      const until = asString(args.newCheckOutDate);
      if (!until) {
        return result({
          error:
            "newCheckOutDate (YYYY-MM-DD) is required for extend_stay, so the apartment can be checked for those nights.",
        });
      }
      const departure = context.reservationId
        ? getReservation(context.reservationId)?.departureDate
        : undefined;
      if (departure && context.unitId && until > departure) {
        const free = checkAvailability({
          fromDate: departure,
          toDate: until,
          currentUnitId: context.unitId,
          currentReservationId: context.reservationId,
          includeAlternatives: false,
        });
        const current = free.ok
          ? (free.data.currentUnit as { available?: boolean } | undefined)
          : undefined;
        if (current?.available === false) {
          return result({
            error:
              "The guest's apartment is booked by someone else for some of those nights, so the stay cannot be extended in place. Look for another apartment with check_availability and propose offer_move instead.",
          });
        }
      }
    }

    return {
      kind: "needs_approval",
      proposal: {
        action: "change_booking",
        subject: change,
        title: `Agent wants to arrange a ${change}`,
        rationale: asString(args.reason),
        facts: [
          { label: "Change", value: change },
          { label: "Requested", value: asString(args.detail, "Not stated") },
        ],
      },
    };
  },
};

const contactOwner: ToolDefinition = {
  name: "contact_owner",
  description:
    "Ask to write to the apartment's owner. A human decides and Property Management actually sends it — owners are never contacted by Guest Communication directly. Needed for repairs above budget or any change to the flat.",
  gate: "approval",
  parameters: {
    type: "object",
    properties: {
      subject: { type: "string" },
      reason: { type: "string" },
    },
    required: ["subject", "reason"],
  },
  describe(args) {
    const subject = asString(args.subject);
    return {
      runningTitle: "Requesting owner contact",
      doneTitle: "Requested owner contact",
      description: subject || undefined,
    };
  },
  execute(args) {
    return {
      kind: "needs_approval",
      proposal: {
        action: "contact_owner",
        subject: "the owner",
        title: "Agent wants to contact the owner",
        rationale: asString(args.reason),
        party: { name: "The owner", detail: "Reached via Property Management" },
        facts: [
          { label: "Subject", value: asString(args.subject, "Not stated") },
          {
            label: "Sent by",
            value: "Property Management, not Guest Communication",
          },
        ],
      },
    };
  },
};

/* -------------------------------------------------------------------------- */

export const TOOLS: ToolDefinition[] = [
  findBooking,
  verifyBooking,
  openPlaybook,
  getApartment,
  getBuilding,
  searchKnowledgeBase,
  searchOpsEmailsTool,
  searchWebTool,
  checkAvailabilityTool,
  getScheduledWork,
  getLockStatus,
  findTeam,
  raiseJob,
  withdrawRequest,
  escalate,
  closeTheCase,
  updateProgress,
  dispatchVendor,
  offerCompensation,
  requestAccessCode,
  offerMove,
  changeBooking,
  contactOwner,
];

export const TOOLS_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

/** Gemini's `functionDeclarations`. The gate is ours and is not sent. */
export function functionDeclarations() {
  return TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
}

export function isGated(name: string): boolean {
  return TOOLS_BY_NAME.get(name)?.gate === "approval";
}

export function describeToolCall(
  name: string,
  args: Record<string, unknown>,
  outcome?: ToolOutcome,
): ToolDisplay {
  const tool = TOOLS_BY_NAME.get(name);
  if (tool) return tool.describe(args, outcome);
  const label = capitalize(name.replace(/_/g, " "));
  return { runningTitle: label, doneTitle: label };
}
