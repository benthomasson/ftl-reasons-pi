import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  type Database,
  type NodeData,
  type Justification,
  initDb,
  openDb,
  loadNode,
  loadAllNodes,
  loadAllJustifications,
  loadJustifications,
  loadNogoods,
  saveNode,
  saveJustification,
  updateNodeTruth,
  deleteNode,
  smartSearch,
  nodeCount,
  nogoodCount,
  justificationCountForNode,
  rebuildFts,
  createNode,
  createSLJustification,
  Network,
  isPremise,
  beliefsType,
} from "ftl-reasons-ts";

const DB_NAME = "reasons.db";

function findDb(cwd: string): string {
  let dir = cwd;
  while (true) {
    const candidate = path.join(dir, DB_NAME);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.join(cwd, DB_NAME);
}

function loadDbFromFile(dbPath: string): Uint8Array | undefined {
  if (fs.existsSync(dbPath)) {
    return new Uint8Array(fs.readFileSync(dbPath));
  }
  return undefined;
}

function saveDbToFile(db: Database, dbPath: string): void {
  const data = db.export();
  fs.writeFileSync(dbPath, Buffer.from(data));
}

function formatNode(node: NodeData, jCount: number): string {
  const type = beliefsType(node, jCount);
  const premise = isPremise(jCount) ? " (premise)" : ` (${jCount} justifications)`;
  return `${node.id} [${node.truthValue}] ${type}${premise}\n  ${node.text}`;
}

export default function (pi: ExtensionAPI) {
  let db: Database | null = null;
  let dbPath: string = "";

  async function ensureDb(ctx: ExtensionContext): Promise<Database> {
    if (db) return db;
    const cwd = ctx.workingDirectory ?? process.cwd();
    dbPath = findDb(cwd);
    const data = loadDbFromFile(dbPath);
    if (data) {
      db = await openDb(data);
      rebuildFts(db);
    } else {
      db = await initDb();
      saveDbToFile(db, dbPath);
    }
    return db;
  }

  function persist(): void {
    if (db && dbPath) saveDbToFile(db, dbPath);
  }

  function loadNetwork(database: Database): Network {
    const nodes = loadAllNodes(database);
    const justs = loadAllJustifications(database);
    return Network.load(nodes, justs);
  }

  // --- beliefs_status ---
  pi.registerTool({
    name: "beliefs_status",
    label: "Beliefs Status",
    description:
      "Show summary of the belief network: total nodes, IN/OUT counts, nogoods. Use to get an overview before working with beliefs.",
    parameters: Type.Object({}),

    async execute(_id, _params, _signal, _onUpdate, ctx) {
      const database = await ensureDb(ctx);
      const [total, inCount] = nodeCount(database);
      const outCount = total - inCount;
      const nogoods = nogoodCount(database);

      const text = [
        `Belief network: ${dbPath}`,
        `Total nodes: ${total}`,
        `  IN (active): ${inCount}`,
        `  OUT (retracted): ${outCount}`,
        `Nogoods: ${nogoods}`,
      ].join("\n");

      return {
        content: [{ type: "text", text }],
        details: { total, inCount, outCount, nogoods },
      };
    },

    renderResult(result, _opts, theme) {
      const d = result.details as { total: number; inCount: number; outCount: number; nogoods: number } | undefined;
      if (!d) return new Text(result.content[0]?.type === "text" ? result.content[0].text : "", 0, 0);
      return new Text(
        `${theme.fg("accent", String(d.total))} beliefs (${theme.fg("success", String(d.inCount))} IN, ${theme.fg("error", String(d.outCount))} OUT, ${theme.fg("warning", String(d.nogoods))} nogoods)`,
        0,
        0,
      );
    },
  });

  // --- beliefs_search ---
  pi.registerTool({
    name: "beliefs_search",
    label: "Beliefs Search",
    description:
      "Search beliefs by text or ID. Returns matching belief nodes with their truth values. Use for finding specific beliefs or exploring topics.",
    parameters: Type.Object({
      query: Type.String({ description: "Search query (matches belief text and IDs)" }),
      limit: Type.Optional(Type.Number({ description: "Max results (default 20)" })),
    }),

    async execute(_id, params, _signal, _onUpdate, ctx) {
      const database = await ensureDb(ctx);
      const limit = params.limit ?? 20;
      const ids = smartSearch(database, params.query, limit);

      if (ids.length === 0) {
        return { content: [{ type: "text", text: `No beliefs matching "${params.query}"` }], details: { count: 0 } };
      }

      const lines: string[] = [];
      for (const id of ids) {
        const node = loadNode(database, id);
        if (!node) continue;
        const jCount = justificationCountForNode(database, id);
        lines.push(formatNode(node, jCount));
      }

      return {
        content: [{ type: "text", text: lines.join("\n\n") }],
        details: { count: ids.length },
      };
    },

    renderResult(result, _opts, theme) {
      const d = result.details as { count: number } | undefined;
      const count = d?.count ?? 0;
      return new Text(
        count === 0
          ? theme.fg("dim", "No results")
          : theme.fg("muted", `${count} belief(s) found`),
        0,
        0,
      );
    },
  });

  // --- beliefs_explain ---
  pi.registerTool({
    name: "beliefs_explain",
    label: "Beliefs Explain",
    description:
      "Explain why a belief is IN or OUT. Shows justifications, antecedents, outlist conditions, and traces to premises. Use to understand the reasoning chain behind a belief.",
    parameters: Type.Object({
      id: Type.String({ description: "Belief node ID to explain" }),
    }),

    async execute(_id, params, _signal, _onUpdate, ctx) {
      const database = await ensureDb(ctx);
      const node = loadNode(database, params.id);
      if (!node) {
        return { content: [{ type: "text", text: `Belief "${params.id}" not found` }], details: {} };
      }

      const justs = loadJustifications(database, params.id);
      const net = loadNetwork(database);
      const premises = net.findPremises(params.id);
      const jCount = justs.length;

      const lines: string[] = [formatNode(node, jCount), ""];

      if (jCount === 0) {
        lines.push("This is a premise (no justifications).");
      } else {
        lines.push("Justifications:");
        for (const j of justs) {
          const valid = net.justificationValid(j);
          const marker = valid ? "[VALID]" : "[INVALID]";
          lines.push(`  ${marker} ${j.jtype} justification${j.label ? ` "${j.label}"` : ""}`);
          if (j.antecedents.length > 0) {
            lines.push(`    antecedents (all must be IN): ${j.antecedents.join(", ")}`);
            for (const aId of j.antecedents) {
              const aNode = loadNode(database, aId);
              if (aNode) lines.push(`      ${aId}: [${aNode.truthValue}] ${aNode.text}`);
            }
          }
          if (j.outlist.length > 0) {
            lines.push(`    outlist (all must be OUT): ${j.outlist.join(", ")}`);
            for (const oId of j.outlist) {
              const oNode = loadNode(database, oId);
              if (oNode) lines.push(`      ${oId}: [${oNode.truthValue}] ${oNode.text}`);
            }
          }
        }
      }

      if (premises.length > 0) {
        lines.push("", "Grounding premises:");
        for (const pId of premises) {
          const pNode = loadNode(database, pId);
          if (pNode) lines.push(`  ${pId}: [${pNode.truthValue}] ${pNode.text}`);
        }
      }

      return { content: [{ type: "text", text: lines.join("\n") }], details: { truthValue: node.truthValue } };
    },
  });

  // --- beliefs_add ---
  pi.registerTool({
    name: "beliefs_add",
    label: "Beliefs Add",
    description:
      "Add a new belief (premise or derived). For a premise, provide just id and text. For a derived belief, also provide antecedents and optionally an outlist.",
    parameters: Type.Object({
      id: Type.String({ description: "Belief ID in kebab-case" }),
      text: Type.String({ description: "Belief text" }),
      source: Type.Optional(Type.String({ description: "Source reference (file, URL, etc.)" })),
      antecedents: Type.Optional(Type.Array(Type.String(), { description: "IDs of beliefs this depends on (makes it derived)" })),
      outlist: Type.Optional(Type.Array(Type.String(), { description: "IDs that must be OUT for this to be IN (non-monotonic)" })),
      label: Type.Optional(Type.String({ description: "Justification label" })),
    }),

    async execute(_id, params, _signal, _onUpdate, ctx) {
      const database = await ensureDb(ctx);

      const existing = loadNode(database, params.id);
      if (existing) {
        return { content: [{ type: "text", text: `Belief "${params.id}" already exists` }], details: {} };
      }

      const node = createNode(params.id, params.text);
      if (params.source) node.source = params.source;
      saveNode(database, node);

      const hasJustification = params.antecedents && params.antecedents.length > 0;
      if (hasJustification) {
        const j = createSLJustification(
          params.id,
          params.antecedents!,
          params.outlist ?? [],
          params.label ?? "",
        );
        saveJustification(database, j);

        const net = loadNetwork(database);
        const newTruth = net.computeTruth(params.id);
        if (newTruth !== node.truthValue) {
          updateNodeTruth(database, params.id, newTruth);
        }
      }

      rebuildFts(database);
      persist();

      const jCount = justificationCountForNode(database, params.id);
      const finalNode = loadNode(database, params.id)!;
      return {
        content: [{ type: "text", text: `Added: ${formatNode(finalNode, jCount)}` }],
        details: { id: params.id, truthValue: finalNode.truthValue },
      };
    },

    renderResult(result, _opts, theme) {
      const d = result.details as { id?: string; truthValue?: string } | undefined;
      if (!d?.id) {
        const text = result.content[0];
        return new Text(text?.type === "text" ? theme.fg("error", text.text) : "", 0, 0);
      }
      const color = d.truthValue === "IN" ? "success" : "error";
      return new Text(
        theme.fg("success", "✓ ") + theme.fg("accent", d.id) + " " + theme.fg(color, `[${d.truthValue}]`),
        0,
        0,
      );
    },
  });

  // --- beliefs_retract ---
  pi.registerTool({
    name: "beliefs_retract",
    label: "Beliefs Retract",
    description:
      "Retract a belief, setting it to OUT and propagating the change through dependent beliefs. Use when a belief is found to be incorrect or obsolete.",
    parameters: Type.Object({
      id: Type.String({ description: "Belief ID to retract" }),
      reason: Type.Optional(Type.String({ description: "Reason for retraction" })),
    }),

    async execute(_id, params, _signal, _onUpdate, ctx) {
      const database = await ensureDb(ctx);
      const node = loadNode(database, params.id);
      if (!node) {
        return { content: [{ type: "text", text: `Belief "${params.id}" not found` }], details: {} };
      }

      const net = loadNetwork(database);
      const changed = net.retract(params.id, params.reason);

      for (const nid of [params.id, ...changed]) {
        const n = net.nodes.get(nid);
        if (n) {
          saveNode(database, n);
        }
      }

      persist();

      const lines = [`Retracted: ${params.id}`];
      if (params.reason) lines.push(`Reason: ${params.reason}`);
      if (changed.length > 0) {
        lines.push(`Propagated to ${changed.length} dependent(s): ${changed.join(", ")}`);
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: { id: params.id, propagated: changed.length },
      };
    },

    renderResult(result, _opts, theme) {
      const d = result.details as { id?: string; propagated?: number } | undefined;
      if (!d?.id) return new Text(result.content[0]?.type === "text" ? result.content[0].text : "", 0, 0);
      let text = theme.fg("warning", "⊘ ") + theme.fg("accent", d.id) + theme.fg("dim", " retracted");
      if (d.propagated) text += theme.fg("muted", ` (${d.propagated} cascaded)`);
      return new Text(text, 0, 0);
    },
  });

  // --- beliefs_assert ---
  pi.registerTool({
    name: "beliefs_assert",
    label: "Beliefs Assert",
    description:
      "Re-assert a previously retracted belief, setting it back to IN and propagating. Use to restore a belief after conditions change.",
    parameters: Type.Object({
      id: Type.String({ description: "Belief ID to assert" }),
    }),

    async execute(_id, params, _signal, _onUpdate, ctx) {
      const database = await ensureDb(ctx);
      const node = loadNode(database, params.id);
      if (!node) {
        return { content: [{ type: "text", text: `Belief "${params.id}" not found` }], details: {} };
      }

      const net = loadNetwork(database);
      const changed = net.assertNode(params.id);

      for (const nid of [params.id, ...changed]) {
        const n = net.nodes.get(nid);
        if (n) saveNode(database, n);
      }

      persist();

      const lines = [`Asserted: ${params.id} [IN]`];
      if (changed.length > 0) {
        lines.push(`Propagated to ${changed.length} dependent(s): ${changed.join(", ")}`);
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: { id: params.id, propagated: changed.length },
      };
    },
  });

  // --- beliefs_nogoods ---
  pi.registerTool({
    name: "beliefs_nogoods",
    label: "Beliefs Nogoods",
    description:
      "List nogood sets (contradictions) in the belief network. Optionally analyze a specific nogood to find the least-entrenched premise to retract.",
    parameters: Type.Object({
      analyze: Type.Optional(Type.String({ description: "Nogood ID to analyze for resolution candidates" })),
    }),

    async execute(_id, params, _signal, _onUpdate, ctx) {
      const database = await ensureDb(ctx);
      const nogoods = loadNogoods(database);

      if (nogoods.length === 0) {
        return { content: [{ type: "text", text: "No nogoods (contradictions) in the network." }], details: { count: 0 } };
      }

      if (params.analyze) {
        const nogood = nogoods.find((n) => n.id === params.analyze);
        if (!nogood) {
          return { content: [{ type: "text", text: `Nogood "${params.analyze}" not found` }], details: {} };
        }

        const net = loadNetwork(database);
        const culprits = net.findCulprits(nogood.nodes);

        const lines = [
          `Nogood: ${nogood.id}`,
          `Nodes: ${nogood.nodes.join(", ")}`,
          "",
          "Resolution candidates (lowest entrenchment first):",
        ];
        for (const [premiseId, score] of culprits) {
          const pNode = loadNode(database, premiseId);
          lines.push(`  ${premiseId} (entrenchment: ${score})${pNode ? `: ${pNode.text}` : ""}`);
        }

        return { content: [{ type: "text", text: lines.join("\n") }], details: { count: nogoods.length } };
      }

      const lines: string[] = [];
      for (const n of nogoods) {
        const resolved = n.resolution ? ` [RESOLVED: ${n.resolution}]` : "";
        lines.push(`${n.id}: {${n.nodes.join(", ")}}${resolved}`);
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: { count: nogoods.length },
      };
    },
  });

  // --- beliefs_delete ---
  pi.registerTool({
    name: "beliefs_delete",
    label: "Beliefs Delete",
    description:
      "Permanently delete a belief node and its justifications. This is destructive — prefer beliefs_retract for normal use.",
    parameters: Type.Object({
      id: Type.String({ description: "Belief ID to delete" }),
    }),

    async execute(_id, params, _signal, _onUpdate, ctx) {
      const database = await ensureDb(ctx);
      const node = loadNode(database, params.id);
      if (!node) {
        return { content: [{ type: "text", text: `Belief "${params.id}" not found` }], details: {} };
      }

      deleteNode(database, params.id);
      rebuildFts(database);
      persist();

      return {
        content: [{ type: "text", text: `Deleted: ${params.id}` }],
        details: { id: params.id },
      };
    },
  });

  // --- /beliefs command ---
  pi.registerCommand("beliefs", {
    description: "Show belief network status",
    handler: async (_args, ctx) => {
      const database = await ensureDb(ctx);
      const [total, inCount] = nodeCount(database);
      const outCount = total - inCount;
      const nogoods = nogoodCount(database);

      ctx.ui.notify(
        `Beliefs: ${total} total (${inCount} IN, ${outCount} OUT, ${nogoods} nogoods) — ${dbPath}`,
        "info",
      );
    },
  });

  // Clean up on shutdown
  pi.on("shutdown", async () => {
    if (db) {
      db.close();
      db = null;
    }
  });
}
