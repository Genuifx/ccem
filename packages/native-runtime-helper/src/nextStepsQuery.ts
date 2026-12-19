import { query } from '@anthropic-ai/claude-agent-sdk';
import { buildClaudeQueryEnv } from './claudeEnv';

export interface NextStepsQueryCommand {
  instructions: string;
  context: string;
  working_dir: string;
  env_vars?: Record<string, string>;
  claude_path?: string | null;
  model?: string | null;
}

const NEXT_STEPS_TIMEOUT_MS = 30_000;

// Rust owns the shared response format and validation for every provider.
export async function generateNextSteps(
  command: NextStepsQueryCommand,
  timeoutMs = NEXT_STEPS_TIMEOUT_MS,
): Promise<string> {
  const context = command.context.trim();
  if (!context || !command.instructions?.trim()) return '';

  const env = buildClaudeQueryEnv({ envVars: command.env_vars });
  delete env.CLAUDE_CODE_EFFORT_LEVEL;
  env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = '1024';
  const model = command.model?.trim()
    || command.env_vars?.ANTHROPIC_DEFAULT_HAIKU_MODEL?.trim()
    || command.env_vars?.ANTHROPIC_SMALL_FAST_MODEL?.trim()
    || 'haiku';

  let timeout: ReturnType<typeof setTimeout> | undefined;
  const nextStepsQuery = query({
    prompt: context,
    options: {
      cwd: command.working_dir,
      env,
      pathToClaudeCodeExecutable: command.claude_path ?? undefined,
      systemPrompt: command.instructions,
      includePartialMessages: false,
      maxTurns: 1,
      model,
      persistSession: false,
      settingSources: [],
      tools: [],
      permissionMode: 'default',
      thinking: { type: 'disabled' },
    },
  });
  try {
    return await Promise.race([
      (async () => {
        let text = '';
        for await (const message of nextStepsQuery) {
          if (message.type === 'assistant') {
            text = message.message.content
              .map((block) => block.type === 'text' ? block.text : '')
              .join('').trim() || text;
          }
          if (message.type === 'result') {
            if (message.subtype !== 'success' || message.is_error) {
              throw new Error(`Next steps query failed: ${message.subtype}`);
            }
            return text || message.result || '';
          }
        }
        return text;
      })(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`Next steps query timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
    nextStepsQuery.close();
  }
}
