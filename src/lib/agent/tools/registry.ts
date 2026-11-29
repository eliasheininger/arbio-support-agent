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
  findPeople,
  findReservationsByPhone,
  getJobsForUnit,
  getLocksForUnit,
  getPropertyForUnit,
  getUnit,
  searchKnowledge,
} from "@/lib/arbio/queries";

import { loadPlaybook, PLAYBOOKS, playbookIds } from "../playbooks";
import {
  closeCase,
  getMode,
  recordHandover,
  suggestClose,
} from "../state";
import {
  asNumber,
  asString,
  type ToolContext,
  type ToolDefinition,
  type ToolOutcome,
} from "./types";

const result = (output: unknown): ToolOutcome => ({ kind: "result", output });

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
  const person = findPeople(name, 1)[0];
  const contacts = (person?.contacts ?? []) as {
    type?: string;
    value?: string;
  }[];
  return contacts.find((contact) => contact.type === channel)?.value;
}

/** Most tools act on the flat the guest is staying in. */
function unitIdFrom(args: Record<string, unknown>, context: ToolContext) {
  return asString(args.unitId) || context.unitId || "";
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
    "Details of the apartment: type, floor, where it is in the building, what is in it, heating and boiler, the fuse box, the Wi-Fi network name and where the router is, and the check-in steps. Door codes and the Wi-Fi password are NOT included — use request_access_code for those.",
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
  execute(args, context) {
    const unitId = unitIdFrom(args, context);
    if (!unitId)
      return result({
        error: "No apartment known yet. Call find_booking first.",
      });
    return result(getUnit(unitId) ?? { error: `No apartment ${unitId}` });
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
  execute(args, context) {
    const unitId = unitIdFrom(args, context);
    if (!unitId)
      return result({
        error: "No apartment known yet. Call find_booking first.",
      });
    return result(getPropertyForUnit(unitId) ?? { error: "No building found" });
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
  execute(args, context) {
    const query = asString(args.query);
    if (!query) return result({ error: "query is required" });
    const hits = searchKnowledge(query, { unitId: context.unitId });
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

const getScheduledWork: ToolDefinition = {
  name: "get_scheduled_work",
  description:
    "Cleaning and repair jobs for the apartment, most recent first: what is planned, what is finished, who is assigned and any notes they left. Check this before promising a check-in or check-out time, and before raising a repair that is already booked.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: { unitId: { type: "string" } },
  },
  execute(args, context) {
    const unitId = unitIdFrom(args, context);
    if (!unitId)
      return result({
        error: "No apartment known yet. Call find_booking first.",
      });
    return result({ jobs: getJobsForUnit(unitId) });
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
  execute(args, context) {
    const unitId = unitIdFrom(args, context);
    if (!unitId)
      return result({
        error: "No apartment known yet. Call find_booking first.",
      });
    return result({ locks: getLocksForUnit(unitId) });
  },
};

const findTeam: ToolDefinition = {
  name: "find_team_or_vendor",
  description:
    "Look up an Arbio team, a cleaning partner, a technician or an owner, with what they do and when they are reachable. Use it to work out who should handle something and whether they are available right now.",
  gate: "auto",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "e.g. 'plumber', 'cleaning', 'property management'.",
      },
    },
    required: ["query"],
  },
  execute(args) {
    const query = asString(args.query);
    if (!query) return result({ error: "query is required" });
    return result({ people: findPeople(query) });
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

/* -------------------------------------------------------------------------- */
/* Acting — gated. These never run; they ask.                                 */
/* -------------------------------------------------------------------------- */

const dispatchVendor: ToolDefinition = {
  name: "dispatch_vendor",
  description:
    "Ask to send a technician, plumber, electrician or locksmith to the apartment. Costs money and sends a person out, so a human approves it. Try to solve the problem remotely first and say what you tried. Calling this IS how you put the decision to Property Management — the approval is their review, and it is the only way a visit can ever be arranged. So when a confirmed fault needs somebody on site, call it. Do not stop at raising a job, and never tell the guest that arranging a visit is not something you can do. Not promising a time is different from not asking.",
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
      vendorName: {
        type: "string",
        description: "If find_team_or_vendor named one.",
      },
      estimatedCost: {
        type: "string",
        description: "If known, e.g. '180 EUR call-out plus hours'.",
      },
    },
    required: ["trade", "reason", "urgency", "channel"],
  },
  execute(args) {
    const trade = asString(args.trade, "Technician");
    const vendorName = asString(args.vendorName);
    const channel = args.channel === "email" ? "email" : "phone";
    const contact = vendorName ? contactFor(vendorName, channel) : undefined;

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
          name: vendorName || trade,
          detail: vendorName ? trade : "No vendor chosen yet",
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
      reason: { type: "string" },
    },
    required: ["change", "detail"],
  },
  execute(args, context) {
    const rawChange = asString(args.change, "late_checkout");
    const change = rawChange.replace(/_/g, " ");

    // HOW_WE_WORK.md §2: on the arrival day, once the cleaner has closed the
    // departure cleaning and no repair is planned, the guest is told the flat
    // is ready — automatically, today, with no human in it. Gating that would
    // be us being more cautious than Arbio asked for.
    if (rawChange === "early_checkin" && context.unitId) {
      const today = snapshotNow().toISOString().slice(0, 10);
      const todaysJobs = getJobsForUnit(context.unitId, 30).filter(
        (job) => job.scheduledDate === today,
      );
      const cleaning = todaysJobs.find(
        (job) =>
          job.department === "housekeeping" || job.department === "cleaning",
      );
      const repairPlanned = todaysJobs.some(
        (job) =>
          job.department === "maintenance" &&
          job.status?.toLowerCase() !== "finished",
      );
      const cleaningDone =
        cleaning !== undefined &&
        (cleaning.status?.toLowerCase() === "finished" ||
          Boolean(cleaning.finishedAt));

      if (cleaningDone && !repairPlanned) {
        const beforeNoon = snapshotNow().getHours() < 12;
        return result({
          earlyCheckInAvailable: true,
          tellGuest: beforeNoon
            ? "The apartment is ready from 12:00."
            : "The apartment is ready now.",
          basis: `Departure cleaning finished${cleaning?.finishedAt ? ` at ${cleaning.finishedAt}` : ""}, no repair planned today.`,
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
  openPlaybook,
  getApartment,
  getBuilding,
  searchKnowledgeBase,
  getScheduledWork,
  getLockStatus,
  findTeam,
  raiseJob,
  escalate,
  closeTheCase,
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
