/**
 * YouTrack's REST API, signed with the permanent token saved in Settings and sent to the
 * instance saved beside it. YouTrack returns only the fields a request names.
 */
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import {
  IssueTrackerError,
  type IssueTrackerCredential,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import { instanceBase } from "./instance.ts";

export const KIND = IssueTrackerKind.make("youtrack");
const REQUEST_TIMEOUT = "30 seconds";
const PAGE = 100;
/** Pages read of a list that only feeds a picker; past it the list is reported truncated. */
const MAX_PAGES = 5;
/** The newest changes read of an issue's history. */
const HISTORY = 100;

const optional = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const User = Schema.Struct({
  id: optional(Schema.String),
  login: Schema.String,
  fullName: optional(Schema.String),
  avatarUrl: optional(Schema.String),
  banned: optional(Schema.Boolean),
});
export type YouTrackUser = typeof User.Type;
const USER = "id,login,fullName,avatarUrl,banned";

const Tag = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: optional(
    Schema.Struct({ id: optional(Schema.String), background: optional(Schema.String) }),
  ),
});
export type YouTrackTag = typeof Tag.Type;
const TAG = "id,name,color(id,background)";

/** One value of a custom field: a state, a person, or any other kind this tracker skips. */
const FieldValue = Schema.Struct({
  id: optional(Schema.String),
  name: optional(Schema.String),
  localizedName: optional(Schema.String),
  isResolved: optional(Schema.Boolean),
  ordinal: optional(Schema.Number),
  archived: optional(Schema.Boolean),
  login: optional(Schema.String),
  fullName: optional(Schema.String),
  avatarUrl: optional(Schema.String),
});
export type YouTrackFieldValue = typeof FieldValue.Type;
const VALUE = "id,name,localizedName,isResolved,login,fullName,avatarUrl";

/** A plain field's value is a number or text, a multi-value one's a list. */
const FieldValues = Schema.Union([
  Schema.Array(FieldValue),
  FieldValue,
  Schema.String,
  Schema.Number,
  Schema.Boolean,
]);
export type YouTrackFieldValues = typeof FieldValues.Type;

const FieldDefinition = Schema.Struct({
  name: Schema.String,
  localizedName: optional(Schema.String),
  fieldType: optional(Schema.Struct({ id: Schema.String })),
});
export type YouTrackFieldDefinition = typeof FieldDefinition.Type;
const FIELD = "name,localizedName,fieldType(id)";

const CustomField = Schema.Struct({
  $type: Schema.String,
  name: Schema.String,
  value: optional(FieldValues),
  /** The moves a state-machine field offers from where it stands. */
  possibleEvents: optional(
    Schema.Array(Schema.Struct({ id: Schema.String, presentation: optional(Schema.String) })),
  ),
  projectCustomField: optional(
    Schema.Struct({
      emptyFieldText: optional(Schema.String),
      field: optional(FieldDefinition),
      bundle: optional(Schema.Struct({ values: optional(Schema.Array(FieldValue)) })),
    }),
  ),
});
export type YouTrackCustomField = typeof CustomField.Type;

const Attachment = Schema.Struct({ name: Schema.String, url: optional(Schema.String) });
export type YouTrackAttachment = typeof Attachment.Type;

const Issue = Schema.Struct({
  idReadable: Schema.String,
  summary: optional(Schema.String),
  description: optional(Schema.String),
  created: Schema.Number,
  updated: Schema.Number,
  resolved: optional(Schema.Number),
  commentsCount: optional(Schema.Number),
  reporter: optional(User),
  tags: optional(Schema.Array(Tag)),
  customFields: optional(Schema.Array(CustomField)),
  attachments: optional(Schema.Array(Attachment)),
});
export type YouTrackIssue = typeof Issue.Type;

