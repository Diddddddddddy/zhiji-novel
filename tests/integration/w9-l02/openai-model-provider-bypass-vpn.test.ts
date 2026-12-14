import http from "node:http";
import type os from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import {
  OpenAiCompatibleModelProvider,
  selectDirectLocalIpv4Address
} from "@narrative-os/agent-adapter";

function ipv4Entry(address: string, internal = false): os.NetworkInterfaceInfoIPv4 {
  return {
    address,
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:00:00:00:00:00",
    internal,
    cidr: `${address}/24`
  };
}

describe("OpenAiCompatibleModelProvider direct NIC bypassVpn", () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          })
      )
    );
  });

  it("skips RenoVPN and virtual adapters and selects WLAN IPv4", () => {
    const selected = selectDirectLocalIpv4Address({
      RenoVPN: [ipv4Entry("172.19.0.1")],
      "vEthernet (FSE HostVnic)": [ipv4Entry("172.25.80.1")],
      WLAN: [ipv4Entry("192.168.1.111")],
      "Loopback Pseudo-Interface 1": [ipv4Entry("127.0.0.1", true)]
    });
    expect(selected).toBe("192.168.1.111");
  });

  it("prefers campus SSL VPN adapter over WLAN when connected", () => {
    const selected = selectDirectLocalIpv4Address({
      RenoVPN: [ipv4Entry("172.19.0.1")],
      WLAN: [ipv4Entry("192.168.1.111")],
      "以太网 2 (Array Networks SSL VPN Adapter)": [ipv4Entry("10.128.44.9")]
    });
    expect(selected).toBe("10.128.44.9");
  });

  it("supports both generate and generateStream with bypassVpn enabled against local HTTP server", async () => {
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        const parsed = JSON.parse(body) as { stream?: boolean; model?: string };
        if (parsed.stream) {
          res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "你好，" } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "同济模型" } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 8, completion_tokens: 4 } })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: `pong:${parsed.model}` } }],
            usage: { prompt_tokens: 5, completion_tokens: 3 }
          })
        );
      });
    });
    servers.push(server);

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Expected numeric port");

    const provider = new OpenAiCompatibleModelProvider({
      providerId: "openai-compatible",
      modelId: "DeepSeek-V4.1-Flash",
      baseUrl: `http://127.0.0.1:${addr.port}/v1`,
      apiKey: "test-key",
      bypassVpn: true
    });

    const nonStream = await provider.generate("sys", [{ role: "user", content: "hi" }], []);
    expect(nonStream.message.content).toBe("pong:DeepSeek-V4.1-Flash");

    const chunks: string[] = [];
    for await (const chunk of provider.generateStream!("sys", [{ role: "user", content: "hi" }], [])) {
      if (chunk.type === "text_delta") chunks.push(chunk.text);
    }
    expect(chunks.join("")).toBe("你好，同济模型");
  });
});
