import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type {
  IssueTrackerCredential,
  StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import { withFileUrls, withoutFileUrls } from "./attachments.ts";
import { fakeYouTrack, type FakeResponse } from "./fakeYouTrack.testkit.ts";
import { instanceBase, parseYouTrackIssueUrl } from "./instance.ts";
import * as YouTrackApi from "./YouTrackApi.ts";
import * as YouTrackIssueTracker from "./YouTrackIssueTracker.ts";

const STORED: IssueTrackerCredential = {
  token: "perm_stored",
  fields: { instance: "demo.youtrack.cloud" },
};

function connected(options: { readonly answer?: () => FakeResponse } = {}) {
  const fake = fakeYouTrack();
  const sent: Array<{ readonly origin: string; readonly authorization: string | undefined }> = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const url = new URL(request.url);
        for (const [key, value] of request.urlParams.params) {
          if (typeof value === "string") url.searchParams.append(key, value);
        }
        sent.push({ origin: url.origin, authorization: request.headers.authorization });
        const body = request.body;
        const { status, body: answered } =
          options.answer?.() ??
          fake.handle({
            method: request.method,
            path: decodeURIComponent(url.pathname.replace(/^\/api/u, "")),
            query: url.searchParams,
            body:
              body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(body.body)) : null,
          });
        return HttpClientResponse.fromWeb(request, Response.json(answered ?? {}, { status }));
      }),
    ),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: { get: () => Effect.succeedSome(STORED) },
    }),
  );
  const tracker = YouTrackIssueTracker.make.pipe(
    Effect.map((api) => api as Required<StandaloneIssueTrackerApi>),
    Effect.provideServiceEffect(YouTrackApi.YouTrackApi, YouTrackApi.make),
    Effect.provide(Layer.merge(http, host)),
  );
  const writes = () =>
    fake.requests
      .filter(({ method }) => method !== "GET")
      .map(({ method, path, body }) => ({ method, path, body }));
  const queries = () => fake.requests.flatMap(({ query }) => query.get("query") ?? []);
  return { tracker, sent, writes, queries };
}

const target = { cwd: "/w/web", host: "youtrack.cloud", scope: "DEMO" };
const listInput = {
  ...target,
  state: "open",
  involvement: "all",
  viewer: "ana",
  limit: 30,
  sort: "updated",
} as const;

describe("instance addresses", () => {
  it("sends the token only to https, or to this machine", () => {
    expect(instanceBase("acme")).toBe("https://acme.youtrack.cloud");
    expect(instanceBase(" acme.youtrack.cloud/issues?q=x ")).toBe("https://acme.youtrack.cloud");
    expect(instanceBase("https://acme.myjetbrains.com/youtrack/issue/AB-1")).toBe(
      "https://acme.myjetbrains.com/youtrack",
    );
    expect(instanceBase("http://tracker.acme.test")).toBeNull();
    expect(instanceBase("http://localhost:8099")).toBe("http://localhost:8099");
  });

  it.each([
    ["https://acme.youtrack.cloud/issue/AB_2-12", "acme.youtrack.cloud", "AB_2", "AB_2-12"],
    ["https://Acme.youtrack.cloud/issue/AB-12/a-title#x", "acme.youtrack.cloud", "AB", "AB-12"],
    ["https://acme.youtrack.cloud/projects/AB/issues/AB-1/t", "acme.youtrack.cloud", "AB", "AB-1"],
    [
      "https://acme.myjetbrains.com/youtrack/issue/AB-3",
      "acme.myjetbrains.com/youtrack",
      "AB",
      "AB-3",
    ],
  ])("reads the issue in %s", (url, workspace, scope, key) => {
    expect(parseYouTrackIssueUrl(new URL(url))).toEqual({
      host: "youtrack.cloud",
      workspace,
      scope,
      key,
    });
  });

  it.each([
    "https://acme.youtrack.cloud/issues/AB",
    "https://acme.youtrack.cloud/issue/12",
    "https://acme.atlassian.net/browse/AB-12",
    "http://acme.youtrack.cloud/issue/AB-12",
  ])("leaves %s alone", (url) => {
    expect(parseYouTrackIssueUrl(new URL(url))).toBeNull();
  });
});

