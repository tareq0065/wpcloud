import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import next from "next";
import {
  applyFallbackSurfaceHeaders,
  resolvePanelBinding,
} from "./src/lib/server-binding.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dev = process.env.NODE_ENV !== "production";
const port = Number(process.env.WPCLOUD_PANEL_PORT || process.env.PORT || 7070);
const wpcloudRoot = process.env.WPCLOUD_ROOT || "/opt/wpcloud";

const binding = resolvePanelBinding({ wpcloudRoot });
const hostname = binding.hostname;

const app = next({ dev, hostname, port, dir: __dirname });
const handle = app.getRequestHandler();

await app.prepare();

function startReconcileTimer({ isHttps }) {
  const rawInterval = process.env.WPCLOUD_QUOTA_INTERVAL_SEC;
  const intervalSec =
    rawInterval === undefined || rawInterval === ""
      ? 300
      : Number(rawInterval);
  const internalSecret = process.env.WPCLOUD_SESSION_SECRET;

  if (!internalSecret || !Number.isFinite(intervalSec) || intervalSec <= 0) {
    return null;
  }

  let inFlight = false;

  const triggerReconcile = () => {
    if (inFlight) return;
    inFlight = true;
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        inFlight = false;
      }
    };

    try {
      const client = isHttps ? https : http;
      const req = client.request(
        {
          hostname: "127.0.0.1",
          port,
          path: "/api/internal/reconcile",
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": "2",
            "X-WPCloud-Internal-Secret": internalSecret,
          },
          ...(isHttps ? { rejectUnauthorized: false } : {}),
        },
        (res) => {
          res.resume();
          res.on("end", finish);
          res.on("close", finish);
        }
      );

      req.setTimeout(30_000, () => {
        req.destroy();
        finish();
      });
      req.on("error", finish);
      req.write("{}");
      req.end();
    } catch {
      finish();
    }
  };

  const timer = setInterval(triggerReconcile, intervalSec * 1000);
  timer.unref?.();
  return timer;
}

function handleRequest(req, res) {
  applyFallbackSurfaceHeaders(req, { dev, behindNginx: binding.behindNginx });
  handle(req, res);
}

if (binding.useHttps) {
  const httpsOptions = {
    key: fs.readFileSync(binding.keyPath),
    cert: fs.readFileSync(binding.certPath),
  };

  const server = https.createServer(httpsOptions, handleRequest);

  // If a browser connects using plain http://, redirect to https://
  server.on("clientError", (err, socket) => {
    if (
      err &&
      (err.code === "ERR_SSL_HTTP_REQUEST" ||
        (err.message && err.message.includes("http request")))
    ) {
      const vpsIp =
        process.env.WPCLOUD_VPS_IPV4 ||
        (socket.localAddress
          ? socket.localAddress.replace(/^::ffff:/, "")
          : "localhost");
      socket.end(
        `HTTP/1.1 307 Temporary Redirect\r\nLocation: https://${vpsIp}:${port}/\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
      );
      return;
    }
    socket.destroy(err);
  });

  server.listen(port, hostname, () => {
    console.log(
      `[wpcloud-panel] Ready on https://${hostname}:${port} (self-signed HTTPS active)`
    );
    startReconcileTimer({ isHttps: true });
  });
} else {
  const server = http.createServer(handleRequest);

  server.listen(port, hostname, () => {
    if (binding.behindNginx) {
      console.log(
        `[wpcloud-panel] Ready on http://${hostname}:${port} (Nginx TLS proxy active for ${binding.adminDomain})`
      );
    } else {
      console.log(`[wpcloud-panel] Ready on http://${hostname}:${port}`);
    }
    startReconcileTimer({ isHttps: false });
  });
}
