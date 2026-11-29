import type { AgentStep, CasePhase, Conversation } from "@/lib/domain/types";

/**
 * Fixture data for the dashboard.
 *
 * Stand-in for the live WhatsApp feed so the UI can be built and demoed
 * without a provider account. Replaced wholesale once the message store
 * exists — nothing here is imported outside the dashboard.
 */

const TODAY = "2026-11-28";
const at = (time: string) => `${TODAY}T${time}:00+01:00`;

function sampleSteps(count: number): AgentStep[] {
  const all: AgentStep[] = [
    {
      id: "step-1",
      tool: "find_booking",
      runningTitle: "Looking up booking",
      doneTitle: "Looked up booking",
      description: "Nina Kowalski · Berlin Terrasse",
      status: "done",
      startedAt: at("16:32"),
      completedAt: at("16:32"),
    },
    {
      id: "step-2",
      tool: "load_playbook",
      runningTitle: "Checking Arbio guidelines",
      doneTitle: "Checked Arbio guidelines",
      description: "Broken appliance or fault",
      status: "done",
      startedAt: at("16:32"),
      completedAt: at("16:32"),
    },
    {
      id: "step-3",
      tool: "get_apartment",
      runningTitle: "Checking apartment details",
      doneTitle: "Checked apartment details",
      description: "Berlin Terrasse · Floor 2",
      status: "done",
      startedAt: at("16:32"),
      completedAt: at("16:32"),
    },
    {
      id: "step-4",
      tool: "raise_job",
      runningTitle: "Logging maintenance job",
      doneTitle: "Logged maintenance job",
      description: "Leaking bathroom sink (high)",
      status: "done",
      startedAt: at("16:32"),
      completedAt: at("16:32"),
    },
    {
      id: "step-5",
      tool: "dispatch_vendor",
      runningTitle: "Requesting vendor dispatch",
      doneTitle: "Requested vendor dispatch",
      description: "Call plumber · Müller Sanitär",
      status: "done",
      startedAt: at("16:32"),
      completedAt: at("16:32"),
    },
  ];
  return all.slice(0, count);
}

/**
 * The sample steps as two stages: the first three lookups investigate, the
 * rest arrange the fix. Whichever stage holds the last step is the open one.
 */
function samplePhases(steps: AgentStep[]): CasePhase[] {
  if (steps.length === 0) return [];
  const investigating = steps.slice(0, 3);
  const arranging = steps.slice(3);
  const phases: CasePhase[] = [
    {
      id: "phase-1",
      title: "Investigating the leak",
      status: arranging.length > 0 ? "done" : "open",
      startedAt: at("16:32"),
      completedAt: arranging.length > 0 ? at("16:32") : undefined,
      steps: investigating,
    },
  ];
  if (arranging.length > 0) {
    phases.push({
      id: "phase-2",
      title: "Arranging a plumber",
      status: "open",
      startedAt: at("16:32"),
      steps: arranging,
    });
  }
  return phases;
}

/** The conversation the demo opens on: the blocked sink at the Nauen flat. */
const nauen: Conversation = {
  id: "nauen-rental-issue",
  title: "Nauen Rental Issue",
  status: "needs_attention",
  unread: true,
  mode: "auto",
  details: {
    property: "Berlin Terrasse",
    tenantName: "Nina Kowalski",
    checkInOut: "27 Nov – 01 Dec",
  },
  messages: [
    {
      id: "m1",
      kind: "text",
      author: "tenant",
      body: "Sink is broken.",
      sentAt: at("16:32"),
    },
    {
      id: "m2",
      kind: "text",
      author: "agent",
      body: "Can you send a photo? I am happy to help with your issue.",
      sentAt: at("16:32"),
    },
    {
      id: "m3",
      kind: "image",
      author: "tenant",
      url: "/mock/bathroom.png",
      alt: "Bathroom of the Berlin Terrasse apartment, sent by the guest",
      sentAt: at("16:32"),
    },
    {
      id: "m4",
      kind: "text",
      author: "tenant",
      body: "Here is a photo",
      sentAt: at("16:32"),
    },
  ],
  approval: {
    id: "a1",
    action: "request_vendor",
    subject: "Plumber",
    title: 'Agent wants to contact "Plumber"',
    rationale:
      "The guest reported water collecting below the sink and supplied a photo. This likely requires an on-site professional.",
    party: { name: "Müller Sanitär", detail: "4.8 km away" },
    facts: [
      { label: "Price", value: "On Request" },
      { label: "Estimated Call Time", value: "1 hour" },
    ],
    status: "pending",
  },
  activeActions: [],
  steps: sampleSteps(5),
  phases: samplePhases(sampleSteps(5)),
};

