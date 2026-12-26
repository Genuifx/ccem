import type { AgentChoice } from '@/types/lead';
import type { TeamMode } from '@/types/team';

/** What the composer asks for along with the user's words. */
export interface TeamDraft {
  mode: TeamMode;
  /** Empty: the same provider and model as the session that leads. */
  choices: AgentChoice[];
  /** Swarm only. 'auto': the session that leads decides. */
  concurrency: number | 'auto';
}

export const SWARM_CONCURRENCY = ['auto', 1, 2, 4, 6, 8] as const;
const MAX_TEAM_MODELS = 4;

export const createTeamDraft = (mode: TeamMode): TeamDraft => ({ mode, choices: [], concurrency: 'auto' });

/** A swarm runs all its workers on one model. */
export const maxChoices = (mode: TeamMode) => (mode === 'swarm' ? 1 : MAX_TEAM_MODELS);

export const switchMode = (draft: TeamDraft, mode: TeamMode): TeamDraft => ({
  ...draft, mode, choices: draft.choices.slice(0, maxChoices(mode)),
});

const quote = (value: string) => (/^[\w.:/-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`);

/** Mirrors `AgentChoice::cli_flags` in lead/settings.rs. */
export function choiceFlags(choice: AgentChoice): string {
  return [
    `--provider ${choice.provider}`,
    choice.envName ? `--env ${quote(choice.envName)}` : '',
    choice.model ? `--model ${quote(choice.model)}` : '',
    choice.effort ? `--effort ${quote(choice.effort)}` : '',
  ].filter(Boolean).join(' ');
}

const SHARED_RULES = [
  '- 他们只看得到你写的交代：写清目标、相关文件、边界和做完的标准。大家共用工作目录，给每人分开的文件。',
  '- 开完就结束这一轮，不要轮询或等待，消息会叫醒你。',
  '- 只用上面的命令，不要拿内置的子代理代替。命令报错就把原文告诉用户；提示没有这个命令，说明 ccem 命令行需要更新。',
];

function instructions(draft: TeamDraft): string {
  const flags = draft.choices.map(choiceFlags);
  if (draft.mode === 'swarm') {
    const auto = draft.concurrency === 'auto';
    return [
      '用户要你为下面的请求开一个蜂群：把事拆成许多互不依赖的小任务，每个任务由一个 CCEM 会话并行完成。',
      '- 先弄清有哪些任务，写成 JSON 数组文件：[{"id":"a","title":"短标题","prompt":"完整交代"}]，确实要等别人结果的加 "after":["id"]。最多 200 个。',
      `- 启动：\`ccem desktop swarm start --name "几个字的名字" --tasks 文件路径 --concurrency ${auto ? '并行数' : draft.concurrency}${flags[0] ? ` ${flags[0]}` : ''} --json\``,
      auto
        ? '- 并行数由你定，1 到 8 的整数：任务互不相干就多开，不必超过能同时开工的任务数；要抢同一批文件、端口或跑很重的构建就少开。用户在请求里说了数量就照用户的。'
        : '- 并行数是用户指定的，不要改。',
      '- 全部结束后你会收到一条 [CCEM 蜂群汇总]，核对过再答复用户。',
      ...SHARED_RULES,
    ].join('\n');
  }
  const models = flags.length === 0
    ? '- 成员默认用和你一样的模型，不用加参数。'
    : `- 成员的模型由用户指定，add 时带上${flags.length > 1 ? '其中一组参数，按活挑' : '这组参数'}：${flags.map((item) => `\`${item}\``).join('、')}`;
  return [
    '用户要你当队长，为下面的请求组一支团队，成员是并行工作的 CCEM 会话。',
    '- 先定 2 到 5 个角色和任务，写成 JSON 数组文件：[{"id":"api","title":"短标题","owner":"成员名","after":["要等的任务id"]}]',
    '- 建队：`ccem desktop team create --name "几个字的名字" --tasks 文件路径 --json`',
    '- 逐个加成员：`ccem desktop team add 成员名 --prompt "完整交代" --json`',
    models,
    '- 看任务板 `ccem desktop team show --json`；写给成员 `ccem desktop team send 成员名 --text "内容" --json`',
    '- 成员每轮的最后回复会送回给你。核对过结果再答复用户，最后 `ccem desktop team close --json`。',
    ...SHARED_RULES,
  ].join('\n');
}

const OPEN = '<selected_skills>';

/**
 * Sends the instructions inside the wrapper the composer already uses for
 * picked skills: history, titles and bubbles all show only <user_request>.
 */
export function withTeamRequest(text: string, draft: TeamDraft): string {
  const block = `<ccem_team mode="${draft.mode}">\n${instructions(draft)}\n</ccem_team>`;
  // Never nested: readers take the first <user_request>.
  if (text.startsWith(`${OPEN}\n`)) return `${OPEN}\n${block}\n${text.slice(OPEN.length + 1)}`;
  return [OPEN, block, '</selected_skills>', '', '<user_request>', text, '</user_request>'].join('\n');
}

/** Slash commands must stay first in the message, so they go out as they are. */
export const canCarryTeamRequest = (text: string) => !text.trimStart().startsWith('/');
