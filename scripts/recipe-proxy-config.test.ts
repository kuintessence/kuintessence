import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

const IMPORT = "/software/api/spack/recipe-repositories/import";
const UPSTREAM_IMPORT = "/software/api/spack/upstream-imports";
const configurations = [
  { file: "packages/web/nginx.conf", upstream: "http://registry:3100", preview: false },
  { file: "deploy/aio/nginx.conf", upstream: "http://127.0.0.1:3100", preview: false },
  { file: "deploy/preview/nginx.conf.template", upstream: "http://web:80", preview: true },
];

// These static checks do not start nginx or resolve container hostnames.
function block(source: string, declaration: string): string | undefined {
  const start = source.indexOf(`${declaration} {`);
  if (start < 0) return undefined;
  const open = source.indexOf("{", start);
  let depth = 1;
  for (let index = open + 1; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") depth -= 1;
    if (depth === 0) return source.slice(open + 1, index);
  }
  throw new Error(`Unclosed nginx block: ${declaration}`);
}

function directive(source: string, name: string): string | undefined {
  return new RegExp(`^\\s*${name}\\s+([^;]+);`, "m").exec(source)?.[1]?.trim();
}

test.each([
  ["single-domain", "/software/api"],
  ["multi-domain", "/software/api"],
  ["multi-domain", "/api"],
])(
  "%s %s forwards streaming material uploads and waits for final verification",
  async (host, base) => {
    const source = await readFile(
      new URL(`../deploy/reverse-proxy/${host}.conf.template`, import.meta.url),
      "utf8",
    );
    const location = block(source, `location ~ ^${base}/spack/material-repositories(?:/|$)`) ?? "";
    expect(directive(location, "client_max_body_size")).toBe("16g");
    expect(directive(location, "proxy_request_buffering")).toBe("off");
    expect(directive(location, "proxy_read_timeout")).toBe("1800s");
    expect(directive(location, "proxy_set_header Authorization")).toBe("$registry_authorization");
    expect(directive(location, "proxy_pass")).toBe(`http://\${REGISTRY_UPSTREAM}`);
    if (base === "/software/api")
      expect(directive(location, "rewrite")).toBe("^/software(/.*)$ $1 break");
  },
);

describe("offline delivery proxy chain", () => {
  const routes = [
    ...configurations,
    {
      file: "deploy/helm/kq-platform/files/web-nginx.conf",
      upstream: "http://registry:3100",
      preview: false,
    },
    {
      file: "deploy/helm/kq-platform/files/preview-nginx.conf.template",
      upstream: "http://{{ .Release.Name }}-web:{{ .Values.web.port }}",
      preview: true,
    },
    ...["single-domain", "multi-domain"].map((name) => ({
      file: `deploy/reverse-proxy/${name}.conf.template`,
      upstream: `http://\${REGISTRY_UPSTREAM}`,
      preview: false,
    })),
    {
      file: "deploy/reverse-proxy/multi-domain.conf.template",
      upstream: `http://\${REGISTRY_UPSTREAM}`,
      preview: false,
      direct: true,
    },
  ];
  for (const route of routes) {
    const path =
      "direct" in route ? "/api/offline-deliveries/" : "/software/api/offline-deliveries/";
    test(`${route.file} ${path} permits bounded long preflight without losing authorization`, async () => {
      const source = await readFile(new URL(`../${route.file}`, import.meta.url), "utf8");
      const location = block(source, `location ^~ ${path}`);
      if (!location) throw new Error("Missing offline delivery location");
      expect(directive(location, "client_max_body_size")).toBe("2m");
      expect(directive(location, "proxy_read_timeout")).toBe("1800s");
      expect(directive(location, "proxy_pass")).toBe(route.upstream);
      expect(directive(location, "proxy_set_header Authorization")).toBe(
        route.preview ? "$preview_authorization" : "$registry_authorization",
      );
      if (route.preview) {
        expect(directive(block(location, "if ($preview_allowed = 0)") ?? "", "return")).toBe(
          "302 /__preview/unlock",
        );
      } else if (!("direct" in route)) {
        const [pattern, replacement, mode] = (directive(location, "rewrite") ?? "").split(" ");
        expect(mode).toBe("break");
        expect(`${path}preflight`.replace(new RegExp(pattern), replacement)).toBe(
          "/api/offline-deliveries/preflight",
        );
      } else {
        expect(directive(location, "rewrite")).toBeUndefined();
      }
    });
  }
});

