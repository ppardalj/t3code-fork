/**
 * YouTrack's Markdown names an attached file by its bare name (`![](screen.png){width=70%}`),
 * which only YouTrack can resolve. Reading swaps the name for the file's signed URL and keeps
 * what was written in the fragment; writing puts it back, so an edited description never stores
 * a URL that expires.
 */
export interface NamedFile {
  readonly name: string;
  readonly url: string;
}

const MARK = "#youtrack=";
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/u;

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Parentheses would end the Markdown link early. */
const encoded = (value: string) =>
  encodeURIComponent(value).replaceAll("(", "%28").replaceAll(")", "%29");

export function withFileUrls(markdown: string, files: ReadonlyArray<NamedFile>): string {
  if (files.length === 0 || !markdown.includes("](")) return markdown;
  const urls = new Map(
    files.flatMap(({ name, url }) => [
      [name, url],
      [encodeURI(name), url],
      [`<${name}>`, url],
    ]),
  );
  // Longest first, so `a.png` never matches inside a longer name.
  const names = [...urls.keys()].toSorted((a, b) => b.length - a.length).map(escaped);
  const reference = new RegExp(`\\]\\((${names.join("|")})\\)(\\{[^}\\n]*\\})?`, "gu");
  return markdown
    .split(CODE)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(
            reference,
            (_, name: string, size: string | undefined) =>
              `](${urls.get(name)}${MARK}${encoded(`(${name})${size ?? ""}`)})`,
          ),
    )
    .join("");
}

export function withoutFileUrls(markdown: string): string {
  return markdown.replace(/\]\([^()\s]*#youtrack=([^()\s]*)\)/gu, (whole, written: string) => {
    try {
      return `]${decodeURIComponent(written)}`;
    } catch {
      return whole;
    }
  });
}
