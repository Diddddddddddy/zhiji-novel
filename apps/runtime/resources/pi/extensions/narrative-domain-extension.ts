import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Reviewed, command-only Pi extension. Narrative tools remain behind the
 * Runtime's role and authority gates; this extension grants no model tools. */
export default function narrativeDomainExtension(pi: ExtensionAPI): void {
  pi.registerCommand("zhiji-resources", {
    description: "显示本会话 Pi 资源状态",
    handler: async (_args, ctx) => {
      const commands = pi.getCommands().filter((command) => command.source === "extension");
      ctx.ui.notify(`已加载 ${commands.length} 个扩展命令`, "info");
    }
  });
}
