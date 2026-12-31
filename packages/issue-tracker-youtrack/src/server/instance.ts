/**
 * Where a YouTrack is served from. JetBrains hosts it at `<name>.youtrack.cloud`, older cloud
 * instances under `<name>.myjetbrains.com/youtrack`, and a company can serve its own anywhere.
 */
export const YOUTRACK_HOST = "youtrack.cloud";

const CONTEXT_PATH = "/youtrack";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const contextPath = (url: URL) =>
  url.pathname === CONTEXT_PATH || url.pathname.startsWith(`${CONTEXT_PATH}/`) ? CONTEXT_PATH : "";

/**
 * `acme`, `acme.youtrack.cloud` or any page of the instance, as the base requests go to. The
 * token rides on every request, so plain http is only for this machine.
 */
export function instanceBase(address: string): string | null {
  const trimmed = address.trim();
  const named = /^[a-z0-9-]+$/i.test(trimmed) ? `${trimmed}.${YOUTRACK_HOST}` : trimmed;
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(named) ? named : `https://${named}`);
  if (url === null) return null;
  const secure = url.protocol === "https:" && url.hostname.includes(".");
  if (!secure && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) return null;
  return `${url.origin}${contextPath(url)}`;
}

/** What tells one instance from another in its issue URLs. */
export const instanceWorkspace = (base: string) => base.replace(/^https?:\/\//u, "").toLowerCase();

/** The project of an issue id such as `ENG-12`, or null for anything else. */
export const projectOfKey = (key: string) =>
  /^([A-Za-z][A-Za-z0-9_]*)-[1-9][0-9]*$/u.exec(key)?.[1] ?? null;

/**
 * `<instance>/issue/ENG-12[/title]` or `<instance>/projects/ENG/issues/ENG-12[/title]`. Any host
 * is accepted, since a self-hosted one names nothing; the server then drops a link whose
 * workspace is not the connected instance.
 */
export function parseYouTrackIssueUrl(url: URL) {
  const base = instanceBase(url.href);
  if (base === null) return null;
  const path = url.pathname.slice(contextPath(url).length);
  const key = /^\/(?:issue|projects\/[^/]+\/issues)\/([^/]+)(?:\/|$)/u.exec(path)?.[1];
  const scope = key === undefined ? null : projectOfKey(key);
  return key === undefined || scope === null
    ? null
    : { host: YOUTRACK_HOST, workspace: instanceWorkspace(base), scope, key };
}
