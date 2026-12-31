/**
 * A YouTrack in memory with invented data, shaped after real answers. The tests call it in
 * process, and `fakeYouTrack.serve.ts` serves it so writes can be tried from the app.
 */
type Json = Record<string, any>;

export interface FakeRequest {
  readonly method: string;
  /** Without the `/api` prefix. */
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: any;
}

export interface FakeResponse {
  readonly status: number;
  readonly body?: unknown;
}

const T0 = 1_780_000_000_000;
const ANA = { id: "1-1", login: "ana", fullName: "Ana Prueba", avatarUrl: "/avatar/ana" };
const LEO = { id: "1-2", login: "leo", fullName: "Leo Ejemplo", avatarUrl: "/avatar/leo" };
const OLD = { id: "1-3", login: "old", fullName: "Cuenta Vieja", banned: true };

const state = (
  id: string,
  name: string,
  ordinal: number,
  isResolved = false,
  extra: Json = {},
) => ({
  $type: "StateBundleElement",
  id,
  name,
  ordinal,
  isResolved,
  ...extra,
});
/** Out of order on purpose: the bundle's order is `ordinal`, not where a value sits. */
export const STATES = [
  state("s1", "To do", 1),
  state("s4", "Done", 4, true),
  state("s2", "In progress", 2, false, { localizedName: "En curso" }),
  state("s3", "Old review", 3, false, { archived: true }),
];

const definition = (name: string, type: string) => ({ name, fieldType: { id: type } });
const stateField = (value: Json | null) => ({
  $type: "StateIssueCustomField",
  name: "State",
  value,
  projectCustomField: {
    emptyFieldText: "No state",
    field: definition("State", "state[1]"),
    bundle: { values: STATES },
  },
});
const assigneeField = (value: Json | null) => ({
  $type: "SingleUserIssueCustomField",
  name: "Assignee",
  value,
  projectCustomField: { field: definition("Assignee", "user[1]"), bundle: { values: [] } },
});
const priorityField = () => ({
  $type: "SingleEnumIssueCustomField",
  name: "Priority",
  value: { $type: "EnumBundleElement", id: "p1", name: "Major" },
  projectCustomField: { field: definition("Priority", "enum[1]"), bundle: { values: [] } },
});

const TAGS = [
  { id: "t1", name: "needs design", color: { id: "0", background: "#fff" } },
  { id: "t2", name: "blocked", color: { id: "7", background: "#f00" } },
  { id: "t3", name: "Blocked", color: { id: "0", background: "#fff" } },
];