const SUMMARY_FIELDS = [
  "idReadable,summary,created,updated,resolved,commentsCount",
  `reporter(${USER})`,
  `tags(${TAG})`,
  `customFields($type,name,value(${VALUE}),projectCustomField(emptyFieldText,field(${FIELD})))`,
].join(",");

const DETAIL_FIELDS = [
  "idReadable,summary,description,created,updated,resolved,commentsCount",
  `reporter(${USER})`,
  `tags(${TAG})`,
  "attachments(name,url)",
  `customFields($type,name,value(${VALUE}),possibleEvents(id,presentation),projectCustomField(emptyFieldText,field(${FIELD}),bundle(values(id,name,localizedName,isResolved,ordinal,archived))))`,
].join(",");

const Comment = Schema.Struct({
  id: Schema.String,
  text: optional(Schema.String),
  created: Schema.Number,
  deleted: optional(Schema.Boolean),
  author: optional(User),
  attachments: optional(Schema.Array(Attachment)),
});
export type YouTrackComment = typeof Comment.Type;

const Activity = Schema.Struct({
  id: Schema.String,
  timestamp: Schema.Number,
  author: optional(User),
  category: Schema.Struct({ id: Schema.String }),
  field: optional(Schema.Struct({ customField: optional(FieldDefinition) })),
  added: optional(FieldValues),
  removed: optional(FieldValues),
});
export type YouTrackActivity = typeof Activity.Type;

const ProjectField = Schema.Struct({
  id: Schema.String,
  field: FieldDefinition,
  bundle: optional(Schema.Struct({ aggregatedUsers: optional(Schema.Array(User)) })),
});
export type YouTrackProjectField = typeof ProjectField.Type;

const ErrorBody = Schema.fromJsonString(
  Schema.Struct({
    error: optional(Schema.String),
    error_description: optional(Schema.String),
    error_children: optional(Schema.Array(Schema.Struct({ error: optional(Schema.String) }))),
  }),
);
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);

/** YouTrack refused the search itself: bad syntax, or a name the project does not use. */
export class InvalidQuery extends Schema.TaggedError<InvalidQuery>()("InvalidQuery", {
  detail: Schema.String,
}) {}

export const fail = (
  operation: string,
  reason: IssueTrackerError["reason"],
  detail: string,
  extra: { readonly retryAt?: number | undefined; readonly cause?: unknown } = {},
) =>
  new IssueTrackerError({
    tracker: KIND,
    operation,
    reason,
    detail,
    ...(extra.retryAt === undefined ? {} : { retryAt: extra.retryAt }),
    ...(extra.cause === undefined ? {} : { cause: extra.cause }),
  });

interface Instance {
  readonly base: string;
  readonly token: string;
}

const toInstance = (operation: string, credential: IssueTrackerCredential) => {
  const base = instanceBase(credential.fields["instance"] ?? "");
  return base === null
    ? Effect.fail(
        fail(
          operation,
          "unauthenticated",
          "Enter the YouTrack address as yourteam.youtrack.cloud.",
        ),
      )
    : Effect.succeed<Instance>({ base, token: credential.token });
};

function retryAt(value: string | undefined, now: number): number | undefined {
  const seconds = /^\d+$/u.test(value?.trim() ?? "") ? Number(value) : Number.NaN;
  return Number.isSafeInteger(seconds) ? now + seconds * 1_000 : undefined;
}

type Query = Readonly<Record<string, string | number | undefined>>;

interface Listed<A> {
  readonly items: ReadonlyArray<A>;
  readonly truncated: boolean;
}

