/**
 * YouTrack as an issue tracker. A scope is a project's short name (`ENG`) and an issue key its
 * readable id (`ENG-123`). Fields and states belong to each project, so which states exist,
 * which of them close an issue and whether anyone can be assigned are read with every issue.
 */
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type {
  IssueActor,
  IssueCapabilities,
  IssueComment,
  IssueEvent,
  IssueInvolvement,
  IssueState,
  StandaloneIssueTrackerDescriptor,
} from "@t3tools/contracts/issue";
import type {
  IssueTrackerError,
  StandaloneIssueTrackerApi,
  TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";

import { withFileUrls, withoutFileUrls } from "./attachments.ts";
import {
  instanceBase,
  instanceWorkspace,
  parseYouTrackIssueUrl,
  projectOfKey,
  YOUTRACK_HOST,
} from "./instance.ts";
import * as YouTrackApi from "./YouTrackApi.ts";

const DESCRIPTOR: StandaloneIssueTrackerDescriptor = {
  tracker: YouTrackApi.KIND,
  displayName: "YouTrack",
  // Every instance, self-hosted included; the one this server reads is part of the credential.
  host: YOUTRACK_HOST,
  scopeNoun: "project",
  credential: {
    label: "Permanent token",
    helpUrl: "https://www.jetbrains.com/help/youtrack/cloud/manage-permanent-token.html",
    fields: [{ key: "instance", label: "Address", placeholder: "yourteam.youtrack.cloud" }],
  },
};

/** YouTrack has reactions on comments but none on the issue itself, so it declares none. */
const CAPABILITIES: IssueCapabilities = {
  create: true,
  edit: true,
  comment: true,
  labels: true,
  assignees: true,
  reactions: false,
  templates: false,
  linkedPullRequests: false,
  events: true,
  search: true,
};

const COMMENTS_PAGE = 50;
const SUMMARIES_CONCURRENCY = 6;

const iso = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

const sameText = (a: string | null | undefined, b: string) =>
  a != null && a.trim().toLowerCase() === b.trim().toLowerCase();

function toActor(
  user: Pick<YouTrackApi.YouTrackUser, "login" | "fullName" | "avatarUrl">,
  base: string,
): IssueActor {
  return {
    login: user.login,
    name: user.fullName ?? null,
    // YouTrack writes its own files' addresses relative to the server.
    avatarUrl: user.avatarUrl ? new URL(user.avatarUrl, base).href : null,
  };
}

const actorOf = (user: YouTrackApi.YouTrackUser | null | undefined, base: string) =>
  user == null ? null : toActor(user, base);

function valuesOf(
  value: YouTrackApi.YouTrackFieldValues | null | undefined,
): ReadonlyArray<YouTrackApi.YouTrackFieldValue> {
  if (value === null || typeof value !== "object") return [];
  return Array.isArray(value) ? value : [value as YouTrackApi.YouTrackFieldValue];
}

const typeOf = (field: YouTrackApi.YouTrackFieldDefinition | null | undefined) =>
  field?.fieldType?.id ?? "";

const isAssigneeField = (field: YouTrackApi.YouTrackFieldDefinition | null | undefined) =>
  typeOf(field).startsWith("user") &&
  (sameText(field?.name, "Assignee") || sameText(field?.localizedName, "Assignee"));

const definitionOf = (field: YouTrackApi.YouTrackCustomField) => field.projectCustomField?.field;

/** The field that says where the issue stands. A project may have none, or name it anything. */
function stateFieldOf(issue: YouTrackApi.YouTrackIssue) {
  const fields = (issue.customFields ?? []).filter((field) =>
    typeOf(definitionOf(field)).startsWith("state"),
  );
  return fields.find((field) => sameText(field.name, "State")) ?? fields[0];
}

const assigneeFieldOf = (issue: YouTrackApi.YouTrackIssue) =>
  (issue.customFields ?? []).find((field) => isAssigneeField(definitionOf(field)));

const nameOf = (value: YouTrackApi.YouTrackFieldValue) =>
  value.localizedName?.trim() || value.name?.trim() || value.id?.trim() || "?";

const toState = (value: YouTrackApi.YouTrackFieldValue): IssueState => ({
  category: value.isResolved === true ? "closed" : "open",
  name: nameOf(value),
});

/** Where the issue stands. YouTrack alone decides `resolved`, which can weigh several fields. */
function currentState(issue: YouTrackApi.YouTrackIssue): IssueState {
  const category = issue.resolved == null ? "open" : "closed";
  const field = stateFieldOf(issue);
  const [value] = valuesOf(field?.value);
  if (value !== undefined) return { category, name: nameOf(value) };
  const empty = field?.projectCustomField?.emptyFieldText?.trim();
  return { category, name: empty || (category === "open" ? "Open" : "Resolved") };
}

const eventName = (event: {
  readonly id: string;
  readonly presentation?: string | null | undefined;
}) => event.presentation?.trim() || event.id;

/**
 * Every state on offer, open ones first and each half in the project's own order. A field run by
 * a state machine offers moves instead, whose destination YouTrack does not tell.
 */
function toStates(issue: YouTrackApi.YouTrackIssue): IssueState[] {
  const field = stateFieldOf(issue);
  if (field === undefined) return [];
  const current = currentState(issue);
  const offered =
    field.possibleEvents != null
      ? field.possibleEvents.map((event): IssueState => ({
          category: "open",
          name: eventName(event),
        }))
      : (field.projectCustomField?.bundle?.values ?? [])
          .filter((value) => value.archived !== true)
          .toSorted((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0))
          .map(toState);
  if (offered.length === 0) return [];
  const states = offered.some((state) => state.name === current.name)
    ? offered
    : [current, ...offered];
  return states.toSorted(
    (a, b) => Number(a.category === "closed") - Number(b.category === "closed"),
  );
}

const toLabel = (tag: YouTrackApi.YouTrackTag) => ({
  name: tag.name.trim() || tag.id,
  // Style 0 is YouTrack's "no color", which it still reports as white. Clients read six digits.
  color:
    tag.color?.id === "0"
      ? null
      : (tag.color?.background?.replace(/^#(.)(.)(.)$/u, "#$1$1$2$2$3$3") ?? null),
});

function toSummary(issue: YouTrackApi.YouTrackIssue, base: string): TrackerIssueSummary {
  return {
    key: issue.idReadable,
    displayKey: issue.idReadable,
    title: issue.summary?.trim() || issue.idReadable,
    url: `${base}/issue/${issue.idReadable}`,
    author: actorOf(issue.reporter, base),
    state: currentState(issue),
    createdAt: iso(issue.created),
    updatedAt: iso(issue.updated),
    closedAt: issue.resolved == null ? null : iso(issue.resolved),
    assignees: valuesOf(assigneeFieldOf(issue)?.value).flatMap(({ login, ...user }) =>
      login == null ? [] : [toActor({ ...user, login }, base)],
    ),
    labels: (issue.tags ?? []).map(toLabel),
    commentCount: issue.commentsCount ?? 0,
  };
}

const filesOf = (
  attachments: ReadonlyArray<YouTrackApi.YouTrackAttachment> | null | undefined,
  base: string,
) =>
  (attachments ?? []).flatMap(({ name, url }) =>
    url == null ? [] : [{ name, url: new URL(url, base).href }],
  );

function toComment(comment: YouTrackApi.YouTrackComment, issueUrl: string, base: string) {
  return {
    id: comment.id,
    author: actorOf(comment.author, base),
    body: withFileUrls(comment.text ?? "", filesOf(comment.attachments, base)),
    createdAt: iso(comment.created),
    url: `${issueUrl}#focus=Comments-${comment.id}.0-0`,
  } satisfies IssueComment;
}

/** Oldest first. A change to any other field has no word in the common vocabulary. */
function toEvents(history: ReadonlyArray<YouTrackApi.YouTrackActivity>, base: string) {
  const events: IssueEvent[] = [];
  for (const activity of history.toReversed()) {
    const add = (kind: IssueEvent["kind"], detail: string | null | undefined, suffix = "") =>
      events.push({
        id: `${activity.id}${suffix}`,
        kind,
        actor: actorOf(activity.author, base),
        createdAt: iso(activity.timestamp),
        detail: detail?.trim() || null,
      });
    const added = valuesOf(activity.added);
    const removed = valuesOf(activity.removed);
    const each = (kind: IssueEvent["kind"], values: typeof added) => {
      for (const [index, value] of values.entries()) {
        add(kind, value.fullName ?? value.name ?? value.login, `:${kind}${index}`);
      }
    };
    const field = activity.field?.customField;
    if (activity.category.id === "SummaryCategory") {
      if (typeof activity.added === "string") add("renamed", activity.added);
    } else if (activity.category.id === "TagsCategory") {
      each("labeled", added);
      each("unlabeled", removed);
    } else if (typeOf(field).startsWith("state")) {
      const [to] = added;
      const closed = to?.isResolved === true;
      const wasClosed = removed[0]?.isResolved === true;
      const kind = closed === wasClosed ? "state-changed" : closed ? "closed" : "reopened";
      add(kind, to === undefined ? null : nameOf(to));
    } else if (isAssigneeField(field)) {
      each("unassigned", removed);
      each("assigned", added);
    }
  }
  return events;
}

/** A name inside a search, where braces hold spaces together and cannot be escaped. */
const braced = (value: string) => `{${value.replace(/[{}]/gu, "")}}`;

function involvementClause(involvement: IssueInvolvement): string | null {
  switch (involvement) {
    case "assigned":
      return "for: me";
    case "authored":
      return "by: me";
    case "mentioned":
      return "mentions: me";
    case "all":
      return null;
  }
}

/**
 * Whether the text stays inside the parentheses put around it. YouTrack reads one that is quoted or
 * braced as plain text, and a stray quote swallows the rest of the search, project and all. So
 * quotes and braces must close and hold nothing that opens or closes, apostrophes aside.
 */
function staysInside(text: string): boolean {
  const bare = text
    .replace(/(?<=\p{L})['’](?=\p{L})/gu, "")
    .replace(/"[^"'‘’“”«»\\(){}]*"|\{[^"'‘’“”«»\\(){}]*\}/gu, "");
  if (/["'‘’“”«»\\{}]/u.test(bare)) return false;
  let depth = 0;
  for (const char of bare) {
    if (char === "(") depth += 1;
    if (char === ")" && (depth -= 1) < 0) return false;
  }
  return depth === 0;
}

/**
 * The ways to ask for a text, best first; YouTrack refuses a whole search it cannot parse. What
 * was typed goes first as a YouTrack search (`State: Fixed`), then as its bare words.
 */
function textClauses(project: string, text: string): ReadonlyArray<string> {
  const reference = new RegExp(`^(?:${project}-|#)?([1-9]\\d*)$`, "iu").exec(text)?.[1];
  const plain = (text.match(/[\p{L}\p{N}_]+/gu) ?? []).join(" ");
  return [
    ...(reference === undefined ? [] : [`(issue id: ${project}-${reference} or ${reference})`]),
    ...(staysInside(text) ? [`(${text})`] : []),
    ...(plain.length === 0 ? [] : [`(${plain})`]),
  ];
}

const cursorOf = (cursor: string | undefined) =>
  cursor !== undefined && /^\d+$/u.test(cursor) ? Number(cursor) : 0;

export const make: Effect.Effect<StandaloneIssueTrackerApi, never, YouTrackApi.YouTrackApi> =
  Effect.gen(function* () {
    const youtrack = yield* YouTrackApi.YouTrackApi;

    const requireKey = (operation: string, key: string) =>
      projectOfKey(key.trim()) === null
        ? Effect.fail(
            YouTrackApi.fail(operation, "not-found", `"${key}" is not a YouTrack issue id.`),
          )
        : Effect.succeed(key.trim());

    /** The key a write names, refused unless it is one of the bound project's. */
    const requireProjectKey = Effect.fn("YouTrackIssueTracker.requireProjectKey")(function* (
      operation: string,
      input: { readonly scope: string; readonly key: string },
    ) {
      const key = yield* requireKey(operation, input.key);
      if (!sameText(projectOfKey(key), input.scope)) {
        return yield* YouTrackApi.fail(
          operation,
          "failed",
          `${key} does not belong to YouTrack project ${input.scope}.`,
        );
      }
      return key;
    });

    /**
     * The tags a write names. Two people can each own a tag of the same name, so the ones the
     * issue already carries win. A new name is refused: a tag made here would be private.
     */
    const tagIds = Effect.fn("YouTrackIssueTracker.tagIds")(function* (
      operation: string,
      labels: ReadonlyArray<string>,
      carried: ReadonlyArray<YouTrackApi.YouTrackTag> = [],
    ): Effect.fn.Return<ReadonlyArray<string>, IssueTrackerError> {
      const find = (tags: ReadonlyArray<YouTrackApi.YouTrackTag>, label: string) =>
        tags.find((tag) => sameText(tag.name, label));
      if (labels.every((label) => find(carried, label) !== undefined)) {
        return labels.map((label) => find(carried, label)!.id);
      }
      const { items } = yield* youtrack.tags;
      return yield* Effect.forEach(labels, (label) => {
        const tag = find(carried, label) ?? find(items, label);
        return tag === undefined
          ? Effect.fail(
              YouTrackApi.fail(
                operation,
                "failed",
                `YouTrack has no tag "${label}" this account can use. Create it there first.`,
              ),
            )
          : Effect.succeed(tag.id);
      });
    });

    /**
     * The assignee field's new value, as the project's own field takes it. A client that does not
     * know the field holds one person sends whoever has the issue beside the one picked, and the
     * one picked is who it should go to.
     */
    const assigneeChange = Effect.fn("YouTrackIssueTracker.assigneeChange")(function* (
      operation: string,
      project: string,
      assignees: ReadonlyArray<string>,
      held: ReadonlyArray<YouTrackApi.YouTrackFieldValue> = [],
    ) {
      const field = (yield* youtrack.projectFields(project)).find(({ field }) =>
        isAssigneeField(field),
      );
      if (field === undefined) {
        return yield* YouTrackApi.fail(
          operation,
          "failed",
          `YouTrack project ${project} has no Assignee field.`,
        );
      }
      const people = field.bundle?.aggregatedUsers ?? [];
      const ids = yield* Effect.forEach(assignees, (named) => {
        const user =
          people.find((person) => person.id === named || sameText(person.login, named)) ??
          people.find((person) => sameText(person.fullName, named));
        return user?.id == null
          ? Effect.fail(
              YouTrackApi.fail(
                operation,
                "failed",
                `"${named}" cannot be assigned issues in YouTrack project ${project}.`,
              ),
            )
          : Effect.succeed({ id: user.id });
      });
      if (typeOf(field.field).endsWith("[*]")) {
        return { name: field.field.name, $type: "MultiUserIssueCustomField", value: ids };
      }
      const picked =
        ids.length > 1 ? ids.filter(({ id }) => !held.some((value) => value.id === id)) : ids;
      if (picked.length > 1) {
        return yield* YouTrackApi.fail(
          operation,
          "failed",
          `An issue of YouTrack project ${project} has one assignee at most.`,
        );
      }
      return {
        name: field.field.name,
        $type: "SingleUserIssueCustomField",
        value: picked[0] ?? null,
      };
    });

    const api: StandaloneIssueTrackerApi = {
      kind: YouTrackApi.KIND,
      capabilities: CAPABILITIES,
      standalone: DESCRIPTOR,
      parseIssueUrl: parseYouTrackIssueUrl,

      probeCredential: (credential) =>
        Effect.all([youtrack.me(credential), youtrack.projects(credential)], {
          concurrency: 2,
        }).pipe(
          Effect.map(([me, projects]) => {
            const base = instanceBase(credential.fields["instance"] ?? "");
            return {
              account: me.fullName?.trim() || me.login,
              ...(base === null ? {} : { workspace: instanceWorkspace(base) }),
              scopes: projects.filter(({ key, name }) => key.trim() && name.trim()),
            };
          }),
        ),

      getViewer: () => youtrack.me().pipe(Effect.map((me) => me.login)),

      listIssues: Effect.fn("YouTrackIssueTracker.listIssues")(function* (input) {
        const base = yield* youtrack.base;
        const skip = cursorOf(input.cursor);
        const named = [
          ...[involvementClause(input.involvement)].filter((clause) => clause !== null),
          ...(input.assignee === undefined ? [] : [`for: ${braced(input.assignee)}`]),
          ...(input.labels ?? []).map((label) => `tag: ${braced(label)}`),
        ];
        const text = input.query?.trim() ?? "";
        const searches = (text === "" ? [null] : textClauses(input.scope, text)).map(
          (clause) =>
            // YouTrack takes no `sort by` right after a parenthesis, so the text leads.
            [
              ...(clause === null ? [] : [clause]),
              `project: ${braced(input.scope)}`,
              ...named,
              ...(input.state === "all"
                ? []
                : [input.state === "closed" ? "#Resolved" : "#Unresolved"]),
            ].join(" and ") + ` sort by: ${input.sort === "created" ? "created" : "updated"} desc`,
        );
        // One row past the page tells whether another follows.
        const run = (
          query: string,
          rest: ReadonlyArray<string>,
        ): Effect.Effect<ReadonlyArray<YouTrackApi.YouTrackIssue>, IssueTrackerError> =>
          youtrack.search({ query, skip, limit: input.limit + 1 }).pipe(
            Effect.catchTags({
              InvalidQuery: (error) => {
                const [next, ...later] = rest;
                if (next !== undefined) return run(next, later);
                // A tag or person this project does not use is refused too, and matches nothing.
                // So is a project that is gone, which is worth saying.
                return text !== "" || named.length > 0
                  ? youtrack.projectId(input.scope).pipe(Effect.as([]))
                  : Effect.fail(YouTrackApi.fail("search", "failed", error.detail));
              },
            }),
          );
        const [first, ...rest] = searches;
        const found = first === undefined ? [] : yield* run(first, rest);
        return {
          items: found.slice(0, input.limit).map((issue) => toSummary(issue, base)),
          nextCursor: found.length > input.limit ? String(skip + input.limit) : null,
        };
      }),

      getIssueSummaries: Effect.fn("YouTrackIssueTracker.getIssueSummaries")(function* (input) {
        const base = yield* youtrack.base;
        // A search naming one missing issue is refused whole, so each is read on its own.
        const read = yield* Effect.forEach(
          input.keys.filter((key) => projectOfKey(key.trim()) !== null),
          (key) =>
            youtrack.getSummary(key.trim()).pipe(
              Effect.map((issue) => [toSummary(issue, base)]),
              Effect.catchIf(
                (error) => error.reason === "not-found",
                () => Effect.succeed([]),
              ),
            ),
          { concurrency: SUMMARIES_CONCURRENCY },
        );
        return read.flat();
      }),

      getIssueLink: Effect.fn("YouTrackIssueTracker.getIssueLink")(function* (input) {
        const key = yield* requireKey("getIssueLink", input.key);
        const [base, issue] = yield* Effect.all([youtrack.base, youtrack.getSummary(key)]);
        const { title, url, displayKey } = toSummary(issue, base);
        return { title, url, displayKey };
      }),

      getIssue: Effect.fn("YouTrackIssueTracker.getIssue")(function* (input) {
        const key = yield* requireKey("getIssue", input.key);
        const [base, issue, history, me] = yield* Effect.all(
          [
            youtrack.base,
            youtrack.getIssue(key),
            input.brief === true ? Effect.succeed([]) : youtrack.history(key),
            youtrack.me().pipe(Effect.orElseSucceed(() => null)),
          ],
          { concurrency: 4 },
        );
        const summary = toSummary(issue, base);
        // Comments come oldest first, so the newest page starts this far in.
        const from = Math.max(0, summary.commentCount - COMMENTS_PAGE);
        const comments =
          summary.commentCount === 0
            ? []
            : yield* youtrack.getComments({
                key,
                skip: from,
                // Room for comments posted since the count was read.
                limit: COMMENTS_PAGE * 2,
              });
        const states = toStates(issue);
        return {
          ...summary,
          body: withFileUrls(issue.description ?? "", filesOf(issue.attachments, base)),
          viewer: me?.login ?? null,
          // YouTrack reports no permissions per issue and explains a refusal itself. A project
          // without the field is the one refusal that is known beforehand.
          viewerPermissions: {
            setState: states.length > 0,
            comment: true,
            edit: true,
            labels: true,
            assignees: assigneeFieldOf(issue) !== undefined,
          },
          states,
          comments: comments
            .filter((comment) => comment.deleted !== true)
            .map((comment) => toComment(comment, summary.url, base)),
          commentsCursor: from > 0 ? String(from) : null,
          events: toEvents(history, base),
          linkedPullRequests: [],
        };
      }),

      getComments: Effect.fn("YouTrackIssueTracker.getComments")(function* (input) {
        const key = yield* requireKey("getComments", input.key);
        // The cursor is where the page already read begins; older ones end right before it.
        const end = cursorOf(input.cursor);
        const from = Math.max(0, end - COMMENTS_PAGE);
        const [base, comments] = yield* Effect.all([
          youtrack.base,
          end === 0
            ? Effect.succeed([])
            : youtrack.getComments({ key, skip: from, limit: end - from }),
        ]);
        return {
          comments: comments
            .filter((comment) => comment.deleted !== true)
            .map((comment) => toComment(comment, `${base}/issue/${key}`, base)),
          nextCursor: from > 0 ? String(from) : null,
        };
      }),

      create: Effect.fn("YouTrackIssueTracker.create")(function* (input) {
        const [base, projectId, tags, assignee] = yield* Effect.all(
          [
            youtrack.base,
            youtrack.projectId(input.scope),
            tagIds("create", input.labels),
            input.assignees.length === 0
              ? Effect.succeed(null)
              : assigneeChange("create", input.scope, input.assignees),
          ],
          { concurrency: 4 },
        );
        // One request, so a refused tag or assignee never leaves a half-made issue behind.
        const { idReadable } = yield* youtrack.createIssue({
          project: { id: projectId },
          summary: input.title,
          ...(input.body.trim().length === 0 ? {} : { description: withoutFileUrls(input.body) }),
          ...(tags.length === 0 ? {} : { tags: tags.map((id) => ({ id })) }),
          ...(assignee === null ? {} : { customFields: [assignee] }),
        });
        return {
          key: idReadable,
          displayKey: idReadable,
          url: `${base}/issue/${idReadable}`,
        };
      }),

      comment: Effect.fn("YouTrackIssueTracker.comment")(function* (input) {
        const key = yield* requireProjectKey("comment", input);
        yield* youtrack.addComment(key, withoutFileUrls(input.body));
      }),

      update: Effect.fn("YouTrackIssueTracker.update")(function* (input) {
        const key = yield* requireProjectKey("update", input);
        // Every name is resolved before the first write, so a wrong one changes nothing.
        const current =
          input.labels === undefined && (input.assignees?.length ?? 0) < 2
            ? null
            : yield* youtrack.getSummary(key);
        const carried = input.labels === undefined ? [] : (current?.tags ?? []);
        const wanted =
          input.labels === undefined ? [] : yield* tagIds("update", input.labels, carried);
        const body = {
          ...(input.title === undefined ? {} : { summary: input.title }),
          ...(input.body === undefined ? {} : { description: withoutFileUrls(input.body) }),
          ...(input.assignees === undefined
            ? {}
            : {
                customFields: [
                  yield* assigneeChange(
                    "update",
                    input.scope,
                    input.assignees,
                    valuesOf(current === null ? null : assigneeFieldOf(current)?.value),
                  ),
                ],
              }),
        };
        if (Object.keys(body).length > 0) yield* youtrack.updateIssue(key, body);
        // Tags this account cannot see stay on the issue, which writing the whole set would drop.
        yield* Effect.forEach(
          wanted.filter((id) => !carried.some((tag) => tag.id === id)),
          (id) => youtrack.addTag(key, id),
          { discard: true },
        );
        // By name, not by id: one name can stand for the tags of two people.
        yield* Effect.forEach(
          carried.filter(
            (tag) => input.labels?.some((label) => sameText(tag.name, label)) === false,
          ),
          (tag) => youtrack.removeTag(key, tag.id),
          { discard: true },
        );
      }),

      setState: Effect.fn("YouTrackIssueTracker.setState")(function* (input) {
        const key = yield* requireProjectKey("setState", input);
        const issue = yield* youtrack.getIssue(key);
        const field = stateFieldOf(issue);
        if (field === undefined) {
          return yield* YouTrackApi.fail(
            "setState",
            "failed",
            `YouTrack project ${input.scope} has no state field.`,
          );
        }
        const events = field.possibleEvents;
        const refused = YouTrackApi.fail(
          "setState",
          "failed",
          `This issue cannot move to "${input.state}". Use one of: ${toStates(issue)
            .map((state) => `"${state.name}"`)
            .join(", ")}.`,
        );
        if (events != null) {
          const event = events.find((candidate) => eventName(candidate) === input.state);
          if (event === undefined) {
            if (currentState(issue).name === input.state) return;
            return yield* refused;
          }
          return yield* youtrack.updateIssue(key, {
            customFields: [
              { name: field.name, $type: field.$type, event: { id: event.id, $type: "Event" } },
            ],
          });
        }
        if (currentState(issue).name === input.state) return;
        const value = (field.projectCustomField?.bundle?.values ?? []).find(
          (candidate) => candidate.archived !== true && nameOf(candidate) === input.state,
        );
        if (value?.id == null) return yield* refused;
        yield* youtrack.updateIssue(key, {
          customFields: [
            {
              name: field.name,
              $type: field.$type,
              value: { id: value.id, $type: "StateBundleElement" },
            },
          ],
        });
      }),

      listCandidates: Effect.fn("YouTrackIssueTracker.listCandidates")(function* (input) {
        const [base, tags, fields] = yield* Effect.all(
          [youtrack.base, youtrack.tags, youtrack.projectFields(input.scope)],
          { concurrency: 3 },
        );
        const people =
          fields.find(({ field }) => isAssigneeField(field))?.bundle?.aggregatedUsers ?? [];
        return {
          // Two people's tags can share a name, which is all a label is picked and written by.
          labels: [
            ...new Map(
              tags.items.map((tag) => {
                const label = { ...toLabel(tag), description: null };
                return [label.name.toLowerCase(), label] as const;
              }),
            ).values(),
          ],
          assignees: people.flatMap((user) =>
            user.id == null || user.banned === true
              ? []
              : [{ ...toActor(user, base), id: user.id }],
          ),
          truncated: tags.truncated,
        };
      }),
    };
    return api;
  });
