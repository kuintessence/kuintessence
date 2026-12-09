import { join } from "node:path";
import { generateEmbeddedSpaModule } from "./gui-embed-spa";

const repoRoot = join(import.meta.dir, "..");
const webBuild = Bun.spawn(["bun", "run", "--filter", "@kuintessence/web", "build"], {
  cwd: repoRoot,
  stdout: "inherit",
  stderr: "inherit",
});
const exitCode = await webBuild.exited;
if (exitCode !== 0) process.exit(exitCode);

// The sidecar targets this host. Select its OpenTUI library at build time so
// Bun doesn't also try to embed the optional package for the other Linux libc.
const define: Record<string, string> = {};
if (process.platform === "linux") {
  const report = process.report.getReport() as { header: { glibcVersionRuntime?: string } };
  define["process.env.OPENTUI_LIBC"] = JSON.stringify(
    report.header.glibcVersionRuntime ? "glibc" : "musl",
  );
}

await Bun.build({
  entrypoints: [join(repoRoot, "packages/cli/src/index.ts")],
  define,
  compile: {
    outfile: join(
      repoRoot,
      process.platform === "win32" ? "packages/cli/dist/kq.exe" : "packages/cli/dist/kq",
    ),
  },
  plugins: [
    {
      name: "embed-gui-spa",
      setup(build) {
        build.onLoad({ filter: /[/\\]gui-serve[/\\]embedded-spa\.ts$/ }, async () => ({
          contents: await generateEmbeddedSpaModule(join(repoRoot, "packages/web/dist")),
          loader: "ts",
        }));
      },
    },
  ],
});
