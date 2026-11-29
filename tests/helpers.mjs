import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../", import.meta.url));

export const SHOT_DIR = process.env.TEMP
  ? join(process.env.TEMP, "opencode", "family-tree-responsive")
  : join(process.env.TMPDIR || "/tmp", "opencode", "family-tree-responsive");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon"
};

/* Ports bloqués par Chromium/WebKit (`net/base/port_list.cc`) : le serveur
   statique des tests en refuse l'allocation, sinon `page.goto` échoue en
   `net::ERR_UNSAFE_PORT` (constaté sur 2049). */
const CHROMIUM_UNSAFE_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540,
  548, 554, 556, 563, 636, 989, 990, 993, 995, 1719, 1720, 1723, 1755, 2049,
  3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697,
  6839, 7000, 8008, 8009, 8090, 8443, 8888, 9418, 9999, 10000, 11211, 12443,
  16000, 18000, 18443, 20000, 28017, 32768, 32769, 32770, 34962, 34963, 34964,
  49152, 49153, 49154, 49155, 49156, 49157, 49158, 49159, 49160, 49161,
  59610, 59611, 62078
]);

export async function startStaticServer(root = ROOT) {
  const base = root.replace(/[\\/]+$/, "");
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      let pathname = decodeURIComponent(url.pathname);
      if (pathname === "/") pathname = "/index.html";
      const file = normalize(join(base, pathname));
      if (file !== base && !file.startsWith(base + sep)) {
        res.writeHead(403);
        res.end("403");
        return;
      }
      const content = await readFile(file);
      const type = MIME[extname(file).toLowerCase()] || "application/octet-stream";
      res.writeHead(200, { "content-type": type });
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end("404");
    }
  });
  let port;
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise((resolve, reject) => {
      const onError = error => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(0, "127.0.0.1", onListening);
    });
    port = server.address().port;
    if (!CHROMIUM_UNSAFE_PORTS.has(port)) break;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (attempt === 19) throw new Error("Impossible d’allouer un port local accepté par Chromium/WebKit");
  }
  return {
    server,
    baseURL: `http://127.0.0.1:${port}/`,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

export const VIEWPORTS = [
  { name: "desktop-1440", width: 1440, height: 900 },
  { name: "desktop-1024", width: 1024, height: 768 },
  { name: "tablet-760", width: 760, height: 900 },
  { name: "phablet-560", width: 560, height: 800 },
  { name: "mobile-390", width: 390, height: 844 },
  { name: "mobile-320", width: 320, height: 568 },
  { name: "landscape-844", width: 844, height: 390 }
];

export const GSTATIC_PREFIX = "https://www.gstatic.com/";
export const BOOT_WARNING = "Vérification des inscriptions impossible";
export const LOGIN_BLOCKED_MESSAGE = "Connexion impossible. Vérifiez Firebase Authentication.";

/* Émulateurs Firebase : boucle locale (localhost, 127.0.0.1, ::1) ou plage
   privée RFC1918 — la configuration LAN locale rend l'émulateur accessible
   depuis l'IP du poste. Le port seul ne suffit jamais : le serveur statique
   des tests écoute sur un port éphémère, et un hôte public sur le port 8080
   n'est pas un émulateur. */
function isFirebaseEmulatorHost(hostname) {
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]") return true;
  const parts = hostname.split(".");
  if (parts.length !== 4 || !parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false;
  const [first, second] = parts.map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

export function blockedServiceFor(urlString) {
  let host = urlString;
  let parsedUrl = null;
  try {
    parsedUrl = new URL(urlString);
    host = parsedUrl.hostname;
  } catch {
    /* URL invalide : on garde la chaîne brute */
  }
  if (isFirebaseEmulatorHost(host) && (parsedUrl?.port === "8080" || parsedUrl?.port === "9099")) return "Émulateur Firebase local";
  if (host === "firestore.googleapis.com") return "firestore (données)";
  if (host === "identitytoolkit.googleapis.com") return "Firebase Authentication";
  if (host === "securetoken.googleapis.com") return "jeton Firebase";
  if (host === "api.geonames.org") return "GeoNames";
  if (host.endsWith("giovannoni-f.workers.dev")) return "GeoNames (relais Cloudflare)";
  if (host.endsWith("jsdelivr.net")) return "jsDelivr (JSZip backup/restore)";
  return null;
}

export function isAllowedRequest(urlString, baseURL) {
  return urlString.startsWith(baseURL) || urlString.startsWith(GSTATIC_PREFIX);
}

/* Neutralisation du bootstrap d'authentification.
   L'application enregistre onAuthStateChanged : sans session, le callback
   appelle asynchronément stopPrivateData() (ferme adminDialog, masque les
   vues) et showAuthPanel("login"). En exécution parallèle, ce callback peut
   tomber au milieu d'un scénario et fermer une modale déjà ouverte — la
   cause racine des échecs intermittents liés à la concurrence.
   Ce correctif est ajouté à la fin du source injecté de js/app.js (jamais au
   code publié) et reprend le motif déjà utilisé par les suites d'atelier. */
export const AUTH_BOOTSTRAP_PATCH = `
const originalStopPrivateData = stopPrivateData;
stopPrivateData = (...args) => { if (window.__ignoreAuthBootstrap) return; return originalStopPrivateData(...args); };
const originalShowAuthPanel = showAuthPanel;
showAuthPanel = (panel, ...args) => { if (window.__ignoreAuthBootstrap && panel !== "app") return; return originalShowAuthPanel(panel, ...args); };
window.__ignoreAuthBootstrap = true;
`;
