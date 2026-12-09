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

await Bun.build({
  entrypoints: [join(repoRoot, "packages/cli/src/index.ts")],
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
