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
  earlyCheckInReady,
  findReservationsByPhone,
  getJobsForUnit,
  getLocksForUnit,
  getPersonContact,
  getPropertyForUnit,
  getUnit,
  listPeople,
  listVendors,
  resolvePerson,
  searchKnowledge,
  searchOpsEmails,
} from "@/lib/arbio/queries";
import {
  searchWeb,
  tavilyConfigured,
  type SearchTopic,
} from "@/lib/search/tavily";

import {
  listPlaybooks,
  loadPlaybook,
  playbookIds,
  playbookLabel,
} from "../playbooks";
import {
  advancePhase,
  cancelRaisedJob,
  closeCase,
  getAgentState,
  getMode,
  PHASE_TITLE_MAX,
  recordHandover,
  recordPlaybookUsed,
  recordRaisedJob,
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

function contactFor(
  name: string,
  channel: "phone" | "email",
): string | undefined {
  return getPersonContact(name, channel);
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

  if (context.waId) {
    const allowed = findReservationsByPhone(context.waId).some(
      (reservation) => reservation.unitId === requested,
    );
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
    "Find the guest's booking from the WhatsApp number they are writing from. Call this first for almost anything: it tells you who they are, which apartment they are in, and whether they are staying now, arriving later, or already left. Returns more than one booking if the guest has stayed before.",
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
    const matches = findReservationsByPhone(context.waId);
    return result(
      matches.length > 0
        ? { bookings: matches }
        : {
            bookings: [],
            note: "No booking matches this number. Ask the guest for their apartment or address, or the name the booking is under.",
          },
    );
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

function buildLoadPlaybookSpec(): {
  description: string;
  parameters: ToolDefinition["parameters"];
} {
  const entries = listPlaybooks();
  return {
    description: [
      "Load how Arbio handles this kind of case: who is involved, the order of the steps, and the mistakes this process usually produces. Call it as soon as you can tell what the case is about, before doing anything beyond finding the booking — the steps have an order, and the playbook is what tells you a cleaning partner has to be asked before a late check-out is promised, or that nobody touches a building's heating at night.",
      "",
      "Available:",
      ...entries.map((entry) => `- ${entry.id}: ${entry.when}`),
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        case_type: { type: "string", enum: entries.map((entry) => entry.id) },
      },
      required: ["case_type"],
    },
  };
}

const openPlaybook: ToolDefinition = {
  name: "load_playbook",
  // Read per call, not once at import: an approved playbook has to be on
  // offer from the next turn.
  get description() {
    return buildLoadPlaybookSpec().description;
  },
  get parameters() {
    return buildLoadPlaybookSpec().parameters;
  },
  gate: "auto",
  describe(args) {
    const id = asString(args.case_type);
    const topic =
      playbookLabel(id) ??
      (id ? capitalize(id.replace(/-/g, " ")) : undefined);
    return {
      runningTitle: "Checking Arbio guidelines",
      doneTitle: "Checked Arbio guidelines",
      description: topic,
    };
  },
  execute(args, context) {
    const id = asString(args.case_type);
    const playbook = loadPlaybook(id);
    if (playbook) {
      recordPlaybookUsed(context.conversationId, id);
      return result({ caseType: id, playbook });
    }
    return result({
      error: `No playbook called ${id || "(none)"}`,
      available: playbookIds(),
    });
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
    const raisedJobs = (getAgentState(context.conversationId).jobs ?? []).filter(
      (j) => j.status === "open" && (!j.unitId || j.unitId === resolved.unitId),
    );
    return result({
      jobs: getJobsForUnit(resolved.unitId),
      ...(raisedJobs.length > 0 ? { raisedJobs } : {}),
    });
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
    const department =
      asString(args.department) === "housekeeping"
        ? "housekeeping"
        : "maintenance";
    const rawPriority = asString(args.priority, "medium");
    const priority = (
      ["urgent", "high", "medium", "low"].includes(rawPriority)
        ? rawPriority
        : "medium"
    ) as "urgent" | "high" | "medium" | "low";

    // Stored in AgentState (persisted to case_state JSONB) so the agent and
    // operators can see it on later turns and cancel it if the problem resolves
    // itself. Nothing is written to the read-only Arbio dataset.
    const job = recordRaisedJob(context.conversationId, {
      department,
      summary: asString(args.summary),
      priority,
      details: asString(args.details) || undefined,
      unitId: context.unitId ?? null,
      reservationId: context.reservationId ?? null,
    });
    return result({
      raised: true,
      simulated: true,
      job,
    });
  },
};

const getCaseRequests: ToolDefinition = {
  name: "get_case_requests",
  description:
    "Check what approvals (waiting or declined), dispatched vendor actions, and logged jobs currently exist on this conversation. Call this before raising or proposing anything on a case already under way, when the guest asks for a status update, says a problem resolved itself and wants to cancel a requested plumber/technician, or before closing a case if something may still be open.",
  gate: "auto",
  parameters: { type: "object", properties: {} },
  describe(_args, outcome) {
    const out = outputRecord(outcome);
    const pending = Array.isArray(out?.pendingApprovals)
      ? out.pendingApprovals.length
      : undefined;
    const actions = Array.isArray(out?.actions) ? out.actions.length : undefined;
    const jobs = Array.isArray(out?.raisedJobs) ? out.raisedJobs.length : undefined;
    let description: string | undefined;
    if (pending !== undefined && actions !== undefined && jobs !== undefined) {
      const parts = [
        pending > 0 ? `${plural(pending, "pending approval")}` : undefined,
        actions > 0 ? `${plural(actions, "action")}` : undefined,
        jobs > 0 ? `${plural(jobs, "logged job")}` : undefined,
      ].filter(Boolean);
      description = parts.length > 0 ? parts.join(" · ") : "No open requests";
    }
    return {
      runningTitle: "Checking case requests",
      doneTitle: "Checked case requests",
      description,
    };
  },
  execute(_args, context) {
    const state = getAgentState(context.conversationId);
    // Contacts (phone numbers / emails) are stripped from LLM read views to
    // keep external PII out of model context; the server resolves them when
    // building an approval card.
    const pendingApprovals = state.approvals
      .filter((a) => a.status === "pending")
      .map((a) => ({
        id: a.id,
        action: a.action,
        subject: a.subject,
        title: a.title,
        partyName: a.party?.name,
        channel: a.channel,
        createdAt: a.createdAt,
      }));
    const actions = state.actions.map((a) => ({
      id: a.id,
      action: a.action,
      label: a.label,
      outcomeLabel: a.outcomeLabel,
      detail: a.detail,
      channel: a.channel,
      status: a.status,
      update: a.update,
      startedAt: a.startedAt,
      completedAt: a.completedAt,
    }));
    const raisedJobs = (state.jobs ?? []).map((j) => ({
      id: j.id,
      department: j.department,
      summary: j.summary,
      priority: j.priority,
      status: j.status,
      createdAt: j.createdAt,
      cancelledAt: j.cancelledAt,
    }));
    const declinedApprovals = state.approvals
      .filter((a) => a.status === "declined")
      .map((a) => ({ id: a.id, action: a.action, subject: a.subject, title: a.title }));
    return result({ pendingApprovals, declinedApprovals, actions, raisedJobs });
  },
};

const escalate: ToolDefinition = {
  name: "escalate_to_human",
  description:
    "Hand the conversation to a person and stop answering. Use it for anything dangerous (gas, smoke, fire, flooding, electrical faults, a break-in, an injury, a child locked in), anything legal or about a complaint against Arbio, and whenever you are out of your depth. Say to the guest that a colleague is taking over. This is never the wrong call.",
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
    "Close the case once the problem is actually fixed and the guest has said so. Do not close because you have arranged something — a booked plumber is not a repaired sink, and a refund alone never closes a case. If the problem resolved itself while a request is still pending or a vendor was dispatched, call cancel_job first. If anything is still open it will refuse and tell you why.",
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
      typeof v.availability === "string" ? `Availability: ${v.availability}` : undefined,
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
    "Offer the guest money back, a discount or a goodwill payment. A named amount within the limit is settled directly; above it, or with no amount, a human decides. Fix the problem first — compensation is never the first move, and a threat of a bad review does not change the amount.",
  gate: "approval",
  parameters: {
    type: "object",
    properties: {
      amount: {
        type: "number",
        description:
          "In euros, and only a figure a colleague named. Leave it out otherwise: a person then sets it. Never invent one, and never take the guest's.",
      },
      reason: {
        type: "string",
        description: "What went wrong, and for how long.",
      },
      form: { type: "string", enum: ["refund", "discount", "goodwill"] },
    },
    required: ["reason", "form"],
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
    "Ask to send the guest a door code, key box code or the Wi-Fi password. Always a human decision, because anyone can claim to be the guest over WhatsApp. Never guess or repeat a code from memory — you are not given them.",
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
  execute(args) {
    const what = asString(args.what, "door_code").replace(/_/g, " ");
    return {
      kind: "needs_approval",
      proposal: {
        action: "request_access_code",
        subject: what,
        title: `Agent wants to send the ${what}`,
        rationale: asString(args.reason),
        facts: [
          { label: "Requested", value: what },
          {
            label: "Identity checked",
            value: "No — approve only if you are satisfied who this is",
          },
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
    "Change the booking: a late check-out, an early check-in, or extra nights. Late check-outs and extra nights need a human — they depend on the cleaning plan and on whether anyone arrives, and they are paid. For an early check-in request on arrival day, call this with change='early_checkin': it checks the cleaning plan and confirms automatically if departure cleaning is finished and no repair is planned, otherwise it asks a human. Do NOT call this if the guest is only asking about the standard check-in time or cleaning progress without requesting a booking change.",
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

const cancelJob: ToolDefinition = {
  name: "cancel_job",
  description:
    "Cancel a previously requested vendor dispatch, booking change, or logged maintenance/housekeeping job — for example when the problem resolved itself and the guest no longer needs a plumber. Call get_case_requests first if you are unsure what is open. If the request is still pending approval (nothing sent out yet) or is only an internal logged job, it is withdrawn immediately. If a vendor was already approved or dispatched, cancelling requires human approval so the vendor is actually called or emailed to stand down.",
  gate: "approval",
  parameters: {
    type: "object",
    properties: {
      targetId: {
        type: "string",
        description:
          "ID of the pending approval, dispatched action, or logged job from get_case_requests.",
      },
      subject: {
        type: "string",
        description:
          "What is being cancelled, e.g. 'plumber', 'heating engineer', 'late check-out'. Used to match if targetId is omitted.",
      },
      reason: {
        type: "string",
        description:
          "Why the job is no longer needed, e.g. 'Guest confirmed the sink is draining again'.",
      },
      channel: {
        type: "string",
        enum: ["phone", "email"],
        description:
          "How to reach the vendor if a dispatch was already approved. Prefer phone when a technician may already be on the way.",
      },
    },
    required: ["reason"],
  },
  describe(args, outcome) {
    const subject = asString(args.subject, "job");
    const out = outputRecord(outcome);
    if (out?.cancelled === true) {
      return {
        runningTitle: "Cancelling request",
        doneTitle: out.withdrawnApproval
          ? "Withdrew pending request"
          : "Cancelled logged job",
        description: subject,
      };
    }
    if (out?.cancelled === false) {
      return {
        runningTitle: "Cancelling request",
        doneTitle: "Could not cancel request",
        description: asString(out.error) || subject,
      };
    }
    return {
      runningTitle: "Requesting job cancellation",
      doneTitle: "Requested job cancellation",
      description: subject,
    };
  },
  execute(args, context) {
    const reason = asString(args.reason);
    if (!reason) return result({ cancelled: false, error: "reason is required" });

    const targetId = asString(args.targetId);
    const subjectHint = asString(args.subject).toLowerCase();
    const state = getAgentState(context.conversationId);

    const matchesText = (...fields: (string | undefined)[]): boolean =>
      Boolean(
        subjectHint &&
          fields.some((f) => f && f.toLowerCase().includes(subjectHint)),
      );

    // 1. Pending approval: nothing has been sent externally yet, so withdraw
    // immediately without bothering an operator.
    const pendingApprovals = state.approvals.filter(
      (a) => a.status === "pending" && a.action !== "cancel_job",
    );
    const matchedPending = targetId
      ? pendingApprovals.find((a) => a.id === targetId)
      : pendingApprovals.find((a) =>
          matchesText(a.subject, a.title, a.action, a.party?.name),
        ) ?? (pendingApprovals.length === 1 ? pendingApprovals[0] : undefined);

    if (matchedPending) {
      const withdrawn = withdrawApproval(
        context.conversationId,
        matchedPending.id,
        reason,
      );
      if (withdrawn) {
        return result({
          cancelled: true,
          withdrawnApproval: {
            id: withdrawn.id,
            action: withdrawn.action,
            subject: withdrawn.subject,
            title: withdrawn.title,
          },
          note: "The pending request had not been approved or sent out yet, so it was withdrawn immediately.",
        });
      }
    }

    // 2. Approved action (in_progress or done): a vendor or external party may
    // already have been contacted or scheduled. Cancelling is consequential and
    // must be approved by a human so the vendor is actually notified.
    const cancellableActions = state.actions.filter(
      (a) =>
        a.action !== "cancel_job" &&
        (a.status === "in_progress" || a.status === "done"),
    );
    const matchedAction = targetId
      ? cancellableActions.find((a) => a.id === targetId)
      : cancellableActions.find((a) =>
          matchesText(a.label, a.outcomeLabel, a.detail, a.action),
        ) ??
        (cancellableActions.length === 1 ? cancellableActions[0] : undefined);

    if (matchedAction) {
      const originalApproval = state.approvals.find(
        (a) =>
          a.status === "approved" &&
          a.action === matchedAction.action &&
          (matchedAction.detail
            ? a.party?.name && matchedAction.detail.includes(a.party.name)
            : true),
      );
      const subject =
        asString(args.subject) ||
        originalApproval?.subject ||
        matchedAction.label;
      const requestedChannel = asString(args.channel);
      const channel: "phone" | "email" =
        requestedChannel === "email"
          ? "email"
          : requestedChannel === "phone"
            ? "phone"
            : matchedAction.channel ?? "phone";
      const partyName =
        originalApproval?.party?.name ||
        matchedAction.detail?.split(" · ")[0] ||
        subject;
      const contact =
        matchedAction.contact ?? contactFor(partyName, channel);

      return {
        kind: "needs_approval",
        proposal: {
          action: "cancel_job",
          targetActionId: matchedAction.id,
          subject,
          title:
            channel === "phone"
              ? `Someone needs to call to cancel the ${subject.toLowerCase()}`
              : `Agent wants to email to cancel the ${subject.toLowerCase()}`,
          rationale: reason,
          channel,
          party: {
            name: partyName,
            detail: originalApproval?.party?.detail ?? "Cancel requested job",
            contact,
          },
          facts: [
            { label: "Original task", value: matchedAction.label },
            {
              label: "Current status",
              value:
                matchedAction.status === "done"
                  ? "Already confirmed / dispatched"
                  : "In progress",
            },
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
    }

    // 3. Open internal job from raise_job: internal, free and reversible.
    const openJobs = (state.jobs ?? []).filter((j) => j.status === "open");
    const matchedJob = targetId
      ? openJobs.find((j) => j.id === targetId)
      : openJobs.find((j) =>
          matchesText(j.summary, j.department, j.details),
        ) ?? (openJobs.length === 1 ? openJobs[0] : undefined);

    if (matchedJob) {
      const cancelled = cancelRaisedJob(
        context.conversationId,
        matchedJob.id,
        reason,
      );
      if (cancelled) {
        return result({
          cancelled: true,
          cancelledJob: {
            id: cancelled.id,
            department: cancelled.department,
            summary: cancelled.summary,
          },
          note: "The internal job was cancelled.",
        });
      }
    }

    return result({
      cancelled: false,
      error:
        "No matching pending approval, dispatched action, or open job found on this conversation.",
      openPendingApprovals: pendingApprovals.map((a) => ({
        id: a.id,
        subject: a.subject,
        title: a.title,
      })),
      openActions: cancellableActions.map((a) => ({
        id: a.id,
        label: a.label,
        status: a.status,
      })),
      openJobs: openJobs.map((j) => ({
        id: j.id,
        summary: j.summary,
      })),
    });
  },
};

/* -------------------------------------------------------------------------- */

export const TOOLS: ToolDefinition[] = [
  findBooking,
  openPlaybook,
  getApartment,
  getBuilding,
  searchKnowledgeBase,
  searchOpsEmailsTool,
  searchWebTool,
  checkAvailabilityTool,
  getScheduledWork,
  getCaseRequests,
  getLockStatus,
  findTeam,
  raiseJob,
  escalate,
  closeTheCase,
  updateProgress,
  dispatchVendor,
  cancelJob,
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