describe("recipe upload nginx configuration (offline)", () => {
  for (const { file, upstream, preview } of configurations) {
    test(`${file} serves the material catalog without nginx's trailing-slash redirect`, async () => {
      const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
      const catalog = block(source, "location = /software/api/spack/material-repositories");
      if (!catalog) throw new Error("Missing exact material catalog location");
      expect(directive(catalog, "proxy_pass")).toBe(upstream);
      expect(directive(catalog, "proxy_set_header Authorization")).toBe(
        preview ? "$preview_authorization" : "$registry_authorization",
      );
      if (preview) {
        expect(directive(block(catalog, "if ($preview_allowed = 0)") ?? "", "return")).toBe(
          "302 /__preview/unlock",
        );
      } else {
        expect(directive(catalog, "rewrite")).toBe("^/software/(.*)$ /$1 break");
        expect(directive(catalog, "return")).toBeUndefined();
      }
    });

    test(`${file} bounds online import JSON and keeps the authenticated bridge`, async () => {
      const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
      const upload = block(source, `location = ${UPSTREAM_IMPORT}`);
      if (!upload) throw new Error("Missing exact upstream import location");
      expect(directive(upload, "client_max_body_size")).toBe("2m");
      expect(directive(upload, "proxy_request_buffering")).toBe("off");
      expect(directive(upload, "proxy_buffering")).toBe("off");
      expect(directive(upload, "proxy_read_timeout")).toBe("1800s");
      expect(directive(upload, "proxy_send_timeout")).toBe("1800s");
      expect(directive(upload, "proxy_http_version")).toBe("1.1");
      expect(directive(upload, "proxy_pass")).toBe(upstream);
      expect(directive(upload, "proxy_set_header Authorization")).toBe(
        preview ? "$preview_authorization" : "$registry_authorization",
      );
      if (preview) {
        const gate = block(upload, "if ($preview_allowed = 0)");
        expect(directive(gate ?? "", "return")).toBe("302 /__preview/unlock");
        expect(directive(upload, "proxy_set_header X-Forwarded-Proto")).toBe("https");
        expect(directive(upload, "proxy_hide_header")).toBe("Cache-Control");
      } else {
        expect(directive(upload, "rewrite")).toBe("^/software/(.*)$ /$1 break");
      }
    });

    test(`${file} accepts a 128 MiB raw import with bounded upstream wait and streaming`, async () => {
      const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
      const upload = block(source, `location = ${IMPORT}`);
      expect(upload).toBeDefined();
      if (!upload) throw new Error("Missing exact recipe upload location");
      expect(directive(upload, "client_max_body_size")).toBe("128m");
      expect(directive(upload, "proxy_request_buffering")).toBe("off");
      expect(directive(upload, "proxy_read_timeout")).toBe("900s");
      expect(directive(upload, "proxy_send_timeout")).toBe("900s");
      expect(directive(upload, "proxy_http_version")).toBe("1.1");
      expect(directive(upload, "proxy_pass")).toBe(upstream);
      expect(directive(upload, "proxy_set_header Authorization")).toBe(
        preview ? "$preview_authorization" : "$registry_authorization",
      );
      if (!preview) {
        expect(directive(upload, "rewrite")).toBe("^/software/(.*)$ /$1 break");
        const auth = block(source, "map $http_authorization $registry_authorization");
        expect(auth).toBeDefined();
        expect(directive(auth ?? "", "default")).toBe("$http_authorization");
        expect(auth).toContain('"" "Bearer $cookie_kq_access_token";');
      }
    });

    test(`${file} retains the limits and routing of unrelated paths`, async () => {
      const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
      const server = block(source, "server");
      expect(server).toBeDefined();
      const serverDirectives = server?.split(/\blocation\b/)[0] ?? "";
      expect(directive(serverDirectives, "client_max_body_size")).toBe(preview ? "32m" : undefined);
      expect(directive(serverDirectives, "proxy_read_timeout")).toBeUndefined();
      const paths = preview
        ? ["/", "= /__preview/unlock"]
        : ["/software/api/", "/platform/api/", "/api/", "/v2/", "/buildcache/"];
      for (const path of paths) {
        const location = block(source, `location ${path}`);
        expect(location).toBeDefined();
        expect(directive(location ?? "", "client_max_body_size")).toBeUndefined();
        expect(directive(location ?? "", "proxy_request_buffering")).toBeUndefined();
        expect(directive(location ?? "", "proxy_read_timeout")).toBe(
          preview && path === "/" ? "65s" : undefined,
        );
      }
    });
  }

  test("preview imports retain the access gate and strip Basic auth before forwarding", async () => {
    const source = await readFile(
      new URL("../deploy/preview/nginx.conf.template", import.meta.url),
      "utf8",
    );
    const upload = block(source, `location = ${IMPORT}`) ?? "";
    const gate = block(upload, "if ($preview_allowed = 0)");
    expect(gate).toBeDefined();
    expect(directive(gate ?? "", "return")).toBe("302 /__preview/unlock");
    expect(directive(upload, "proxy_hide_header")).toBe("Cache-Control");
    expect(directive(upload, "proxy_set_header X-Forwarded-Proto")).toBe("https");
    const auth = block(source, "map $http_authorization $preview_authorization");
    expect(auth).toContain('~*^Basic "";');
    const unlock = block(source, "location = /__preview/unlock") ?? "";
    expect(directive(unlock, "auth_basic")).toBe('"Kuintessence preview"');
    expect(directive(unlock, "auth_basic_user_file")).toBe("/etc/nginx/preview.htpasswd");
  });
});
