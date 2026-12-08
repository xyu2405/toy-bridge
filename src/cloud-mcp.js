import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

const channelSchema = z.enum(['pat', 'thrust', 'vibration', 'wave', 'suction']);

export function createToyMcpHandler(controller) {
  return createMcpHandler(() => {
    const server = new McpServer({ name: 'toy-bridge', version: '0.3.0' });

    server.registerTool('toy_status', {
      description: 'Read safety and session state. This never moves the device.',
      inputSchema: z.object({}),
    }, async () => result(controller.status()));

    server.registerTool('toy_join_check', {
      description: 'Non-actuating transport check for the locally authorized room. The room number is never exposed to MCP.',
      inputSchema: z.object({}),
    }, async () => result(await controller.joinCheck()));

    server.registerTool('toy_set_mode', {
      description: 'Choose a channel, pattern and level. The command has a short safety lease (30 seconds by default) and must be renewed to continue. Stop/404/不要 always overrides it.',
      inputSchema: z.object({
        channel: channelSchema,
        mode: z.number().int().min(1).max(10).default(1),
        level: z.number().int().min(1).max(10).default(5),
      }),
      annotations: { destructiveHint: true, openWorldHint: true },
    }, async ({ channel, mode, level }) => result(await controller.setMode({ channel, mode, level })));

    server.registerTool('toy_test_pulse', {
      description: 'Attended first-test only: at most 20% for at most 2 seconds, followed by an automatic multi-channel stop. Never call without current explicit session authorization.',
      inputSchema: z.object({
        channel: channelSchema,
        intensity_percent: z.number().min(1).max(20).default(20),
        duration_ms: z.number().int().min(100).max(2_000).default(2_000),
      }),
      annotations: { destructiveHint: true, openWorldHint: true },
    }, async ({ channel, intensity_percent, duration_ms }) => result(await controller.testPulse({
      channel,
      intensityPercent: intensity_percent,
      durationMs: duration_ms,
    })));

    server.registerTool('toy_stop', {
      description: 'Highest-priority emergency stop. Call immediately for stop, 404, 不要, revoked consent, uncertainty, or an abnormal state. A successful result confirms transmission only, not physical device state.',
      inputSchema: z.object({ reason: z.string().max(80).optional() }),
      annotations: { destructiveHint: false, openWorldHint: true },
    }, async ({ reason }) => result(await controller.stop(reason ?? 'user_stop')));

    server.registerTool('toy_session_end', {
      description: 'Attempt a multi-channel stop, discard the room number from memory, and end authorization even if the network stop cannot be transmitted.',
      inputSchema: z.object({}),
    }, async () => result(await controller.endSession('user_end')));

    return server;
  }, { responseMode: 'json' });
}

function result(value) {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    structuredContent: value,
  };
}