export class YouTrackApi extends Context.Service<
  YouTrackApi,
  {
    /** Where issues are linked and files served. Fails when YouTrack is not connected. */
    readonly base: Effect.Effect<string, IssueTrackerError>;
    /** Takes the credential so it can vet a new one before it is stored. */
    readonly me: (
      credential?: IssueTrackerCredential,
    ) => Effect.Effect<YouTrackUser, IssueTrackerError>;
    readonly projects: (
      credential?: IssueTrackerCredential,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly key: string; readonly name: string }>,
      IssueTrackerError
    >;
    readonly projectId: (project: string) => Effect.Effect<string, IssueTrackerError>;
    readonly search: (input: {
      readonly query: string;
      readonly skip: number;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<YouTrackIssue>, IssueTrackerError | InvalidQuery>;
    readonly getSummary: (key: string) => Effect.Effect<YouTrackIssue, IssueTrackerError>;
    /** With the description, the files, and every value its state field can take. */
    readonly getIssue: (key: string) => Effect.Effect<YouTrackIssue, IssueTrackerError>;
    /** Oldest first, which is the only order YouTrack serves. */
    readonly getComments: (input: {
      readonly key: string;
      readonly skip: number;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<YouTrackComment>, IssueTrackerError>;
    /** The newest changes, newest first. */
    readonly history: (
      key: string,
    ) => Effect.Effect<ReadonlyArray<YouTrackActivity>, IssueTrackerError>;
    readonly tags: Effect.Effect<Listed<YouTrackTag>, IssueTrackerError>;
    /** The project's fields, a person field with everyone it accepts. */
    readonly projectFields: (
      project: string,
    ) => Effect.Effect<ReadonlyArray<YouTrackProjectField>, IssueTrackerError>;
    readonly createIssue: (
      body: Record<string, unknown>,
    ) => Effect.Effect<{ readonly idReadable: string }, IssueTrackerError>;
    readonly updateIssue: (
      key: string,
      body: Record<string, unknown>,
    ) => Effect.Effect<void, IssueTrackerError>;
    readonly addTag: (key: string, tagId: string) => Effect.Effect<void, IssueTrackerError>;
    readonly removeTag: (key: string, tagId: string) => Effect.Effect<void, IssueTrackerError>;
    readonly addComment: (key: string, text: string) => Effect.Effect<void, IssueTrackerError>;
  }
>()("@t3tools/issue-tracker-youtrack/server/YouTrackApi") {}

export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const host = yield* IssueTrackerHost.IssueTrackerHost;

  const storedInstance = (operation: string) =>
    host.credentials.get(KIND).pipe(
      Effect.flatMap(
        Effect.fromOption(() =>
          fail(operation, "unauthenticated", "YouTrack is not connected on this server."),
        ),
      ),
      Effect.flatMap((credential) => toInstance(operation, credential)),
    );

  const refusal = Effect.fn("YouTrackApi.refusal")(function* (
    operation: string,
    response: HttpClientResponse.HttpClientResponse,
  ): Effect.fn.Return<never, IssueTrackerError | InvalidQuery> {
    const now = yield* Clock.currentTimeMillis;
    const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    const error = Option.getOrUndefined(decodeErrorBody(body));
    const said = [
      ...(error?.error_children ?? []).map((child) => child.error),
      error?.error_description,
      error?.error,
    ]
      .find((message) => message != null && message.trim().length > 0)
      ?.trim();
    if (error?.error === "invalid_query") {
      return yield* new InvalidQuery({ detail: said ?? "YouTrack cannot read this search." });
    }
    if (response.status === 429) {
      return yield* fail(operation, "rate-limited", "YouTrack's rate limit was reached.", {
        retryAt: retryAt(response.headers["retry-after"], now),
      });
    }
    if (response.status === 401) {
      return yield* fail(operation, "unauthenticated", "YouTrack rejected the permanent token.");
    }
    if (response.status === 404) {
      return yield* fail(
        operation,
        "not-found",
        "YouTrack has nothing by that id, or this account cannot see it.",
      );
    }
    return yield* fail(
      operation,
      "failed",
      said ??
        (response.status === 403
          ? "This YouTrack account is not allowed to do that."
          : `YouTrack returned HTTP ${response.status}.`),
    );
  });

  const query = Effect.fn("YouTrackApi.send")(function* <S extends Schema.Top>(
    operation: string,
    schema: S,
    request: {
      readonly method: "GET" | "POST" | "DELETE";
      readonly path: string;
      readonly query?: Query;
      readonly body?: unknown;
      readonly credential?: IssueTrackerCredential | undefined;
    },
  ): Effect.fn.Return<S["Type"], IssueTrackerError | InvalidQuery, S["DecodingServices"]> {
    yield* Effect.annotateCurrentSpan({ "youtrack.operation": operation });
    const instance =
      request.credential === undefined
        ? yield* storedInstance(operation)
        : yield* toInstance(operation, request.credential);
    const base = HttpClientRequest.make(request.method)(`${instance.base}/api${request.path}`, {
      urlParams: Object.entries(request.query ?? {}).flatMap(([key, value]) =>
        value === undefined ? [] : [[key, String(value)] as const],
      ),
    }).pipe(HttpClientRequest.acceptJson, HttpClientRequest.bearerToken(instance.token));
    const unreachable = (cause: unknown) =>
      fail(operation, "failed", "YouTrack could not be reached.", { cause });
    // The deadline covers the body too: an instance can send its headers and then stall.
    return yield* Effect.gen(function* () {
      const response = yield* httpClient
        .execute(
          request.body === undefined
            ? base
            : base.pipe(HttpClientRequest.bodyJsonUnsafe(request.body)),
        )
        .pipe(Effect.mapError(unreachable));
      if (response.status < 200 || response.status >= 300) {
        return yield* refusal(operation, response);
      }
      // A write's answer is not read, and removing a tag may answer with no body at all.
      if (request.method === "DELETE") return undefined as S["Type"];
      return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError((cause) =>
          fail(operation, "failed", "This address did not answer like YouTrack does.", { cause }),
        ),
      );
    }).pipe(
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError((error) => (Cause.isTimeoutError(error) ? unreachable(error) : error)),
    );
  });

  const send = <S extends Schema.Top>(...args: Parameters<typeof query<S>>) =>
    query(...args).pipe(
      Effect.catchTags({
        InvalidQuery: (error) => Effect.fail(fail(args[0], "failed", error.detail)),
      }),
    );

  const paged = Effect.fn("YouTrackApi.paged")(function* <A>(
    read: (window: {
      readonly $skip: number;
      readonly $top: number;
    }) => Effect.Effect<ReadonlyArray<A>, IssueTrackerError>,
  ): Effect.fn.Return<Listed<A>, IssueTrackerError> {
    const items: A[] = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const batch = yield* read({ $skip: page * PAGE, $top: PAGE });
      items.push(...batch);
      if (batch.length < PAGE) return { items, truncated: false };
    }
    return { items, truncated: true };
  });

  const issuePath = (key: string) => `/issues/${encodeURIComponent(key)}`;

  const base: YouTrackApi["Service"]["base"] = storedInstance("base").pipe(
    Effect.map((instance) => instance.base),
  );

  const me: YouTrackApi["Service"]["me"] = (credential) =>
    send("me", User, { method: "GET", path: "/users/me", query: { fields: USER }, credential });

  const projects: YouTrackApi["Service"]["projects"] = (credential) =>
    paged((window) =>
      send(
        "projects",
        Schema.Array(
          Schema.Struct({
            shortName: Schema.String,
            name: Schema.String,
            archived: optional(Schema.Boolean),
          }),
        ),
        {
          method: "GET",
          path: "/admin/projects",
          query: { fields: "shortName,name,archived", ...window },
          credential,
        },
      ),
    ).pipe(
      Effect.map(({ items }) =>
        items
          .filter((project) => project.archived !== true)
          .map(({ shortName, name }) => ({ key: shortName, name })),
      ),
    );

  const projectId: YouTrackApi["Service"]["projectId"] = (project) =>
    send("projectId", Schema.Struct({ id: Schema.String }), {
      method: "GET",
      path: `/admin/projects/${encodeURIComponent(project)}`,
      query: { fields: "id" },
    }).pipe(Effect.map(({ id }) => id));

  const search: YouTrackApi["Service"]["search"] = (input) =>
    query("search", Schema.Array(Issue), {
      method: "GET",
      path: "/issues",
      query: {
        query: input.query,
        fields: SUMMARY_FIELDS,
        $skip: input.skip,
        $top: input.limit,
      },
    });

  const getSummary: YouTrackApi["Service"]["getSummary"] = (key) =>
    send("getSummary", Issue, {
      method: "GET",
      path: issuePath(key),
      query: { fields: SUMMARY_FIELDS },
    });

  const getIssue: YouTrackApi["Service"]["getIssue"] = (key) =>
    send("getIssue", Issue, {
      method: "GET",
      path: issuePath(key),
      query: { fields: DETAIL_FIELDS },
    });

  const getComments: YouTrackApi["Service"]["getComments"] = (input) =>
    send("getComments", Schema.Array(Comment), {
      method: "GET",
      path: `${issuePath(input.key)}/comments`,
      query: {
        fields: `id,text,created,deleted,author(${USER}),attachments(name,url)`,
        $skip: input.skip,
        $top: input.limit,
      },
    });

  const history: YouTrackApi["Service"]["history"] = (key) =>
    send("history", Schema.Array(Activity), {
      method: "GET",
      path: `${issuePath(key)}/activities`,
      query: {
        categories: "CustomFieldCategory,TagsCategory,SummaryCategory",
        reverse: "true",
        fields: `id,timestamp,author(${USER}),category(id),field(customField(${FIELD})),added(${VALUE}),removed(${VALUE})`,
        $top: HISTORY,
      },
    });

  const tags: YouTrackApi["Service"]["tags"] = paged((window) =>
    send("tags", Schema.Array(Tag), {
      method: "GET",
      path: "/tags",
      query: { fields: TAG, ...window },
    }),
  );

  const projectFields: YouTrackApi["Service"]["projectFields"] = (project) =>
    paged((window) =>
      send("projectFields", Schema.Array(ProjectField), {
        method: "GET",
        path: `/admin/projects/${encodeURIComponent(project)}/customFields`,
        query: { fields: `id,field(${FIELD}),bundle(aggregatedUsers(${USER}))`, ...window },
      }),
    ).pipe(Effect.map(({ items }) => items));

  const createIssue: YouTrackApi["Service"]["createIssue"] = (body) =>
    send("createIssue", Schema.Struct({ idReadable: Schema.String }), {
      method: "POST",
      path: "/issues",
      query: { fields: "idReadable" },
      body,
    });

  const updateIssue: YouTrackApi["Service"]["updateIssue"] = (key, body) =>
    send("updateIssue", Schema.Unknown, { method: "POST", path: issuePath(key), body });

  const addTag: YouTrackApi["Service"]["addTag"] = (key, id) =>
    send("addTag", Schema.Unknown, {
      method: "POST",
      path: `${issuePath(key)}/tags`,
      body: { id },
    });

  const removeTag: YouTrackApi["Service"]["removeTag"] = (key, id) =>
    send("removeTag", Schema.Unknown, {
      method: "DELETE",
      path: `${issuePath(key)}/tags/${encodeURIComponent(id)}`,
    });

  const addComment: YouTrackApi["Service"]["addComment"] = (key, text) =>
    send("addComment", Schema.Unknown, {
      method: "POST",
      path: `${issuePath(key)}/comments`,
      body: { text },
    });

  return YouTrackApi.of({
    base,
    me,
    projects,
    projectId,
    search,
    getSummary,
    getIssue,
    getComments,
    history,
    tags,
    projectFields,
    createIssue,
    updateIssue,
    addTag,
    removeTag,
    addComment,
  });
});