/** Titles for the remaining conversations, matching the design. */
const OTHERS: { title: string; property: string; tenant: string }[] = [
  {
    title: "Bitterfeld-Wolfen Booking Concern",
    property: "Goitzsche Loft",
    tenant: "Tomasz Lange",
  },
  {
    title: "Güstrow Guest Inquiry",
    property: "Schlossgarten Suite",
    tenant: "Hannah Vogt",
  },
  {
    title: "Emden Accommodation Problem",
    property: "Hafenblick 3",
    tenant: "Sofia Brandt",
  },
  {
    title: "Kiel Reservation Question",
    property: "Förde Apartments",
    tenant: "Jonas Reimer",
  },
  {
    title: "Cottbus Check-in Issue",
    property: "Spreewald Hof",
    tenant: "Mira Jansen",
  },
  {
    title: "Freiburg Service Request",
    property: "Dreisam Studio",
    tenant: "Luca Hofer",
  },
  {
    title: "Lübeck Customer Feedback",
    property: "Altstadt Giebel",
    tenant: "Elena Sartori",
  },
];

function placeholder(
  idPrefix: string,
  title: string,
  property: string,
  tenant: string,
  status: Conversation["status"],
  unread: boolean,
  doneCount: number,
): Conversation {
  return {
    id: `${idPrefix}-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    title,
    status,
    unread,
    mode: "auto",
    details: {
      property,
      tenantName: tenant,
      checkInOut: "27 Nov – 01 Dec",
    },
    messages: [
      {
        id: `${idPrefix}-m1`,
        kind: "text",
        author: "tenant",
        body: "Hi, I have a question about my stay.",
        sentAt: at("14:02"),
      },
      {
        id: `${idPrefix}-m2`,
        kind: "text",
        author: "agent",
        body: "Of course — tell me what is going on and I will take a look.",
        sentAt: at("14:03"),
      },
    ],
    activeActions: [],
    steps: sampleSteps(Math.min(doneCount, 5)),
    phases: samplePhases(sampleSteps(Math.min(doneCount, 5))),
  };
}

export const CONVERSATIONS: Conversation[] = [
  nauen,
  placeholder(
    "na",
    OTHERS[0].title,
    OTHERS[0].property,
    OTHERS[0].tenant,
    "needs_attention",
    true,
    1,
  ),
  placeholder(
    "na",
    OTHERS[1].title,
    OTHERS[1].property,
    OTHERS[1].tenant,
    "needs_attention",
    true,
    1,
  ),
  ...OTHERS.slice(2).map((o, i) =>
    placeholder(
      "og",
      o.title,
      o.property,
      o.tenant,
      "ongoing",
      false,
      2 + (i % 3),
    ),
  ),
  placeholder(
    "cl",
    nauen.title,
    "Berlin Terrasse",
    "Nina Kowalski",
    "closed",
    false,
    6,
  ),
  ...OTHERS.map((o) =>
    placeholder("cl", o.title, o.property, o.tenant, "closed", false, 6),
  ),
];

/** The conversation the dashboard selects on first load. */
export const DEFAULT_CONVERSATION_ID = nauen.id;