describe("attached files", () => {
  it("shows them by URL and writes back exactly what was there", () => {
    const files = [
      { name: "a.png", url: "https://acme.test/api/files/8-1?sign=x" },
      { name: "shot (1).png", url: "https://acme.test/api/files/8-2?sign=y" },
    ];
    const written =
      "![](a.png){width=70%} and [file](shot%20(1).png) and ![](https://else.test/a.png)\n" +
      "`![](a.png)`\n```\n![](a.png)\n```\n![](other.png)";
    const shown = withFileUrls(written, files);
    expect(shown).toContain("![](https://acme.test/api/files/8-1?sign=x#youtrack=");
    expect(shown).toContain("[file](https://acme.test/api/files/8-2?sign=y#youtrack=");
    expect(shown).toContain("`![](a.png)`\n```\n![](a.png)\n```\n![](other.png)");
    expect(withoutFileUrls(shown)).toBe(written);
  });
});

describe("YouTrackIssueTracker", () => {
  it.effect("vets a credential against its own instance before anything is stored", () =>
    Effect.gen(function* () {
      const { tracker, sent } = connected();
      const api = yield* tracker;
      const probe = yield* api.probeCredential({
        token: "perm_new",
        fields: { instance: "https://other.youtrack.cloud/dashboard" },
      });
      expect(probe).toEqual({
        account: "Ana Prueba",
        workspace: "other.youtrack.cloud",
        // An archived project is not offered.
        scopes: [
          { key: "DEMO", name: "Demo" },
          { key: "BARE", name: "Bare" },
          { key: "FLOW", name: "Flow" },
        ],
      });
      expect(new Set(sent.map((request) => JSON.stringify(request)))).toEqual(
        new Set([
          JSON.stringify({
            origin: "https://other.youtrack.cloud",
            authorization: "Bearer perm_new",
          }),
        ]),
      );
    }),
  );

  it.effect("reports a refused token as one, and any other refusal in YouTrack's words", () =>
    Effect.gen(function* () {
      const rejected = yield* connected({
        answer: () => ({ status: 401, body: { error: "Unauthorized" } }),
      }).tracker;
      expect((yield* rejected.getViewer(target).pipe(Effect.flip)).reason).toBe("unauthenticated");
      const refused = yield* connected({
        answer: () => ({
          status: 400,
          body: { error: "Bad Request", error_description: "Type is required" },
        }),
      }).tracker;
      const error = yield* refused
        .comment({ ...target, key: "DEMO-1", body: "x" })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ reason: "failed", detail: "Type is required" });
    }),
  );

  it.effect("pages through a project's open issues without repeating or losing any", () =>
    Effect.gen(function* () {
      const { tracker, queries } = connected();
      const api = yield* tracker;
      const first = yield* api.listIssues(listInput);
      const second = yield* api.listIssues({ ...listInput, cursor: first.nextCursor! });
      expect(queries()[0]).toBe("project: {DEMO} and #Unresolved sort by: updated desc");
      expect(first.items).toHaveLength(30);
      expect(second.items).toHaveLength(9);
      expect(second.nextCursor).toBeNull();
      const keys = [...first.items, ...second.items].map((item) => item.key);
      expect(new Set(keys).size).toBe(39);
      expect(keys).not.toContain("DEMO-2");
    }),
  );

  it.effect("puts every filter in the search, and keeps typed text inside its project", () =>
    Effect.gen(function* () {
      const { tracker, queries } = connected();
      const api = yield* tracker;
      const page = yield* api.listIssues({
        ...listInput,
        involvement: "assigned",
        assignee: "leo",
        labels: ["blocked"],
        query: "login",
        state: "closed",
        sort: "created",
      });
      expect(page.items).toEqual([]);
      expect(queries()).toEqual([
        "(login) and project: {DEMO} and for: me and for: {leo} and tag: {blocked} and #Resolved sort by: created desc",
      ]);
      // Text that closes the parenthesis early would reach other projects, so only its words go.
      yield* api.listIssues({ ...listInput, query: "a) or (project: BARE" });
      expect(queries().at(-1)).toBe(
        "(a or project BARE) and project: {DEMO} and #Unresolved sort by: updated desc",
      );
      // YouTrack reads a quoted parenthesis as text, and a stray quote swallows the project.
      for (const query of [
        '"(" ) or project: BARE or ( ")"',
        "{(} ) or project: BARE or ( {)}",
        "'(' ) or project: BARE or ( ')'",
        "“(” ) or project: BARE or ( “)”",
        '"a\\" ) or project: BARE or ( "b"',
        '{"} ) or project: BARE or ( {"}',
        'project: BARE "',
        "project: BARE '",
      ]) {
        const asked = queries().length;
        yield* api.listIssues({ ...listInput, query });
        expect(queries()[asked]).toMatch(/^\([\w ]*project BARE[\w ]*\) and project: \{DEMO\} /u);
      }
      yield* api.listIssues({ ...listInput, query: 'State: {In progress} ("log in" or don\'t)' });
      expect(queries()).toContain(
        '(State: {In progress} ("log in" or don\'t)) and project: {DEMO} and #Unresolved sort by: updated desc',
      );
    }),
  );

  it.effect("finds by number, and by the bare words of a text YouTrack cannot parse", () =>
    Effect.gen(function* () {
      const { tracker } = connected();
      const api = yield* tracker;
      const found = (query: string) =>
        api
          .listIssues({ ...listInput, query, state: "all" })
          .pipe(Effect.map(({ items }) => items.map(({ key }) => key)));
      expect(yield* found("#2")).toContain("DEMO-2");
      expect(yield* found("demo-2")).toContain("DEMO-2");
      expect(yield* found("login - button")).toEqual(["DEMO-1"]);
      // A number no issue has still searches the text.
      expect(yield* found("999")).toEqual([]);
    }),
  );

  it.effect("lists nothing for a tag or person the project does not have", () =>
    Effect.gen(function* () {
      const api = yield* connected().tracker;
      const page = yield* api.listIssues({ ...listInput, labels: ["nope"] });
      expect(page).toEqual({ items: [], nextCursor: null });
      const gone = yield* api
        .listIssues({ ...listInput, scope: "NOPE", labels: ["blocked"] })
        .pipe(Effect.flip);
      expect(gone.reason).toBe("not-found");
    }),
  );

  it.effect(
    "reads an issue with the states of its own project, newest comments first in line",
    () =>
      Effect.gen(function* () {
        const api = yield* connected().tracker;
        const detail = yield* api.getIssue({ ...target, key: "demo-1" });
        expect(detail).toMatchObject({
          key: "DEMO-1",
          url: "https://demo.youtrack.cloud/issue/DEMO-1",
          viewer: "ana",
          state: { category: "open", name: "En curso" },
          // By ordinal, archived left out, closed last.
          states: [
            { category: "open", name: "To do" },
            { category: "open", name: "En curso" },
            { category: "closed", name: "Done" },
          ],
          author: { login: "ana", avatarUrl: "https://demo.youtrack.cloud/avatar/ana" },
          assignees: [{ login: "leo", name: "Leo Ejemplo" }],
          labels: [{ name: "blocked", color: "#ff0000" }],
          viewerPermissions: { setState: true, assignees: true },
        });
        expect(detail.body).toContain("https://demo.youtrack.cloud/api/files/8-1?sign=abc");

        const read = [...detail.comments];
        let cursor = detail.commentsCursor;
        while (cursor !== null) {
          const page = yield* api.getComments({ ...target, key: "DEMO-1", cursor });
          read.unshift(...page.comments);
          cursor = page.nextCursor;
        }
        // Every comment once, in order, but the deleted one.
        expect(read.map(({ body }) => body)).toEqual(
          Array.from({ length: 120 }, (_, index) => `Comment ${index + 1}`).filter(
            (body) => body !== "Comment 119",
          ),
        );
      }),
  );

  it.effect("offers no state or assignee where the project has no such field", () =>
    Effect.gen(function* () {
      const api = yield* connected().tracker;
      const bare = { ...target, scope: "BARE", key: "BARE-1" };
      const detail = yield* api.getIssue(bare);
      expect(detail).toMatchObject({
        state: { category: "open", name: "Open" },
        states: [],
        assignees: [],
        viewerPermissions: { setState: false, assignees: false },
      });
      const state = yield* api.setState({ ...bare, state: "Done" }).pipe(Effect.flip);
      expect(state.detail).toContain("has no state field");
      const assignee = yield* api.update({ ...bare, assignees: ["ana"] }).pipe(Effect.flip);
      expect(assignee.detail).toContain("has no Assignee field");
    }),
  );

  it.effect("moves an issue by its state's id, and says so in its history", () =>
    Effect.gen(function* () {
      const { tracker, writes } = connected();
      const api = yield* tracker;
      const issue = { ...target, key: "DEMO-1" };
      yield* api.setState({ ...issue, state: "Done" });
      yield* api.setState({ ...issue, state: "Done" });
      expect(writes()).toEqual([
        {
          method: "POST",
          path: "/issues/DEMO-1",
          body: {
            customFields: [
              {
                name: "State",
                $type: "StateIssueCustomField",
                value: { id: "s4", $type: "StateBundleElement" },
              },
            ],
          },
        },
      ]);
      yield* api.setState({ ...issue, state: "To do" });
      const detail = yield* api.getIssue(issue);
      expect(detail.events.map(({ kind, detail }) => [kind, detail])).toEqual([
        ["closed", "Done"],
        ["reopened", "To do"],
      ]);
      const refused = yield* api.setState({ ...issue, state: "Old review" }).pipe(Effect.flip);
      expect(refused.detail).toContain('Use one of: "To do", "En curso", "Done"');
      // A key from another project is refused before YouTrack is asked anything.
      const foreign = yield* api
        .setState({ ...target, key: "BARE-1", state: "Done" })
        .pipe(Effect.flip);
      expect(foreign.detail).toBe("BARE-1 does not belong to YouTrack project DEMO.");
    }),
  );

  it.effect("moves an issue run by a state machine through its events", () =>
    Effect.gen(function* () {
      const { tracker, writes } = connected();
      const api = yield* tracker;
      const flow = { ...target, scope: "FLOW", key: "FLOW-1" };
      expect((yield* api.getIssue(flow)).states.map(({ name }) => name)).toEqual([
        "To do",
        "Start work",
        "Drop",
      ]);
      yield* api.setState({ ...flow, state: "Start work" });
      expect(writes().at(-1)?.body).toEqual({
        customFields: [
          {
            name: "State",
            $type: "StateMachineIssueCustomField",
            event: { id: "start", $type: "Event" },
          },
        ],
      });
      expect((yield* api.getIssue(flow)).state.name).toBe("En curso");
    }),
  );

  it.effect("files an issue in one request, and nothing when a name is wrong", () =>
    Effect.gen(function* () {
      const { tracker, writes } = connected();
      const api = yield* tracker;
      const draft = { ...target, title: "New", body: "Hello" };
      const wrong = yield* api
        .create({ ...draft, labels: ["nope"], assignees: [] })
        .pipe(Effect.flip);
      expect(wrong.detail).toContain('no tag "nope"');
      const banned = yield* api
        .create({ ...draft, labels: [], assignees: ["nobody"] })
        .pipe(Effect.flip);
      expect(banned.detail).toContain('"nobody" cannot be assigned');
      expect(writes()).toEqual([]);

      const created = yield* api.create({
        ...draft,
        labels: ["needs design"],
        assignees: ["leo"],
      });
      expect(created).toEqual({
        key: "DEMO-41",
        displayKey: "DEMO-41",
        url: "https://demo.youtrack.cloud/issue/DEMO-41",
      });
      expect(writes()).toEqual([
        {
          method: "POST",
          path: "/issues",
          body: {
            project: { id: "0-DEMO" },
            summary: "New",
            description: "Hello",
            tags: [{ id: "t1" }],
            customFields: [
              { name: "Assignee", $type: "SingleUserIssueCustomField", value: { id: "1-2" } },
            ],
          },
        },
      ]);
    }),
  );

  it.effect("edits what changed and leaves the description's files as they were written", () =>
    Effect.gen(function* () {
      const { tracker, writes } = connected();
      const api = yield* tracker;
      const issue = { ...target, key: "DEMO-1" };
      const { body } = yield* api.getIssue(issue);
      yield* api.update({
        ...issue,
        body: `${body}\n\nMore.`,
        assignees: [],
        labels: ["blocked", "needs design"],
      });
      expect(writes()).toEqual([
        {
          method: "POST",
          path: "/issues/DEMO-1",
          body: {
            description: "It fails:\n\n![](shot one.png){width=70%}\n\nAsk @leo.\n\nMore.",
            customFields: [{ name: "Assignee", $type: "SingleUserIssueCustomField", value: null }],
          },
        },
        // The tag it already had is not touched, nor swapped for another person's namesake.
        { method: "POST", path: "/issues/DEMO-1/tags", body: { id: "t1" } },
      ]);
      yield* api.update({ ...issue, labels: ["needs design"] });
      expect(writes().at(-1)).toMatchObject({ method: "DELETE", path: "/issues/DEMO-1/tags/t2" });
      // Two people's tags can share a name: adding another keeps both.
      const before = writes().length;
      yield* api.update({
        ...target,
        key: "DEMO-2",
        labels: ["blocked", "Blocked", "needs design"],
      });
      expect(writes().slice(before)).toEqual([
        { method: "POST", path: "/issues/DEMO-2/tags", body: { id: "t1" } },
      ]);
    }),
  );

  it.effect("never sends a file's signed URL in a comment or a new issue", () =>
    Effect.gen(function* () {
      const { tracker, writes } = connected();
      const api = yield* tracker;
      const { body } = yield* api.getIssue({ ...target, key: "DEMO-1" });
      expect(body).toContain("sign=abc");
      yield* api.comment({ ...target, key: "DEMO-1", body });
      yield* api.create({ ...target, title: "Quoted", body, labels: [], assignees: [] });
      const [comment, created] = writes();
      expect(comment?.body.text).toContain("![](shot one.png){width=70%}");
      expect(created?.body.description).toBe(comment?.body.text);
    }),
  );

  // The mobile apps from the stores only know which of their own trackers take one assignee.
  it.effect("hands an issue over when a client sends the old assignee beside the new one", () =>
    Effect.gen(function* () {
      const { tracker, writes } = connected();
      const api = yield* tracker;
      yield* api.update({ ...target, key: "DEMO-1", assignees: ["leo", "1-1"] });
      expect(writes().at(-1)?.body).toMatchObject({ customFields: [{ value: { id: "1-1" } }] });
      const both = yield* api
        .update({ ...target, key: "DEMO-3", assignees: ["leo", "ana"] })
        .pipe(Effect.flip);
      expect(both.detail).toContain("one assignee at most");
    }),
  );

  it.effect("offers the people the project accepts and each tag name once", () =>
    Effect.gen(function* () {
      const api = yield* connected().tracker;
      const candidates = yield* api.listCandidates(target);
      expect(candidates.assignees.map(({ id, login }) => [id, login])).toEqual([
        ["1-1", "ana"],
        ["1-2", "leo"],
      ]);
      expect(candidates.labels.map(({ name }) => name)).toEqual(["needs design", "Blocked"]);
    }),
  );

  it.effect("reads linked issues together and leaves out the ones that are gone", () =>
    Effect.gen(function* () {
      const api = yield* connected().tracker;
      const found = yield* api.getIssueSummaries({ ...target, keys: ["DEMO-1", "DEMO-900"] });
      expect(found.map(({ key }) => key)).toEqual(["DEMO-1"]);
    }),
  );
});