export function fakeYouTrack() {
  const requests: FakeRequest[] = [];
  const issues = new Map<string, Json>();
  let clock = T0;
  let activity = 0;

  const add = (key: string, summary: string, fields: Json = {}) => {
    clock += 60_000;
    issues.set(key, {
      idReadable: key,
      summary,
      description: null,
      created: clock,
      updated: clock,
      resolved: null,
      reporter: ANA,
      tags: [],
      attachments: [],
      comments: [],
      activities: [],
      customFields: [priorityField(), stateField(STATES[0]!), assigneeField(null)],
      ...fields,
    });
  };

  add("DEMO-1", "Login button does nothing", {
    description: "It fails:\n\n![](shot one.png){width=70%}\n\nAsk @leo.",
    attachments: [{ name: "shot one.png", url: "/api/files/8-1?sign=abc&updated=1" }],
    tags: [TAGS[1]],
    customFields: [priorityField(), stateField(STATES[2]!), assigneeField(LEO)],
    comments: Array.from({ length: 120 }, (_, index) => ({
      id: `4-${index + 1}`,
      text: `Comment ${index + 1}`,
      created: T0 + index * 1_000,
      deleted: index === 118,
      author: index % 2 === 0 ? ANA : LEO,
      attachments: [],
    })),
  });
  add("DEMO-2", "Export to spreadsheet", {
    // Two people's tags, both shared, whose names differ in case only.
    tags: [TAGS[1], TAGS[2]],
    resolved: T0 + 500_000,
    customFields: [priorityField(), stateField(STATES[1]!), assigneeField(null)],
  });
  for (let index = 3; index <= 40; index += 1) add(`DEMO-${index}`, `Invented task ${index}`);
  // A project with neither state nor assignee, and one whose state follows a state machine.
  add("BARE-1", "An idea", { customFields: [priorityField()] });
  add("FLOW-1", "A request", {
    customFields: [
      {
        ...stateField(STATES[0]!),
        $type: "StateMachineIssueCustomField",
        possibleEvents: [
          { id: "start", presentation: "Start work" },
          { id: "drop", presentation: "Drop" },
        ],
      },
    ],
  });

  const record = (
    issue: Json,
    category: string,
    added: unknown,
    removed: unknown,
    field?: Json,
  ) => {
    activity += 1;
    clock += 1_000;
    issue["updated"] = clock;
    issue["activities"].unshift({
      id: `a-${activity}`,
      timestamp: clock,
      author: ANA,
      category: { id: category },
      field: field === undefined ? {} : { customField: field },
      added,
      removed,
    });
  };

  const setField = (issue: Json, change: Json) => {
    const field = issue["customFields"].find(
      (candidate: Json) => candidate["name"] === change["name"],
    );
    if (field === undefined) return bad(`Unknown field ${change["name"]}`);
    if (change["$type"] !== field["$type"]) return bad("Incompatible field type");
    const before = field["value"];
    if (change["event"] !== undefined) {
      if (!field["possibleEvents"]?.some((event: Json) => event["id"] === change["event"]["id"])) {
        return bad("No such event");
      }
      field["value"] = change["event"]["id"] === "start" ? STATES[2] : STATES[1];
    } else {
      const wanted = change["value"]?.["id"];
      const known = [...STATES, ANA, LEO] as Json[];
      field["value"] = wanted == null ? null : known.find((value) => value["id"] === wanted);
      if (field["value"] === undefined) return bad("Unknown value");
    }
    if (field["name"] === "State") issue["resolved"] = field["value"]?.isResolved ? clock : null;
    record(
      issue,
      "CustomFieldCategory",
      field["value"] ? [field["value"]] : [],
      before ? [before] : [],
      field["projectCustomField"]["field"],
    );
    return null;
  };

  const invalidQuery = (error: string): FakeResponse => ({
    status: 400,
    body: { error: "invalid_query", error_description: "Can't parse", error_children: [{ error }] },
  });

  /** Reads the searches this tracker writes, and refuses what the real one was seen to refuse. */
  const search = (text: string): FakeResponse => {
    const order = / sort by: (created|updated) desc$/u.exec(text);
    if (order === null || /\) sort by/u.test(text)) return invalidQuery("sort by");
    const [, typed, rest] = /^(?:\((.*)\) and )?(project: .*)$/u.exec(
      text.slice(0, order.index),
    ) ?? [undefined, undefined, ""];
    const clauses = rest!.split(" and ");
    let found = [...issues.values()];
    for (const clause of clauses) {
      const named = /^(project|for|tag|by|mentions): \{?([^}]*)\}?$/u.exec(clause);
      if (clause === "#Unresolved") found = found.filter((issue) => issue["resolved"] === null);
      else if (clause === "#Resolved") found = found.filter((issue) => issue["resolved"] !== null);
      else if (named?.[1] === "project") {
        if (![...issues.keys()].some((key) => key.startsWith(`${named[2]}-`))) {
          return invalidQuery("project");
        }
        found = found.filter((issue) => issue["idReadable"].startsWith(`${named[2]}-`));
      } else if (named?.[1] === "tag") {
        if (!TAGS.some((tag) => tag.name === named[2])) return invalidQuery("tag");
        found = found.filter((issue) =>
          issue["tags"].some((tag: Json) => tag["name"] === named[2]),
        );
      } else if (named?.[1] === "for") {
        const login = named[2] === "me" ? "ana" : named[2];
        if (login !== "ana" && login !== "leo") return invalidQuery("Assignee");
        found = found.filter((issue) =>
          issue["customFields"].some((field: Json) => field["value"]?.login === login),
        );
      } else if (named === null) return invalidQuery(clause);
    }
    if (typed !== undefined) {
      if (/[#:-] |[#:]\S*$/u.test(typed) && !typed.startsWith("issue id: ")) {
        return invalidQuery(typed);
      }
      const reference = /^issue id: (\S+) or (\d+)$/u.exec(typed);
      if (reference !== null && !issues.has(reference[1]!)) return invalidQuery(reference[1]!);
      const words = (reference?.[2] ?? typed).toLowerCase().split(/\s+/u);
      found = found.filter(
        (issue) =>
          issue["idReadable"] === reference?.[1] ||
          words.every((word) => issue["summary"].toLowerCase().includes(word)),
      );
    }
    return {
      status: 200,
      body: found
        .toSorted((a, b) => b[order[1]!] - a[order[1]!])
        .map((issue) => ({ ...issue, commentsCount: issue["comments"].length })),
    };
  };

  const answer = ({ method, path, query, body }: FakeRequest): FakeResponse => {
    const window = (items: ReadonlyArray<unknown>): FakeResponse => {
      const skip = Number(query.get("$skip") ?? 0);
      return { status: 200, body: items.slice(skip, skip + Number(query.get("$top") ?? 42)) };
    };
    if (path === "/users/me") return { status: 200, body: ANA };
    if (path === "/tags") return window(TAGS);
    if (path === "/admin/projects") {
      return window([
        { shortName: "DEMO", name: "Demo" },
        { shortName: "BARE", name: "Bare" },
        { shortName: "FLOW", name: "Flow" },
        { shortName: "GONE", name: "Gone", archived: true },
      ]);
    }
    const project = /^\/admin\/projects\/(\w+)(\/customFields)?$/u.exec(path);
    if (project !== null) {
      if (![...issues.keys()].some((key) => key.startsWith(`${project[1]}-`))) {
        return { status: 404, body: { error: "Not Found" } };
      }
      if (project[2] === undefined) return { status: 200, body: { id: `0-${project[1]}` } };
      return window([
        { id: "f1", field: definition("State", "state[1]") },
        ...(project[1] === "DEMO"
          ? [
              {
                id: "f2",
                field: definition("Assignee", "user[1]"),
                bundle: { aggregatedUsers: [ANA, LEO, OLD] },
              },
            ]
          : []),
      ]);
    }
    if (path === "/issues" && method === "GET") {
      const found = search(query.get("query") ?? "");
      return found.status === 200 ? window(found.body as unknown[]) : found;
    }
    if (path === "/issues") {
      const scope = String(body.project.id).slice(2);
      const count = [...issues.keys()].filter((key) => key.startsWith(`${scope}-`)).length;
      const key = `${scope}-${count + 1}`;
      add(key, body.summary, {
        description: body.description ?? null,
        tags: TAGS.filter((tag) => body.tags?.some((wanted: Json) => wanted["id"] === tag.id)),
      });
      for (const change of body.customFields ?? []) setField(issues.get(key)!, change);
      return { status: 200, body: { idReadable: key } };
    }
    const [, key, resource, id] = /^\/issues\/([^/]+)(?:\/(\w+))?(?:\/([^/]+))?$/u.exec(path) ?? [];
    const issue = issues.get(key?.toUpperCase() ?? "");
    if (issue === undefined) {
      return { status: 404, body: { error: "Not Found", error_description: `No ${key}` } };
    }
    if (resource === undefined && method === "GET") {
      return { status: 200, body: { ...issue, commentsCount: issue["comments"].length } };
    }
    if (resource === "activities") return window(issue["activities"]);
    if (resource === "comments" && method === "GET") return window(issue["comments"]);
    if (resource === "comments") {
      clock += 1_000;
      issue["comments"].push({ id: `4-${clock}`, text: body.text, created: clock, author: ANA });
    } else if (resource === "tags" && method === "DELETE") {
      const tag = issue["tags"].find((candidate: Json) => candidate["id"] === id);
      issue["tags"] = issue["tags"].filter((candidate: Json) => candidate !== tag);
      record(issue, "TagsCategory", [], [tag]);
    } else if (resource === "tags") {
      const tag = TAGS.find((candidate) => candidate.id === body.id);
      issue["tags"] = [...issue["tags"], tag];
      record(issue, "TagsCategory", [tag], []);
    } else {
      if (body.summary !== undefined) {
        record(issue, "SummaryCategory", body.summary, issue["summary"]);
        issue["summary"] = body.summary;
      }
      if (body.description !== undefined) issue["description"] = body.description;
      for (const change of body.customFields ?? []) {
        const refused = setField(issue, change);
        if (refused !== null) return refused;
      }
    }
    return { status: 200, body: {} };
  };

  return {
    requests,
    handle(request: FakeRequest): FakeResponse {
      requests.push(request);
      return answer(request);
    },
  };
}

function bad(description: string): FakeResponse {
  return { status: 400, body: { error: "Bad Request", error_description: description } };
}
