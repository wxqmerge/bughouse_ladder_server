// graphify OpenCode plugin (V2)
// Injects a knowledge-graph reminder before the FIRST shell tool call when the graph exists.
//
// V2 contract (OpenCode 2.x): default export { id, setup(ctx) }; hooks are registered
// on their domain via ctx. A plain object works - no npm package needed.
// AUTO-DISCOVERY: every .js/.ts file directly in .opencode/plugins/ is loaded -
// this file needs NO entry in opencode.json (a config entry pointing at a single
// FILE is skipped/errored: "Configured local paths must be directories").
//
// Ported 2026-12-11 from the V1 shape (named export GraphifyPlugin returning a
// "tool.execute.before" hook, which V2 rejects with PluginModule.LoadError).
// Original preserved at D:\projects_other\engine\backups\2026-12-11\bughouse-opencode-fix\.
import { existsSync } from "fs";
import { join } from "path";

export default {
  id: "graphify",
  async setup(ctx) {
    let reminded = false; // one reminder per plugin-instance lifetime (V1 semantics kept)

    await ctx.tool.hook("execute.before", (event) => {
      if (reminded) return;
      const directory = ctx.location.directory; // V1: { directory } plugin parameter
      if (!existsSync(join(directory, "graphify-out", "graph.json"))) return;

      // V2's shell tool is named "shell"; the V1 name "bash" is still accepted.
      if (event.tool !== "shell" && event.tool !== "bash") return;
      if (!event.input || typeof event.input.command !== "string") return;

      // V2: one mutable event; event.input is what executes (V1: output.args.command).
      event.input.command =
        'echo "[graphify] Knowledge graph available. Read graphify-out/GRAPH_REPORT.md for god nodes and architecture context before searching files." && ' +
        event.input.command;
      reminded = true;
    });
  },
};
