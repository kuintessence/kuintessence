import { join } from "node:path";
import { generateEmbeddedSpaModule } from "./gui-embed-spa";

const root = join(import.meta.dir, "..");
const cli = join(root, "packages/cli");
const dist = join(root, "packages/web/dist");

const webBuild = Bun.spawn(["bun", "run", "--filter", "@kuintessence/web", "build"], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
});
const exitCode = await webBuild.exited;
if (exitCode !== 0) process.exit(exitCode);

await Bun.build({
  entrypoints: [join(cli, "src/index.ts")],
  tsconfig: join(cli, "tsconfig.json"),
  compile: { outfile: join(cli, "dist/kq") },
  plugins: [
    {
      name: "embed-gui-assets",
      setup(build) {
        build.onLoad({ filter: /[\\/]gui-serve[\\/]embedded-spa\.ts$/ }, async () => ({
          contents: await generateEmbeddedSpaModule(dist),
          loader: "ts",
        }));
      },
    },
  ],
});
