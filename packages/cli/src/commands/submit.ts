import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Command } from "commander";
import { ApiClient } from "../lib/api-client";
import { loadCliConfig } from "../lib/config";
import {
  detectLocalAdapter,
  localSchedulerErrorMessage,
  parseJobSpec,
  parseScheduler,
  recordLocalSubmission,
  withLocalSchedulerOptions,
} from "../lib/local-scheduler";

interface JobResponse {
  id: string;
  name: string;
  status: string;
}

export function registerSubmitCommand(program: Command): void {
  withLocalSchedulerOptions(
    program
      .command("submit <file>")
      .option(
        "--data-dir <path>",
        "Save local job history (including the command) in the same directory as gui serve --data-dir",
      )
      .description("Submit a job from a JSON file")
      .addHelpText(
        "after",
        '\nExample job.json\n{"name":"sample","command":"echo hello","resources":{"cpus":1,"memoryMb":1024}}\n\nkq submit job.json --local --scheduler slurm',
      ),
    "All-in-one mode: submit directly to the local scheduler, no Server",
  ).action(
    async (file: string, opts: { local?: boolean; scheduler?: string; dataDir?: string }) => {
      if (opts.local) {
        // Validate --scheduler before the catch so a bad value reports "Unknown
        // scheduler …" cleanly, not dressed up as a missing-scheduler-CLI failure.
        const scheduler = opts.scheduler ? parseScheduler(opts.scheduler) : undefined;
        let spec: ReturnType<typeof parseJobSpec>;
        try {
          spec = parseJobSpec(readFileSync(file, "utf-8"));
        } catch (error) {
          console.error(
            `kq submit: ${error instanceof Error ? error.message : String(error)}\nSee kq submit --help for a sample file.`,
          );
          process.exit(1);
        }
        try {
          const adapter = await detectLocalAdapter(scheduler);
          const result = await adapter.submit(spec);
          console.log(`Job submitted: ${result.schedulerJobId}`);
          console.log(`Name: ${spec.name}`);
          console.log("Status: queued");
          if (opts.dataDir || process.env.KUINTESSENCE_HOME) {
            // Submission succeeded. Failure to save history must never prompt a duplicate submission.
            try {
              const { makeLocalStore, expandTilde } = await import("../tui/backend/select");
              const dbPath = opts.dataDir
                ? join(expandTilde(opts.dataDir, homedir()), "local.db")
                : undefined;
              const store = makeLocalStore({ dbPath });
              if (!store) throw new Error("Local job store unavailable");
              recordLocalSubmission(store, spec, result.schedulerJobId);
            } catch {
              console.warn(
                "The job was submitted, but local history could not be saved. Keep the job ID for kq status --local.",
              );
            }
          }
        } catch (err) {
          console.error(localSchedulerErrorMessage("submit", err));
          process.exit(1);
        }
        return;
      }
      const config = loadCliConfig();
      const jobSpec = JSON.parse(readFileSync(file, "utf-8")) as unknown;
      const client = ApiClient.fromConfig(config);
      const job = await client.post<JobResponse>("/jobs", jobSpec);
      console.log(`Job submitted: ${job.id}`);
      console.log(`Name: ${job.name}`);
      console.log(`Status: ${job.status}`);
    },
  );
}
