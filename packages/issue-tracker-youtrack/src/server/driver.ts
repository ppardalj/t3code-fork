import * as Effect from "effect/Effect";

import * as YouTrackApi from "./YouTrackApi.ts";
import * as YouTrackIssueTracker from "./YouTrackIssueTracker.ts";

/**
 * The YouTrack tracker over its own REST client. Needs the platform HttpClient, and the server's
 * `IssueTrackerHost` for the instance address and permanent token saved in Settings.
 */
export const make = YouTrackIssueTracker.make.pipe(
  Effect.provideServiceEffect(YouTrackApi.YouTrackApi, YouTrackApi.make),
);
