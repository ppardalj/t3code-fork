// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Un guion suelto, fuera del servidor.
/**
 * Un YouTrack de mentira en http://localhost:8099, con datos inventados y en memoria, para probar
 * escrituras desde la aplicación sin avisar a nadie. En Ajustes: esa dirección y cualquier token.
 */
import * as NodeHttp from "node:http";
import * as NodeStreamConsumers from "node:stream/consumers";

import { fakeYouTrack } from "./fakeYouTrack.testkit.ts";

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64",
);
const youtrack = fakeYouTrack();

NodeHttp.createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (!url.pathname.startsWith("/api/") || url.pathname.startsWith("/api/files/")) {
    response.writeHead(200, { "content-type": "image/png" }).end(PIXEL);
    return;
  }
  const sent = await NodeStreamConsumers.text(request);
  const { status, body } = youtrack.handle({
    method: request.method ?? "GET",
    path: decodeURIComponent(url.pathname.slice("/api".length)),
    query: url.searchParams,
    body: sent === "" ? null : JSON.parse(sent),
  });
  if (request.method !== "GET") console.log(request.method, url.pathname, sent, "→", status);
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}).listen(8099, "127.0.0.1", () => console.log("YouTrack falso en http://localhost:8099"));
